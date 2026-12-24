'use strict';

const { createHash,randomUUID } = require('node:crypto');
const db = require('../db');
const { preview,snapshot } = require('./plan');
const { configuration,createClient,problem } = require('./discord');

const config = () => configuration(process.env);
const scope = c => [c.guild,c.bot];
const one = async (conn,sql,params=[]) => (await conn.query(sql,params))[0][0];
const suffix = db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const tenant='guild_id=? AND bot_id=?';
const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0,24);
const scoped = (key='job_id') => db.isPostgres ? 'ON CONFLICT DO NOTHING' : 'ON DUPLICATE KEY UPDATE '+key+'='+key;
const minutes=60000;

function status() {
    const {enabled,issue,reminder}=config();
    return {enabled,issue,reminderMinutes:reminder};
}
async function initialize() {
    const c=config();
    if (!c.enabled) return;
    await db.query('CREATE TABLE IF NOT EXISTS pd_gov_gate (' +
        'guild_id VARCHAR(20) NOT NULL, bot_id VARCHAR(20) NOT NULL, owner_key VARCHAR(36), lease_ms BIGINT NOT NULL,' +
        ' PRIMARY KEY(guild_id,bot_id))'+suffix);
    await db.query('INSERT INTO pd_gov_gate(guild_id,bot_id,lease_ms) VALUES (?,?,0) '+scoped('lease_ms'), scope(c));
    await db.query('CREATE TABLE IF NOT EXISTS pd_gov_names (' +
        'guild_id VARCHAR(20) NOT NULL, bot_id VARCHAR(20) NOT NULL, discord_id VARCHAR(20) NOT NULL,' +
        ' original_name VARCHAR(100), assigned_name VARCHAR(100) NOT NULL, PRIMARY KEY(guild_id,bot_id,discord_id))'+suffix);
    await db.query('CREATE TABLE IF NOT EXISTS pd_gov_jobs (' +
        'job_id CHAR(24) PRIMARY KEY,guild_id VARCHAR(20) NOT NULL,bot_id VARCHAR(20) NOT NULL,' +
        ' source_ref VARCHAR(128) NOT NULL,kind VARCHAR(24) NOT NULL,payload TEXT NOT NULL,state VARCHAR(16) NOT NULL,' +
        ' attempts INT NOT NULL,created_ms BIGINT NOT NULL,due_ms BIGINT NOT NULL,issue VARCHAR(60),receipt VARCHAR(20))'+suffix);
}

// Jobs are produced inside the caller's transaction. Never scan old applications
// or import test events when enabling the integration for the first time.
async function enqueue(conn,input) {
    const c=config();
    if (!c.enabled || input.websiteOnly || input.preview || input.test || input.mode && input.mode !== 'live') return;
    const event=snapshot(input);
    if(!event.id)throw problem('missing_event_id');
    const now=Date.now();
    const reminder=event.action==='interview_reminder';
    const appointment=reminder ? Date.parse(event.interviewAt+':00+05:30') : 0;
    if (reminder && (!Number.isFinite(appointment)||appointment<=now)) return;
    const due=reminder?Math.max(now,appointment-c.reminder*minutes):now;
    for(const notice of preview(event)) {
        const id=hash([...scope(c),String(event.id),event.action,event.status||'',notice.type]);
        await conn.query('INSERT INTO pd_gov_jobs(job_id,guild_id,bot_id,source_ref,kind,payload,state,attempts,created_ms,due_ms)' +
            " VALUES(?,?,?,?,?,?,'pending',0,?,?) "+scoped(), [id,...scope(c),String(event.id).slice(0,128),notice.type,
            JSON.stringify({event,notice}),now,due]);
    }
}
async function recent() {
    const c=config();
    if (!c.enabled) return [];
    const [rows]=await db.query('SELECT job_id,payload,state,created_ms,due_ms,issue FROM pd_gov_jobs WHERE '+tenant+
        ' ORDER BY created_ms DESC,job_id DESC LIMIT 100',scope(c));
    return rows.map(row=>({id:row.job_id,...JSON.parse(row.payload).notice,status:row.state,issue:row.issue,
        createdAt:new Date(Number(row.created_ms)).toISOString(), dueAt:new Date(Number(row.due_ms)).toISOString()}));
}
async function retry(id,conn=db) {
    const c=config();
    if (!c.enabled || !/^[a-f0-9]{24}$/.test(id))return false;
    const [result]=await conn.query("UPDATE pd_gov_jobs SET state='pending',attempts=0,issue=NULL,due_ms=? WHERE "+
        tenant+" AND job_id=? AND state='blocked'",[Date.now(),...scope(c),id]);
    return result.affectedRows===1;
}

function names(c,id) {
    const args=[...scope(c),id],key=tenant+' AND discord_id=?';
    return {
        get:()=>one(db,'SELECT original_name,assigned_name FROM pd_gov_names WHERE '+key,args),
        save:async(original,assigned)=>{
            await db.query('INSERT INTO pd_gov_names(guild_id,bot_id,discord_id,original_name,assigned_name) VALUES (?,?,?,?,?) '+
                (db.isPostgres?'ON CONFLICT(guild_id,bot_id,discord_id) DO UPDATE SET assigned_name=EXCLUDED.assigned_name':
                    'ON DUPLICATE KEY UPDATE assigned_name=?'),
            [...args,original,assigned,...(db.isPostgres ? [] : [assigned])]);
        },
        clear:()=>db.query('DELETE FROM pd_gov_names WHERE '+key,args)
    };
}
async function active(c,event,notice) {
    if(event.action==='interview_reminder') {
        const row=await one(db,"SELECT a.interview_at,a.discord_id FROM pd_applications a WHERE a.id=? AND a.status='approved'"+
            ' AND NOT EXISTS(SELECT 1 FROM pd_decisions d WHERE d.application_id=a.id)',[event.applicationId]);
        if (!row || row.discord_id!==event.discordId || row.interview_at!==event.interviewAt ||
            Date.parse(event.interviewAt+':00+05:30')<=Date.now()) throw problem('superseded');
    }
    if(!['member','onboarding'].includes(notice.type))return;
    const person=await one(db,'SELECT rank_name,callsign,department,badge FROM pd_officers WHERE discord_id=?',[event.discordId]);
    if (!person || String(person.badge)!==String(event.badge)) throw problem('superseded');
    if (event.action==='fire') {
        if(person.callsign) throw problem('superseded');
        return; // Remove Government access even if the officer is offline in FiveM.
    }
    if (person.rank_name!==event.rank || person.callsign!==event.callsign || person.department!==event.department)
        throw problem('superseded');
    const game=await one(db,"SELECT state FROM pd_delivery WHERE event_id=? AND destination='game'",[event.id]);
    if(game?.state!=='sent')throw problem('awaiting_fivem',{defer:true});
    if(notice.type==='onboarding') {
        const roles=await one(db,"SELECT state FROM pd_gov_jobs WHERE "+tenant+" AND source_ref=? AND kind='member'",
            [...scope(c),event.id]);
        if(roles?.state!=='sent')throw problem('awaiting_roles',{defer:true});
    }
}

async function monitor(c) {
    // A process may have died between a successful Discord POST and the SQL
    // receipt. Keep that outcome visible for review instead of guessing.
    await db.query("UPDATE pd_gov_jobs SET state='unconfirmed',issue='check_channel' WHERE "+tenant+
        " AND state='posting' AND due_ms<=?",[...scope(c),Date.now()]);
    const [jobs]=await db.query("SELECT job_id,kind,issue FROM pd_gov_jobs WHERE "+tenant+
        " AND state IN ('blocked','unconfirmed') AND kind<>'management' AND NOT EXISTS("+
        " SELECT 1 FROM pd_gov_jobs m WHERE m.source_ref=CONCAT('bot-',pd_gov_jobs.job_id) AND m.guild_id=pd_gov_jobs.guild_id"+
        ' AND m.bot_id=pd_gov_jobs.bot_id) LIMIT 10',scope(c));
    for(const j of jobs) await enqueue(db,{id:'bot-'+j.job_id,action:'sync_error',destination:j.kind,status:j.issue});
    // Older MySQL installations can use a different collation for pd_delivery.
    // These opaque source identifiers are ASCII and must match byte-for-byte.
    const source = db.isPostgres ? 'source_ref' : 'CAST(source_ref AS BINARY)';
    const [failed]=await db.query("SELECT d.event_id,d.destination,d.issue FROM pd_delivery d WHERE d.state='blocked'"+
        ' AND EXISTS(SELECT 1 FROM pd_gov_jobs WHERE '+tenant+' AND '+source+'=d.event_id)'+
        " AND NOT EXISTS(SELECT 1 FROM pd_gov_jobs WHERE "+tenant+" AND "+source+"=CONCAT('pd-',d.event_id,'-',d.destination)) LIMIT 10",
        [...scope(c),...scope(c)]);
    for(const d of failed)await enqueue(db,{id:'pd-'+d.event_id+'-'+d.destination,action:'sync_error',destination:d.destination,status:d.issue});
}

async function runCycle() {
    const c=config();
    if (!c.enabled)return;
    // Serialize this bot even when the website runs on several instances.
    // Restarts release the lease automatically. No DB connection is retained
    // during Discord calls, and each mutation checks the lease again.
    const key=randomUUID();
    const claim=async initial=>{
        const now=Date.now();
        const [result]=await db.query('UPDATE pd_gov_gate SET owner_key=?,lease_ms=? WHERE '+tenant+
            (initial?' AND lease_ms<=?':' AND owner_key=?'),[key,now+120000,...scope(c),initial?now:key]);
        return result.affectedRows===1;
    };
    if (!await claim(true))return;
    let wait=0;
    try {
        await monitor(c);
        const client=createClient(c);
        for(let index=0;index<10;index++){
            const j=await one(db,"SELECT job_id,payload,attempts FROM pd_gov_jobs WHERE "+tenant+
                " AND state='pending' AND due_ms<=? ORDER BY due_ms,created_ms,CASE WHEN kind='member' THEN 0 ELSE 1 END,job_id LIMIT 1",
            [...scope(c),Date.now()]);
            if (!j || !await claim(false))break;
            const {event,notice}=JSON.parse(j.payload);
            const check=async()=>{
                if(!await claim(false))throw problem('lease_lost');
                await active(c,event,notice);
            };
            let status='sent',issue=null,receipt=null,attempts=j.attempts+1,due=Date.now(),posting=false;
            try {
                await check();
                if(notice.type==='member') await client.syncMember(event,names(c,event.discordId),check);
                else receipt=await client.message({...notice,id:j.job_id},event,async()=>{
                    await check();
                    const [lock]=await db.query("UPDATE pd_gov_jobs SET state='posting',due_ms=? WHERE job_id=? AND state='pending'",
                        [Date.now()+120000,j.job_id]);
                    if(!lock.affectedRows)throw problem('lease_lost');
                    posting=true;
                });
            } catch(err) {
                if (err.code==='lease_lost')break;
                const safe=/^[a-z][a-z_0-9]{1,50}$/.test(err.code||'');
                issue=safe?err.code:'temporary_failure';
                if(err.code==='superseded')status='superseded';
                else if(err.uncertain || posting && !err.status)status='unconfirmed';
                else if(err.defer || err.status===429 || (err.retry || !safe) &&
                    attempts<(issue==='awaiting_guild_join'?288:6)) {
                    status='pending';
                    if(err.defer || err.status===429)attempts--;
                    const delay=err.defer?30000:Math.max(err.delay||0,Math.min(300000,5000 * 2**Math.min(attempts,6)));
                    due+=delay;
                    if(err.status===429) wait=delay;
                } else status='blocked';
            }
            await db.query('UPDATE pd_gov_jobs SET state=?,issue=?,attempts=?,due_ms=?,receipt=? WHERE job_id=? AND state=?'+
                ' AND EXISTS(SELECT 1 FROM pd_gov_gate WHERE '+tenant+' AND owner_key=?)',
                [status,issue,attempts,due,receipt,j.job_id,posting?'posting':'pending',...scope(c),key]);
            if(wait)break;
        }
    } finally {
        await db.query('UPDATE pd_gov_gate SET owner_key=NULL,lease_ms=? WHERE '+tenant+' AND owner_key=?',
            [Date.now()+wait,...scope(c),key]);
    }
}

let timer, running;
function runOnce() {
    if (!running)running=runCycle().finally(()=>{running=null;});
    return running;
}
function start() {
    if(timer || !config().enabled)return;
    const tick=()=>{void runOnce().catch(()=>console.warn('[Government] Worker deferred. Check bot activity and database readiness.'));};
    timer=setInterval(tick,15000).unref();
    tick();
}
async function stop() {
    clearInterval(timer);
    timer=null;
    await running?.catch(()=>{});
}
module.exports={initialize,status,enqueue,recent,retry,start,stop,runOnce,preview};
