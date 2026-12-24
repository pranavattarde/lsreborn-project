'use strict';

const express = require('express');
const { bearer } = require('../middleware/auth');
const { sessions } = require('../auth/sessions');
const { getAllowedOrigins } = require('../origins');
const { requireThat } = require('../pd/personnel');
const storage = require('../pd/storage');
const delivery = require('../pd/delivery');
const discord = require('../pd/discord');
const sheets = require('../pd/sheets');
const mdt = require('../pd/mdt').createMdtRouter({ getActor:req => req.user.id });

const router = express.Router();
let cached, initializing;
function invalidate() { cached = undefined; }
const worker = delivery.worker(invalidate);
async function fresh() {
    requireThat(sheets.configured(), 'Connect the roster sheet before changing personnel.', 503);
    try {
        const rows = await sheets.readRoster();
        requireThat(rows?.length, 'No roster positions were found.', 503);
        return rows;
    } catch {
        invalidate();
        requireThat(false, 'Roster unavailable. Check the Sheets connection and layout.', 503);
    }
}

async function initialize() {
    if (!initializing) {
        initializing = storage.initialize().then(() => {
            if (sheets.configured() || delivery.gameConfigured()) worker.wake();
        }).catch(error => { initializing = null; throw error; });
    }
    return initializing;
}
// Keep external systems and optional PD tables out of the public site readiness path.
router.initialize = async () => {
    // A recovered server can be talking to a replacement database.
    initializing = null;
    invalidate();
    await initialize().catch(() => console.warn('[PD] Local registry not ready. Will retry on access.'));
};
router.stop = async () => { await worker.stop(); await mdt.stop(); };
router.use((req,res,next) => { res.set('Cache-Control','private, no-store'); next(); });
const ready = async (req,res,next) => { await initialize(); next(); };

const bridge = express.Router();
bridge.use(delivery.bridgeOnly, ready);
bridge.post('/pull', async (req,res) => res.json({ items:await delivery.pull() }));
bridge.post('/ack', async (req,res) => {
    await delivery.acknowledge(req.body);
    invalidate();
    res.json({ok:true});
});
bridge.use((req,res) => res.sendStatus(404));
router.use('/bridge', bridge);

router.use(async (req, res, next) => {
    const write = !['GET','HEAD'].includes(req.method);
    if (write) {
        const origin = req.get('origin');
        requireThat(!origin || getAllowedOrigins().includes(origin), 'Origin not allowed.', 403);
        requireThat(req.is('application/json'), 'JSON required.', 415);
    }
    try {
        req.user = await sessions.userFor(bearer(req), { refreshRoles:write });
    } catch {
        return res.status(503).json({message:'Cannot verify Discord membership. Try again shortly.'});
    }
    requireThat(req.user, 'Please sign in with Discord.', 401);
    requireThat(req.user.inGuild && req.user.isPDManagement === true, 'PD management role required.', 403);
    next();
});

router.use('/mdt', mdt);
router.use(ready);
router.get('/state', async (req,res) => {
    if (sheets.configured() && (!cached || cached.expires < Date.now())) {
        cached = {expires:Date.now()+15000, promise:fresh().catch(() => null)};
    }
    const rows = sheets.configured() ? await cached.promise : null;
    const sync = { sheet:!!rows, discord:discord.configured(), game:delivery.gameConfigured(),
        rosterReady:!!rows && delivery.gameConfigured() };
    const state = await storage.directory(req.user.id, rows, sync);
    const documentId = process.env.PD_SOP_DOCUMENT_ID?.trim();
    if (/^[a-zA-Z0-9_-]{16,150}$/.test(documentId || '')) {
        state.sop = 'https://docs.google.com/document/d/' + documentId + '/edit?tab=t.0';
    }
    res.json(state);
});
async function apply(req, res, args) {
    if (args.action !== 'decline') requireThat(delivery.gameConfigured(), 'Configure the FiveM bridge before changing the roster.', 503);
    if (['appoint','decline','fire'].includes(args.action)) {
        requireThat(discord.configured(), 'Configure the LSReborn Discord bot first.', 503);
    }
    const event = await storage.commit({ ...args, actorId:req.user.id, body:req.body }, fresh);
    invalidate();
    worker.wake();
    res.status(202).json({id:event.id, message:'Decision recorded. Follow delivery status in Management.'});
}
router.post('/interviews/:id', (req,res) => {
    requireThat(/^[1-9]\d{0,9}$/.test(req.params.id) && Number(req.params.id) <= 2147483647 &&
        ['appoint','decline'].includes(req.body.outcome), 'Invalid interview response.', 400);
    return apply(req, res, { action:req.body.outcome, applicationId:Number(req.params.id) });
});
router.post('/link', (req,res) => apply(req,res,{action:'link'}));
router.post('/officers/:discordId/:action', (req,res) => {
    requireThat(['fire','strike','transfer'].includes(req.params.action), 'Unknown personnel action.', 400);
    return apply(req,res,{action:req.params.action, subject:req.params.discordId});
});
router.post('/events/:id/retry', async (req,res) => {
    requireThat(/^[a-f0-9]{24}$/.test(req.params.id), 'Invalid event.', 400);
    await storage.retry(req.params.id,req.user.id);
    invalidate();
    worker.wake();
    res.status(202).json({message:'Retry scheduled.'});
});
router.use((err, req,res,next) => {
    if (res.headersSent) return next(err);
    if (err.publicMessage) return res.status(err.status).json({message:err.publicMessage});
    if (['ER_DUP_ENTRY','23505'].includes(err.code)) return res.status(409).json({message:'Already assigned or recorded. Refresh the roster.'});
    console.warn('[PD] Request failed', err.code || 'service_unavailable');
    res.status(503).json({message:'Police records are temporarily unavailable.'});
});
module.exports = router;
