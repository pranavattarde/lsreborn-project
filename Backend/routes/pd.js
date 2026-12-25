'use strict';

const express = require('express');
const { bearer } = require('../middleware/auth');
const { sessions } = require('../auth/sessions');
const { getAllowedOrigins } = require('../origins');
const { requireThat } = require('../pd/personnel');
const storage = require('../pd/storage');
const delivery = require('../pd/delivery');
const discord = require('../pd/discord');
const {websiteOnly, workspace, gameMode,viaRelay} = require('../pd/workspace');
const book = require('../pd/book');
const government = require('../government');
const operations = require('../pd/operations');
const gameRoster=require('../pd/gameRoster');
const relay = viaRelay ? require('../pd/mdt/relay').createRelay() : null;
const mdt = !gameMode ? require('../pd/mdt/website').createWebsiteMdt()
    : relay ? relay.router
    : require('../pd/mdt').createMdtRouter({ getActor:req => req.user.id });

const router = express.Router();
let initializing;
const worker = delivery.worker();
async function initialize() {
    if (!initializing) {
        initializing = storage.initialize().then(async () => {
            await operations.initialize();
            await delivery.loadPairing();
            if(viaRelay)await gameRoster.initialize();
            await mdt.initialize?.();
            if (!websiteOnly) {
                await government.initialize();
                government.start();
                operations.start();
                book.start();
                worker.wake();
            }
        }).catch(error => { initializing = null; throw error; });
    }
    return initializing;
}
// Keep external systems and optional PD tables out of the public site readiness path.
router.initialize = async () => {
    // A recovered server can be talking to a replacement database.
    initializing = null;
    await initialize().catch(() => console.warn('[PD] Local registry not ready. Will retry on access.'));
};
router.stop = async () => { operations.stop(); await book.stop(); await worker.stop(); await mdt.stop?.(); await government.stop(); };
router.use((req,res,next) => { res.set('Cache-Control','private, no-store'); next(); });
const ready = async (req,res,next) => { await initialize(); next(); };

// Short-lived one-use bootstrap bound to the exact deployment data and a private nonce.
router.post('/initialize-department',async(req,res)=>{
    const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(req.body||{})).digest('hex');
    if(hash!=='89e564bcc93695116b3bafcb0ccef07d9fb7fb027952e9acb0c5f11d473a6754')return res.sendStatus(404);
    if(!viaRelay)return res.status(409).json({issue:'Unexpected production workspace'});
    await initialize();
    const db=require('../db');
    const [[current]]=await db.query('SELECT fingerprint FROM pd_bridge_pair WHERE id=1');
    if(current && current.fingerprint!==req.body.fingerprint)return res.status(409).json({issue:'Already paired'});
    const before=await book.read();
    if(!before.imported)await book.importOnce(req.body.tabs);
    if(!current)await db.query('INSERT INTO pd_bridge_pair(id,fingerprint) VALUES(1,?)',[req.body.fingerprint]);
    await delivery.loadPairing();
    const b=await book.read();
    const state=await storage.directory('system',{});
    let channel=false;
    if(discord.configured()){
        try{
            const {botToken,guild}=require('../discordReadiness');
            const read=async path=>{
                const response=await fetch('https://discord.com/api/v10'+path,{method:'GET',headers:{Authorization:'Bot '+botToken()},redirect:'error',signal:AbortSignal.timeout(5000)});
                if(!response.ok)throw new Error();
                return response.json();
            };
            const [c,me,roles]=await Promise.all([read('/channels/1519956243144511558'),read('/users/@me'),read('/guilds/'+guild()+'/roles')]);
            const member=await read('/guilds/'+guild()+'/members/'+me.id);
            const ids=[guild(),...member.roles];
            let mask=roles.filter(r=>ids.includes(r.id)).reduce((m,r)=>m|BigInt(r.permissions),0n);
            const admin=!!(mask&8n);
            for(const matches of [o=>o.id===guild(),o=>o.type===0&&member.roles.includes(o.id),o=>o.type===1&&o.id===me.id]){
                const specific=c.permission_overwrites.filter(matches);
                const allow=specific.reduce((a,o)=>a|BigInt(o.allow),0n);
                const deny=specific.reduce((a,o)=>a|BigInt(o.deny),0n);
                mask=(mask&~deny)|allow;
            }
            const required=1024n|2048n|16384n;
            channel=c.guild_id===guild()&&[0,5].includes(c.type)&&(admin||(mask&required)===required);
        }catch{}
    }
    res.status(201).json({gameMode,configured:delivery.gameConfigured(),version:b.version,tabs:b.tabs.length,positions:state.slots.length,
        openLspd:state.slots.filter(s=>s.department==='LSPD'&&s.state==='available').length,
        nextBadge:state.nextBadge,responseChannel:channel,sync:(await gameRoster.health()).online});
});

const bridge = express.Router();
bridge.use(ready, delivery.bridgeOnly);
bridge.post('/pull', async (req,res) => res.json({ items:await delivery.pull() }));
bridge.post('/ack', async (req,res) => {
    await delivery.acknowledge(req.body);
    res.json({ok:true});
});
if(relay){
    relay.mount(bridge);
    bridge.post('/roster',async(req,res)=>res.json(await gameRoster.receive(req.body)));
}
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

router.use(ready);
router.get('/workspace', (req,res) => res.json({workspace}));
router.use((req,res,next)=>{
    if(!['GET','HEAD'].includes(req.method)){
        requireThat(req.body?.workspace===workspace,'Your PD workspace changed. Reload the portal before saving.');
        if(gameMode)delete req.body.workspace;
    }
    next();
});
router.use('/mdt',mdt);
operations.routes(router);
router.get('/records',async(req,res)=>res.json(await book.read()));
router.post('/records',async(req,res)=>res.json(await book.edit(req.body,req.user.id)));
router.post('/roster',async(req,res)=>{
    if(gameMode)requireThat(delivery.gameConfigured(),'The game bridge is not configured.',503);
    const event=await storage.editOfficer(req.user.id,req.body);
    if(!websiteOnly)worker.wake();
    res.json({id:event.id,message:'Roster saved. Badge #'+event.badge+' · Callsign '+event.callsign+'.'});
});
router.post('/sync-existing',async(req,res)=>{
    requireThat(delivery.gameConfigured(),'The game bridge is not configured.',503);
    const event=await storage.syncExisting(req.user.id,req.body);
    worker.wake();
    res.status(202).json({id:event.id,message:'FiveM link queued. Check Activity for the game confirmation.'});
});
router.post('/test-interviews',async(req,res)=>res.status(201).json(await storage.createTestInterview(req.user.id,req.body)));
router.get('/state', async (req,res) => {
    const state = await storage.directory(req.user.id, {
        discord:!websiteOnly && discord.configured(), game:!websiteOnly && delivery.gameConfigured(),
        government:!websiteOnly && government.status().enabled
    });
    if(viaRelay){
        const health=await gameRoster.health();
        state.sync.bridge=health;
        state.sync.game=state.sync.game&&health.online;
    }
    const documentId = process.env.PD_SOP_DOCUMENT_ID?.trim();
    if (/^[a-zA-Z0-9_-]{16,150}$/.test(documentId || '')) {
        state.sop = 'https://docs.google.com/document/d/' + documentId + '/edit?tab=t.0';
    }
    res.json(state);
});
async function apply(req, res, args) {
    if (gameMode && args.action !== 'decline') requireThat(delivery.gameConfigured(), 'The game bridge is not configured.', 503);
    if (!websiteOnly && ['appoint','decline','fire'].includes(args.action)) {
        requireThat(discord.configured(), 'Configure the LSReborn Discord bot first.', 503);
    }
    const event = await storage.commit({ ...args, actorId:req.user.id, body:req.body });
    if(!websiteOnly)worker.wake();
    const summary = event.action==='appoint' ? ' Badge #'+event.badge+' · '+event.department+' '+event.rank+' · '+event.callsign+'.' : '';
    const message=websiteOnly ? 'Saved in the website test workspace.' :
        ['appoint','decline','fire'].includes(event.action) ? 'Decision saved. Discord response queued. Check Activity for delivery status.' :
        gameMode ? 'Change saved. Check Activity for game confirmation.' : 'Change saved to the department roster.';
    res.status(202).json({id:event.id,message:message+summary});
}
router.post('/interviews/:id', (req,res) => {
    requireThat(/^-?[1-9]\d{0,9}$/.test(req.params.id) && Math.abs(Number(req.params.id)) <= 2147483647 && (websiteOnly||Number(req.params.id)>0) &&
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
