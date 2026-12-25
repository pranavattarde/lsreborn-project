'use strict';

const { randomBytes } = require('node:crypto');
const db = require('../db');
const { recordAudit } = require('../audit');
const { requireThat, roster } = require('./personnel');
const book = require('./book');
const storage = require('./storage');
const government = require('../government');
const { table, websiteOnly } = require('./workspace');
const discord = require('./discord');
const delivery = require('./delivery');

const shifts=table('shifts'), requests=table('requests'), notices=table('notices');
const suffix=db.isPostgres?'':' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const id=()=>randomBytes(12).toString('hex');
const day=86400000, threshold=7;
const date=v=>new Date(v).toISOString();
const today=()=>date(Date.now()+19800000).slice(0,10);
const validDate=d=>typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && date(d).startsWith(d);
const rows=async(conn,sql,args=[])=>(await conn.query(sql,args))[0];
const reasonFor=value=>{
    requireThat(typeof value==='string' && value.trim().length>=3 && value.trim().length<=500,'Provide a reason between 3 and 500 characters.',400);
    return value.trim();
};
async function initialize(){
    await db.query(`CREATE TABLE IF NOT EXISTS ${shifts} (
        id CHAR(24) PRIMARY KEY, discord_id VARCHAR(20) NOT NULL, ic_name VARCHAR(255) NOT NULL,
        started_ms BIGINT NOT NULL, ended_ms BIGINT, active_id VARCHAR(20) UNIQUE
    )${suffix}`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${requests} (
        id CHAR(24) PRIMARY KEY, discord_id VARCHAR(20) NOT NULL, created_ms BIGINT NOT NULL,
        state VARCHAR(16) NOT NULL, payload TEXT NOT NULL
    )${suffix}`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${notices} (
        id VARCHAR(100) PRIMARY KEY, created_ms BIGINT NOT NULL, payload TEXT NOT NULL
    )${suffix}`);
}

async function notice(conn,event){
    // Deduplicate reminder scans even when two managers run them together.
    const key=String(event.id);
    const [seen]=await rows(conn,'SELECT id FROM '+notices+' WHERE id=?',[key]);
    if(seen)return 0;
    const messages=websiteOnly?government.preview(event):[];
    if(websiteOnly && ['appoint','fire','decline'].includes(event.action)){
        const result=discord.announcement(event);
        messages.unshift({type:'response',target:'PD response channel',title:result.embeds[0].title,
            body:result.content+' · '+result.embeds[0].description});
    }
    await conn.query('INSERT INTO '+notices+' (id,created_ms,payload) VALUES(?,?,?)',[key,Date.now(),JSON.stringify(messages)]);
    if(!websiteOnly)await government.enqueue(conn,event);
    return 1;
}
async function resolve(conn,item){
    await conn.query('UPDATE '+requests+' SET state=?, payload=? WHERE id=?',[item.status,JSON.stringify(item),item.id]);
}
async function personnelEvent(conn,e){
    if(e.action==='fire'){
        await conn.query('UPDATE '+shifts+' SET active_id=NULL,ended_ms=? WHERE active_id=?',[Date.now(),e.discordId]);
        const open=await rows(conn,'SELECT payload FROM '+requests+" WHERE discord_id=? AND state IN ('approved','pending')",[e.discordId]);
        for(const record of open){
            const r=JSON.parse(record.payload);
            if(r.status==='pending'||(r.type==='leave'&&r.endDate>=today()))
                await resolve(conn,{...r,status:'cancelled',decisionReason:'Service terminated',reviewerId:e.actorId});
        }
    }
    await notice(conn,e.action==='correct'?{...e,action:'transfer'}:e);
}
async function summary(conn,actorId){
    const positions=book.layout((await book.read(conn)).tabs);
    const members=await rows(conn,'SELECT * FROM '+table('officers')+' WHERE callsign IS NOT NULL ORDER BY callsign');
    const history=await rows(conn,'SELECT * FROM '+shifts+' ORDER BY started_ms DESC LIMIT 500');
    const totals=await rows(conn,'SELECT discord_id, COUNT(ended_ms) AS completed, MAX(ended_ms) AS last_end, SUM(ended_ms-started_ms) AS duration FROM '+shifts+' GROUP BY discord_id');
    const duty=await rows(conn,'SELECT * FROM '+shifts+' WHERE active_id IS NOT NULL');
    const files=await rows(conn,'SELECT payload FROM '+requests+' ORDER BY created_ms DESC');
    const forms=files.map(x=>JSON.parse(x.payload));
    const start=new Map();
    for(const record of await rows(conn,'SELECT payload FROM '+table('decisions')+' ORDER BY seq_no DESC')){
        const event=JSON.parse(record.payload);
        if(!event.syncExisting&&['appoint','link'].includes(event.action)&&!start.has(event.discordId))start.set(event.discordId,Date.parse(event.createdAt));
    }
    const officers=members.map(m=>{
        const uid=m.discord_id, stats=totals.find(t=>t.discord_id===uid), active=duty.find(r=>r.active_id===uid);
        const onLeave=positions.find(s=>s.callsign===m.callsign)?.status==='Leave'||forms.some(f=>f.discordId===uid&&f.type==='leave'&&f.status==='approved'&&f.startDate<=today()&&f.endDate>=today());
        const days=Math.floor((Date.now()-(Math.max(start.get(uid)||0,Number(stats?.last_end||0))||Date.now()))/day);
        return {discordId:uid,icName:m.ic_name,department:m.department,rank:m.rank_name,callsign:m.callsign,badge:m.badge,strikes:m.strikes,
            onDutySince:active?date(Number(active.started_ms)):null,lastDutyAt:stats?.last_end?date(Number(stats.last_end)):null,
            minutes:Math.floor(Number(stats?.duration||0)/60000),shifts:Number(stats?.completed||0),onLeave,
            days,inactive:!onLeave&&!active&&days>=threshold};
    });
    return {websiteOnly,actorId,officers,inactivityDays:threshold,requests:forms,shifts:history.map(s=>({
        id:s.id,discordId:s.discord_id,icName:s.ic_name,startedAt:date(Number(s.started_ms)),endedAt:s.ended_ms?date(Number(s.ended_ms)):null
    }))};
}
async function overview(actorId){
    const info=await summary(db,actorId);
    info.government=government.status();
    info.messages=websiteOnly?(await rows(db,'SELECT * FROM '+notices+' ORDER BY created_ms DESC LIMIT 100')).flatMap(n=>
        JSON.parse(n.payload).map((p,i)=>({...p,id:n.id+'-'+i,createdAt:date(Number(n.created_ms)),status:'preview'}))):await government.recent();
    return info;
}
function officer(ctx,discordId){
    const target=ctx.officers.find(o=>o.discordId===discordId&&o.callsign);
    requireThat(target,'Choose an active officer. Refresh to see current assignments.');
    requireThat(!ctx.pending.some(e=>e.discordId===discordId),'This officer has a pending game update.');
    requireThat(websiteOnly || require('./workspace').native || !delivery.gameConfigured() || target.citizenId,'Link this officer to FiveM before managing their records.');
    return target;
}
async function duty(ctx,actorId,body){
    const {conn}=ctx;
    const o=officer(ctx,body.discordId);
    const [shift]=await rows(conn,'SELECT * FROM '+shifts+' WHERE active_id=?',[o.discordId]);
    const now=Date.now(),begin=body.action==='start';
    requireThat(begin||body.action==='end','Choose start or end.',400);
    requireThat(begin?!shift:!!shift,begin?'Already on duty.':'There is no active shift.');
    if(begin) {
        const status=(await summary(conn,actorId)).officers.find(person=>person.discordId===o.discordId);
        requireThat(!status.onLeave,'This officer is on approved leave.');
        requireThat(ctx.rows.find(s=>s.callsign===o.callsign)?.status!=='Suspended','This officer is suspended.');
        await conn.query('INSERT INTO '+shifts+' (id,discord_id,ic_name,started_ms,active_id) VALUES(?,?,?,?,?)',
            [id(),o.discordId,o.icName,now,o.discordId]);
    }else await conn.query('UPDATE '+shifts+' SET active_id=NULL,ended_ms=? WHERE id=?',[now,shift.id]);
    await notice(conn,{...o,id:id(),actorId,action:'shift',status:begin?'Shift started':'Shift completed',
        minutes:begin?undefined:Math.floor((now-Number(shift.started_ms))/60000)});
    return begin?'Shift started.':'Shift recorded.';
}
function validateTarget(ctx,o,body){
    const slots=roster(ctx.rows,ctx.officers,ctx.pending);
    const target=slots.find(s=>s.callsign===body.callsign&&s.rank===body.rank&&s.department===body.department);
    requireThat(target?.state==='available','That assignment is no longer open. Choose another slot.');
    if(body.type==='promotion'){
        const hierarchy=[...new Set(slots.filter(s=>s.department===o.department).map(s=>s.rank))];
        requireThat(o.department===target.department&&hierarchy.indexOf(target.rank)<hierarchy.indexOf(o.rank),'Choose a higher rank in the current department.');
    }
    return {department:target.department,rank:target.rank,callsign:target.callsign};
}
const movements=['transfer','promotion'];
const operationName=type=>movements.includes(type)?type+'_request':type;
async function request(ctx,actorId,body){
    const {conn}=ctx, o=officer(ctx,body.discordId);
    const {type}=body;
    requireThat(['leave','appeal',...movements].includes(type),'Choose a valid request.',400);
    const forms=(await rows(conn,'SELECT payload FROM '+requests+' WHERE discord_id=?',[o.discordId])).map(r=>JSON.parse(r.payload));
    requireThat(!forms.some(r=>r.status==='pending'&&(r.type===type||movements.includes(type)&&movements.includes(r.type))),
        'A request for this change is already awaiting review.');
    const item={id:id(),type,discordId:o.discordId,icName:o.icName,reason:reasonFor(body.reason),status:'pending',
        createdAt:date(Date.now()),actorId,expectedCallsign:o.callsign,expectedStrikes:o.strikes};
    if(type==='leave'){
        const {startDate,endDate}=body;
        requireThat(validDate(startDate)&&validDate(endDate)&&startDate<=endDate&&endDate>=today(),'Enter a valid current or future leave period.',400);
        requireThat(!forms.some(f=>f.type==='leave'&&f.status==='approved'&&startDate<=f.endDate&&endDate>=f.startDate),'This period overlaps another leave.');
        Object.assign(item,{startDate,endDate});
    }else if(type==='appeal')requireThat(o.strikes>0,'This officer has no active strikes.');
    else Object.assign(item,validateTarget(ctx,o,body));
    await conn.query('INSERT INTO '+requests+' (id,discord_id,created_ms,state,payload) VALUES(?,?,?,?,?)',
        [item.id,item.discordId,Date.now(),item.status,JSON.stringify(item)]);
    await notice(conn,{...o,...item,action:operationName(type)});
    return 'Request submitted for review.';
}
async function review(ctx,actorId,body,key){
    const {conn}=ctx;
    const [record]=await rows(conn,'SELECT payload FROM '+requests+' WHERE id=? FOR UPDATE',[key]);
    const item=record&&JSON.parse(record.payload);
    requireThat(item?.status==='pending','Request already closed or unavailable.');
    requireThat(actorId!==item.discordId,'A different manager must review your request.');
    requireThat(['approve','deny'].includes(body.decision),'Choose approve or deny.',400);
    const approve=body.decision==='approve',o=officer(ctx,item.discordId);
    item.decisionReason=reasonFor(body.reason);
    item.reviewerId=actorId;
    item.status=approve?'approved':'denied';
    item.reviewedAt=date(Date.now());
    if(approve&&item.type==='leave'){
        requireThat(item.endDate>=today(),'This requested leave has already ended.');
        if(item.startDate<=today())requireThat(!(await rows(conn,'SELECT id FROM '+shifts+' WHERE active_id=?',[item.discordId])).length,
            'End the current shift before approving leave.');
    }else if(approve){
        const target=movements.includes(item.type)?validateTarget(ctx,o,item):{};
        await storage.change(ctx,{actorId,snapshot:ctx.snapshot,subject:item.discordId,action:item.type==='appeal'?'overturn':'transfer',
            body:{...target,expectedCallsign:item.expectedCallsign,expectedStrikes:item.expectedStrikes,reason:item.decisionReason}});
    }
    await resolve(conn,item);
    await notice(conn,{...o,...item,id:item.id+'-'+item.status,actorId,action:operationName(item.type)});
    return 'Request '+item.status+'.';
}
async function scan(ctx,actorId){
    const {conn}=ctx;
    let count=0;
    for(const o of (await summary(conn,actorId)).officers.filter(p=>p.inactive)){
        count+=await notice(conn,{...o,id:'inactive-'+o.discordId+'-'+today(),action:'inactivity',actorId});
    }
    if(websiteOnly){
        const upcoming=await rows(conn,`SELECT id,character_name,discord_id,interview_at FROM pd_applications a
            WHERE status='approved' AND interview_at IS NOT NULL AND NOT EXISTS
            (SELECT 1 FROM pd_web_decisions d WHERE d.application_id=a.id)
            UNION ALL SELECT id,character_name,discord_id,interview_at FROM pd_web_interviews i
            WHERE interview_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pd_web_decisions d WHERE d.application_id=i.id)`);
        for(const a of upcoming.filter(a=>Date.parse(a.interview_at+':00+05:30')>Date.now()))
            count+=await notice(conn,{id:'reminder-'+a.id,icName:a.character_name,discordId:a.discord_id,
                action:'interview_reminder',interviewAt:a.interview_at,applicationId:a.id});
    }
    return count?'Recorded '+count+' new reminder checks.':'No new reminders due.';
}

let timer;
function start(){
    if(websiteOnly||timer||!government.status().enabled)return;
    timer=setInterval(()=>storage.locked(ctx=>scan(ctx,'system')).catch(()=>console.warn('[PD] Attendance check deferred.')),3600000).unref();
}
function stop(){clearInterval(timer);timer=null;}
function routes(router){
    router.get('/operations',async(req,res)=>res.json(await overview(req.user.id)));
    const handle=fn=>async(req,res)=>{
        const snapshot=fn===review && req.body.decision==='approve' && require('./workspace').native
            ? await require('./native').snapshot() : null;
        const message=await storage.locked(async ctx=>{
            ctx.snapshot=snapshot;
            ctx.authorization=req.pd;
            const result=await fn(ctx,req.user.id,req.body,req.params.id);
            await recordAudit(ctx.conn,req.user.id,'PD '+(websiteOnly?'test ':'')+fn.name+' '+(req.params.id||req.body.discordId||''));
            return result;
        });
        res.json({message});
    };
    router.post('/operations/duty',handle(duty));
    router.post('/operations/requests',handle(request));
    router.post('/operations/requests/:id',handle(review));
    router.post('/operations/messages/:id/retry',handle(async function retryMessage(ctx,actorId,body,job){
        requireThat(!websiteOnly,'No messages are sent from this workspace.');
        requireThat(await government.retry(job,ctx.conn),'No blocked message to retry.');
        return 'Retry scheduled.';
    }));
    router.post('/operations/scan',handle(scan));
}
module.exports={initialize,start,stop,routes,personnelEvent};
