'use strict';

const express = require('express');
const { bearer, unavailable, expired } = require('../middleware/auth');
const { sessions } = require('../auth/sessions');
const { getAllowedOrigins } = require('../origins');
const { requireThat } = require('../pd/personnel');
const storage = require('../pd/storage');
const delivery = require('../pd/delivery');
const discord = require('../pd/discord');
const {websiteOnly, workspace, gameMode,viaRelay,native} = require('../pd/workspace');
const game = require('../pd/native');
const acl = require('../pd/access');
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
let jobTimer;
const worker = delivery.worker();
async function initialize() {
    if (!initializing) {
        initializing = storage.initialize().then(async () => {
            await operations.initialize();
            await delivery.loadPairing();
            if(viaRelay)await gameRoster.initialize();
            if(native)await require('../pd/inbound').initialize();
            await mdt.initialize?.();
            if (!websiteOnly) {
                await government.initialize();
                government.start();
                operations.start();
                book.start();
                worker.wake();
                if(native && !jobTimer && process.env.NODE_ENV!=='test'){
                    const update=()=>game.refreshJobs().catch(()=>console.warn('[PD] Saved job sync deferred'));
                    jobTimer=setInterval(update,45000).unref();
                    void update();
                }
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
router.stop = async () => { clearInterval(jobTimer); operations.stop(); await book.stop(); await worker.stop(); await mdt.stop?.(); await government.stop(); };
router.use((req,res,next) => { res.set('Cache-Control','private, no-store'); next(); });
const ready = async (req,res,next) => { await initialize(); next(); };

const bridge = express.Router();
bridge.use(ready, delivery.bridgeOnly);
if (native) {
    bridge.post('/sheet-refresh',async(req,res)=>{
        // Only the two reviewed exports can be imported. The merge is one-time and
        // preserves a preimage, so a replay cannot undo a newer personnel change.
        const {tabs,previous}=req.body;
        const digest=x=>require('node:crypto').createHash('sha256').update(JSON.stringify(x)).digest('hex');
        requireThat(Array.isArray(tabs)&&Array.isArray(previous)&&
            digest(tabs)==='27c6acb8e7eebba64a0d6912f34602a6ca9a8d25a5e6b28446aed85064589106'&&
            digest(previous)==='6239757ff5c24c3fe2db50d2b8f3b281dffe3834fc179880e9dd2742b0f40da1',
            'Unexpected roster source.',400);
        res.json(await require('../pd/sheetRefresh').apply(tabs,previous));
    });
    bridge.post('/reconcile',async(req,res)=>res.json(await game.refreshJobs()));
    bridge.get('/status', async (req,res) => {
        // This private, bridge-authenticated diagnostic exposes counts only.
        // A FiveM timeout must not mask a working application queue.
        const channel=require('../pdInterview').destination();
        const [data,registry,[queue],outcomes,invites,roles,saleRole]=await Promise.all([
            game.invoke('roster').catch(()=>null),
            book.read(),
            require('../db').query(`SELECT interview_delivery,COUNT(*) AS total FROM pd_applications
                WHERE status='approved' AND interview_at IS NOT NULL AND interview_delivery IS NOT NULL
                GROUP BY interview_delivery`),
            discord.channelReady(),channel ? discord.channelReady(channel) : 'unconfigured',discord.roleReadiness(),
            require('../pd/saleRole').readiness()
        ]);
        res.json({ writable:!!data?.writable, positions:data?.positions?.length??null, registry:registry.imported,
            jobSync:!!data?.jobSync, matched:data?.characters?.filter(c=>c.syncStatus==='matched').length??null,
            discord:outcomes, interviewChannel:invites,roles,saleRole,
            interviews:Object.fromEntries(queue.map(r=>[r.interview_delivery,Number(r.total)])) });
    });
    bridge.use((req,res)=>res.status(409).json({message:'The direct database connector is active.'}));
}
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
        req.user = await sessions.userFor(bearer(req), { refreshRoles:write || req.query.refresh==='1' });
    } catch (error) {
        return unavailable(res,error,'pd_verify');
    }
    if(!req.user)return expired(res);
    const tier=acl.tier(req.user);
    if(!tier||(!native && tier!=='management'))return res.status(403).json({
        code:'pd_role_required',message:'A police department role is required.'});
    req.pdTier=tier;
    next();
});

router.use(ready);
router.use(async(req,res,next)=>{
    if(native){
        const read=['GET','HEAD'].includes(req.method);
        const shared=(read&&['/workspace','/game-roster'].includes(req.path)) || /^\/mdt(?:\/|$)/.test(req.path);
        const hr=(read&&req.path==='/state') || (req.method==='POST' &&
            /^\/(?:interviews\/[1-9]\d*|game-roster\/[1-9]\d*|link|officers\/\d+\/(?:transfer|strike)|events\/[a-f0-9]{24}\/retry)$/.test(req.path));
        requireThat(req.pdTier==='management'||shared||(req.pdTier==='hr'&&hr),'This action is not available to your PD role.',403);
        // A negative interview result never changes a game assignment.
        // Application decisions still require fresh Discord authorization.
        const decline=req.method==='POST' && /^\/interviews\/[1-9]\d*$/.test(req.path) && req.body?.outcome==='decline';
        const scoped=decline ? {access:acl.flags(req.pdTier,null)} :
            await game.accessFor(req.user,{allowMissingRank:read && ['/workspace','/state'].includes(req.path)});
        req.pd={...scoped,user:req.user};
    }
    next();
});
router.get('/workspace', (req,res) => res.json({workspace,access:req.pd?.access}));
router.use((req,res,next)=>{
    if(!['GET','HEAD'].includes(req.method)){
        requireThat(req.body?.workspace===workspace,'Your PD workspace changed. Reload the portal before saving.');
        if(gameMode)delete req.body.workspace;
    }
    next();
});
if (native) {
    router.get(['/mdt','/mdt/:key','/mdt/:key/:id'],async(req,res)=>{
        const {key,id}=req.params;
        res.json(await game.invoke(id?'detail':'readMdt',{authority:req.pd.authority,key,id,query:req.query}));
    });
    router.get('/game-roster',async(req,res)=>res.json(await game.getRoster(req.pd.access)));
    router.post('/game-roster/:id',async(req,res)=>{
        requireThat(/^[1-9]\d{0,9}$/.test(req.params.id),'Invalid FiveM position.',400);
        res.json(await game.editSlot(Number(req.params.id),req.body,req.user.id,req.pd));
    });
    const write = async(req,res)=>{
        const {key,id=null}=req.params;
        const saved=await game.invoke('mdt',{key,id,actorId:req.user.id,authority:req.pd.authority,body:req.body});
        res.status(id ? 200 : 201).json(saved);
    };
    router.post('/mdt/:key',write);
    router.patch('/mdt/:key/:id',write);
}
if(!native)router.use('/mdt',mdt);
operations.routes(router);
router.get('/records',async(req,res)=>res.json(await book.read()));
router.post('/records',async(req,res)=>res.json(await book.edit(req.body,req.user.id)));
router.post('/roster',async(req,res)=>{
    if(gameMode)requireThat(delivery.gameConfigured(),'The game bridge is not configured.',503);
    const event=await storage.editOfficer(req.user.id,req.body,req.pd);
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
    if(native){
        for(const s of state.slots){
            s.canAssign=acl.lower(req.pd.access,s);
            s.canManageOfficer=acl.lower(req.pd.access,s) && s.officer?.discordId!==req.user.id;
        }
        if(req.pdTier==='hr'){
            state.history=state.history.filter(e=>['appoint','decline','transfer','link','strike'].includes(e.action));
        }
        state.sync.game=false;
        state.sync.nativeRoster=true;
        try{
            const snapshot=await game.snapshot();
            game.constrain(state,snapshot);
            state.sync.bridge={online:true,last:snapshot.updatedAt};
        }catch{
            state.sync.bridge={online:false,last:null,issue:'source_unavailable'};
        }
    }else if(viaRelay){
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
    if(args.action==='fire')requireThat(req.pdTier==='management','Only SALE Management may dismiss officers.',403);
    if (gameMode && args.action !== 'decline') requireThat(delivery.gameConfigured(), 'The game bridge is not configured.', 503);
    if (!websiteOnly && ['appoint','decline','fire'].includes(args.action)) {
        requireThat(discord.configured(), 'Configure the LSReborn Discord bot first.', 503);
    }
    const event = await storage.commit({ ...args, actorId:req.user.id, body:req.body,authorization:req.pd });
    if(!websiteOnly)worker.wake();
    const summary = event.action==='appoint' ? ' Badge #'+event.badge+' · '+event.department+' '+event.rank+' · '+event.callsign+'.' : '';
    const message=websiteOnly ? 'Saved in the website test workspace.' :
        native && ['appoint','fire'].includes(event.action) ? 'Saved. Discord will post after FiveM confirms the roster. Check Activity.' :
        ['appoint','decline','fire'].includes(event.action) ? 'Decision saved. Discord response queued. Check Activity for delivery status.' :
        native && event.action==='strike' ? 'Strike recorded on the website.' :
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
    await storage.retry(req.params.id,req.user.id,req.pd);
    worker.wake();
    res.status(202).json({message:'Retry scheduled.'});
});
router.use((err, req,res,next) => {
    if (res.headersSent) return next(err);
    if (err.publicMessage) return res.status(err.status).json({message:err.publicMessage,code:err.code});
    if (['ER_DUP_ENTRY','23505'].includes(err.code)) return res.status(409).json({message:'Already assigned or recorded. Refresh the roster.'});
    console.warn('[PD] Request failed', err.code || 'service_unavailable');
    res.status(503).json({message:'Police records are temporarily unavailable.'});
});
module.exports = router;
