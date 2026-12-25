'use strict';

const db = require('../db');
const { transaction } = require('../operations');
const { recordAudit } = require('../audit');
const { table, websiteOnly, gameMode, viaRelay, native } = require('./workspace');
const game = require('./native');
const book = require('./book');
const { gameConfigured } = require('./delivery');
const { randomInt } = require('node:crypto');
const { decision, roster, nextBadge, requireThat } = require('./personnel');

const suffix = db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
// SQL identifiers below are chosen only by the server's fixed workspace setting.
function scoped(conn) {
    return { query:(sql,args) => conn.query(sql.replace(/\bpd_(registry|officers|decisions|delivery)\b/g,
        (_,name)=>table(name)),args) };
}
async function initialize() {
    await book.initialize();
    const local=scoped(db);
    if(websiteOnly)await db.query(`CREATE TABLE IF NOT EXISTS pd_web_interviews (
        id INT PRIMARY KEY,discord_id VARCHAR(20) NOT NULL, character_name VARCHAR(100) NOT NULL,
        interview_at VARCHAR(16), created_ms BIGINT NOT NULL
    )${suffix}`);
    await local.query(`CREATE TABLE IF NOT EXISTS pd_registry (
        id INT PRIMARY KEY, revision INT NOT NULL, next_badge INT NOT NULL
    )${suffix}`);
    await local.query(`INSERT ${db.isPostgres ? '' : 'IGNORE '}INTO pd_registry (id,revision,next_badge)
        VALUES (1,0,1015) ${db.isPostgres ? 'ON CONFLICT (id) DO NOTHING' : ''}`);
    // A discharged officer keeps this row permanently. NULL releases the live slot.
    await local.query(`CREATE TABLE IF NOT EXISTS pd_officers (
        discord_id VARCHAR(20) PRIMARY KEY, citizen_id VARCHAR(50) UNIQUE ${websiteOnly ? 'NOT NULL' : ''},
        badge INT UNIQUE NOT NULL, callsign VARCHAR(12) UNIQUE, department VARCHAR(12),
        rank_name VARCHAR(100), ic_name VARCHAR(255) NOT NULL, sex VARCHAR(16), strikes SMALLINT NOT NULL
    )${suffix}`);
    // Old live registries required a character for every officer. Keep the unique
    // index and existing links, allowing unlinked officers to share SQL NULL.
    if(!websiteOnly){
        const [required]=await db.query(`SELECT column_name FROM information_schema.columns
            WHERE table_schema=${db.isPostgres?'current_schema()':'DATABASE()'} AND table_name=?
            AND column_name='citizen_id' AND is_nullable='NO'`,[table('officers')]);
        if(required.length)await local.query(db.isPostgres
            ? 'ALTER TABLE pd_officers ALTER COLUMN citizen_id DROP NOT NULL'
            : 'ALTER TABLE pd_officers MODIFY COLUMN citizen_id VARCHAR(50) NULL');
    }
    await local.query(`CREATE TABLE IF NOT EXISTS pd_decisions (
        seq_no INT PRIMARY KEY, event_id CHAR(24) NOT NULL UNIQUE, application_id INT UNIQUE,
        payload TEXT NOT NULL
    )${suffix}`);
    await local.query(`CREATE TABLE IF NOT EXISTS pd_delivery (
        event_id CHAR(24) NOT NULL, destination VARCHAR(10) NOT NULL,
        state VARCHAR(10) NOT NULL, attempts INT NOT NULL, due_ms BIGINT NOT NULL,
        issue VARCHAR(60), PRIMARY KEY (event_id,destination),
        FOREIGN KEY (event_id) REFERENCES pd_decisions(event_id)
    )${suffix}`);
}

const one = async (conn, sql, args = []) => (await conn.query(sql, args))[0][0];
const registry = (conn, lock = false) => one(conn, 'SELECT * FROM pd_registry WHERE id=1' + (lock ? ' FOR UPDATE' : ''));
async function records(conn) {
    const [people] = await conn.query('SELECT * FROM pd_officers');
    const [outstanding] = await conn.query(`SELECT e.payload FROM pd_decisions e WHERE EXISTS (
        SELECT 1 FROM pd_delivery d WHERE d.event_id=e.event_id AND d.destination IN ('game','sheet','native') AND d.state <> 'sent')`);
    const officers = people.map(p => ({
        discordId:p.discord_id, citizenId:p.citizen_id, badge:p.badge, icName:p.ic_name,
        sex:p.sex, strikes:p.strikes, callsign:p.callsign, department:p.department, rank:p.rank_name,
    }));
    return { officers, pending: outstanding.map(e => JSON.parse(e.payload)) };
}

async function nativeRecords() {
    const data=await records(scoped(db));
    return {...data,rows:book.layout((await book.read()).tabs,data.officers)};
}
async function directory(actor, sync) {
    const conn=scoped(db);
    const b=await book.read();
    const { officers, pending } = await records(conn);
    const rows=book.layout(b.tabs,officers);
    const { next_badge } = await registry(conn);
    const [apps] = await conn.query(`SELECT a.id,a.discord_id,a.character_name,a.submitted_at,a.interview_at FROM pd_applications a
        WHERE a.status='approved' AND a.discord_id<>? AND NOT EXISTS
        (SELECT 1 FROM pd_decisions d WHERE d.application_id=a.id) ORDER BY a.id DESC`, [actor]);
    if(websiteOnly) {
        const [tests]=await conn.query(`SELECT * FROM pd_web_interviews i WHERE NOT EXISTS
            (SELECT 1 FROM pd_decisions d WHERE d.application_id=i.id) ORDER BY created_ms DESC`);
        apps.unshift(...tests.map(a=>({...a,test:true,submitted_at:new Date(Number(a.created_ms)).toISOString()})));
    }
    const [recent] = await conn.query(`SELECT e.payload, d.destination, d.state, d.issue FROM
        (SELECT seq_no,event_id,payload FROM pd_decisions p WHERE EXISTS
          (SELECT 1 FROM pd_delivery t WHERE t.event_id=p.event_id AND t.state<>'sent')
          OR seq_no > (SELECT revision-100 FROM pd_registry WHERE id=1)) e
        LEFT JOIN pd_delivery d ON d.event_id=e.event_id ORDER BY e.seq_no DESC`);
    const log = new Map();
    for (const row of recent) {
        const { previous, citizenId, authority, ...event } = JSON.parse(row.payload);
        if (!log.has(event.id)) log.set(event.id, { ...event, delivery:{}, issues:{} });
        const entry = log.get(event.id);
        if(row.destination)entry.delivery[row.destination] = row.state;
        else entry.delivery.website='sent';
        if (row.issue) entry.issues[row.destination] = row.issue;
    }
    const history = [...log.values()];
    return {
        slots: roster(b.imported ? rows : null, officers, pending),
        applications:apps.map(a => ({id:a.id, discordId:a.discord_id, icName:a.character_name, test:!!a.test, interviewAt:a.interview_at, submittedAt:a.submitted_at})),
        nextBadge: b.imported ? nextBadge(rows, officers, next_badge) : null,
        revision:b.version, websiteOnly, sync: { ...sync, websiteOnly, rosterReady:b.imported, backup:b.backup.enabled, pending:history.filter(e => Object.values(e.delivery).some(s => s !== 'sent')).length },
        history,
    };
}
async function saveOfficer(conn, e, officers) {
    if (e.syncExisting) {
        const [result] = await conn.query(`UPDATE pd_officers SET citizen_id=?
            WHERE discord_id=? AND callsign=? AND citizen_id IS NULL`, [e.citizenId,e.discordId,e.callsign]);
        requireThat(result.affectedRows===1,'The officer changed. Refresh before linking a character.');
        return;
    }
    const fired = e.action === 'fire';
    const values = [fired ? null : e.callsign, fired ? null : e.department, fired ? null : e.rank,
        e.icName, e.sex, e.strikes];
    if (officers.some(o => o.discordId === e.discordId)) {
        await conn.query(`UPDATE pd_officers SET callsign=?, department=?, rank_name=?, ic_name=?, sex=?, strikes=?,
            citizen_id=COALESCE(citizen_id,?) WHERE discord_id=?`, [...values,e.citizenId,e.discordId]);
    } else {
        await conn.query(`INSERT INTO pd_officers (callsign,department,rank_name,ic_name,sex,strikes,discord_id,citizen_id,badge)
            VALUES (?,?,?,?,?,?,?,?,?)`, [...values, e.discordId, e.citizenId, e.badge]);
    }
}

const testAccount=()=>'90'+String(randomInt(100000000,999999999))+String(randomInt(10000000,99999999));
async function createTestInterview(actorId,{icName,discordId,interviewAt}){
    requireThat(websiteOnly,'This action is only available in the website test workspace.',404);
    requireThat(typeof icName==='string' && icName.trim().length>=2 && icName.trim().length<=100 &&
        !/^\d+$/.test(icName.trim()),'Enter a character name.',400);
    if(!discordId)discordId=testAccount();
    requireThat(typeof discordId==='string' && /^\d{17,20}$/.test(discordId) && discordId!==actorId,
        'Use a different account or leave the Discord ID empty.',400);
    requireThat(!interviewAt || require('../pdInterview').validSchedule(interviewAt),'Choose a future time in IST.',400);
    const id=-randomInt(1,2147483647);
    await transaction(async conn=>{
        await registry(scoped(conn),true);
        const [[pending]]=await conn.query(`SELECT i.id FROM pd_web_interviews i WHERE discord_id=? AND NOT EXISTS
            (SELECT 1 FROM pd_web_decisions d WHERE d.application_id=i.id)`,[discordId]);
        requireThat(!pending,'This candidate already has a test interview.');
        await conn.query('INSERT INTO pd_web_interviews(id,discord_id,character_name,interview_at,created_ms) VALUES(?,?,?,?,?)',
            [id,discordId,icName.trim(),interviewAt||null,Date.now()]);
        await recordAudit(conn,actorId,'PD test interview '+id);
    });
    return {id,message:'Test candidate created. No interview invitation was sent.'};
}

// One lock per workspace serializes assignments and dependent operations.
// External mutations run after commit. A bounded read validates the exact
// character and assignment before an interview can be recorded.
async function locked(work){
    return transaction(async conn=>{
        const sql=scoped(conn);
        const gate=await registry(sql,true);
        const b=await book.read(conn,true);
        const data=await records(sql);
        const rows=book.layout(b.tabs,data.officers);
        return work({conn,sql,gate,b,rows,...data});
    });
}
async function change(ctx,{ actorId, applicationId, action, subject, body, snapshot, authorization=ctx.authorization }){
    const {conn,sql,gate,b,rows,officers,pending}=ctx;
    const gameEnabled=!websiteOnly && !native && gameConfigured();
    requireThat(!gameMode || gameEnabled || native || action==='decline','The game bridge is not configured.',503);
    const pushSlot = native && !['decline','strike','overturn'].includes(action);
    if (pushSlot) {
        requireThat(action!=='sync','Use the native roster to update assignments.',400);
        requireThat(snapshot?.jobSync===true,'FiveM job sync must be online before changing personnel.',503);
        rows.historyBadges=[...(rows.historyBadges||[]), ...game.used(snapshot)];
    }
    if(viaRelay && !native && action!=='decline'){
        const source=await require('./gameRoster').health(conn);
        requireThat(source.online,'FiveM roster data is not current. Wait for a complete game update before assigning officers.',503);
    }
    requireThat(action==='decline'||b.imported,'The website roster is being initialized. Refresh in a moment.',503);
    if(action==='sync')requireThat(body.version===b.version,'The roster changed. Refresh before linking a character.');
    let application;
    if(applicationId){
        const test=websiteOnly && Number(applicationId)<0;
        application=await one(conn,test ?
            "SELECT id,discord_id,character_name,'approved' AS status FROM pd_web_interviews WHERE id=? FOR UPDATE" :
            'SELECT id,discord_id,character_name,status,interview_delivery,interview_retry_at FROM pd_applications WHERE id=? FOR UPDATE',[applicationId]);
        requireThat(!await one(sql,'SELECT event_id FROM pd_decisions WHERE application_id=?',[applicationId]),
            'This application already has an interview result.');
    }
    if(websiteOnly && ['appoint','link','assign'].includes(action)){
        const id=application?.discord_id||body.discordId;
        body={...body,citizenId:officers.find(o=>o.discordId===id)?.citizenId||body.citizenId||'WEB_'+id};
    }
    const event=decision({actorId,subject,application,body,action,officers,pending,rows,cursor:gate.next_badge,gameEnabled:gameEnabled || Boolean(snapshot?.jobSync),websiteOnly});
    if(native && action==='strike'){
        const acl=require('./access');
        requireThat(acl.lower(authorization?.access,event) &&
            JSON.stringify(acl.rosterActor(authorization.user,ctx))===JSON.stringify(authorization.authority),
            'Strikes require a verified higher rank.',403);
    }
    if (pushSlot) {
        event.rehire=officers.some(o=>o.discordId===event.discordId && o.badge===event.badge) || action==='link';
        game.check(event,snapshot);
        const acl=require('./access');
        acl.requirePersonnel(authorization?.access,event);
        event.authority=authorization.authority;
        const current=acl.rosterActor(authorization.user,ctx);
        requireThat(current.slot && JSON.stringify(current)===JSON.stringify(event.authority),
            'Your PD rank changed. Refresh your roster.',403);
        requireThat((await game.invoke('checkJob',game.jobEvent(event))).ok,
            'The saved FiveM job could not be verified.',503);
    }
    // Link-only edits must never confer a Discord role. A real appointment
    // and its role change share one committed decision and FiveM confirmation.
    if(pushSlot && ['appoint','assign','fire'].includes(action))event.roleChange=action==='fire'?'remove':'grant';
    if(action==='assign')event.action='link';
    if(application && !websiteOnly){
        const posting=application.interview_delivery==='posting';
        requireThat(!posting || Number(application.interview_retry_at)<=Date.now(),
            'Discord is posting this interview invitation. Retry the result in 15 seconds.');
        if(posting||['pending','sending'].includes(application.interview_delivery)){
            await conn.query('UPDATE pd_applications SET interview_delivery=?, interview_retry_at=0 WHERE id=?',
                [posting?'unconfirmed':'superseded',applicationId]);
        }
    }
    const revision=gate.revision+1;
    if(action!=='decline'){
        await saveOfficer(sql,event,officers);
        // A FiveM link changes no workbook fields (especially leave/suspension).
        if(action!=='sync')book.updateAssignment(b.tabs,event);
        await book.save(conn,b);
    }
    await sql.query('UPDATE pd_registry SET revision=?,next_badge=? WHERE id=1',
        [revision,['appoint','assign'].includes(action)?Math.max(gate.next_badge,event.badge+1):gate.next_badge]);
    await sql.query('INSERT INTO pd_decisions (seq_no,event_id,application_id,payload) VALUES (?,?,?,?)',
        [revision,event.id,event.applicationId,JSON.stringify(event)]);
    if(!websiteOnly){
        const destinations=[];
        if(pushSlot)destinations.push('native');
        if(event.roleChange)destinations.push('sale');
        if(gameEnabled && action!=='decline')destinations.push('game');
        if(['appoint','fire','decline'].includes(action))destinations.push('discord');
        for(const target of destinations){
            await sql.query("INSERT INTO pd_delivery (event_id,destination,state,attempts,due_ms) VALUES (?,?,'pending',0,0)",[event.id,target]);
        }
    }
    if(action!=='sync')await require('./operations').personnelEvent(conn,event);
    await recordAudit(conn,actorId,'PD '+(websiteOnly?'test ':'')+action+' '+event.id+' for '+event.discordId);
    return event;
}
async function commit(args) {
    const snapshot=native && !['decline','strike','overturn'].includes(args.action) ? await game.snapshot() : null;
    return locked(ctx=>change(ctx,{...args,snapshot}));
}
async function syncExisting(actorId,body){
    requireThat(!websiteOnly && gameConfigured(),'FiveM sync is not configured.',503);
    return locked(ctx=>change(ctx,{actorId,subject:body.discordId,action:'sync',body}));
}
async function retry(id, actorId, authorization) {
    requireThat(!websiteOnly,'External deliveries are disabled in the test workspace.');
    return transaction(async conn => {
        if(native){
            if(authorization?.access?.tier==='hr'){
                const decision=await one(conn,'SELECT payload FROM pd_decisions WHERE event_id=? FOR UPDATE',[id]);
                const event=decision && JSON.parse(decision.payload);
                requireThat(event && ['appoint','decline','transfer','link','strike'].includes(event.action)
                    && event.roleChange!=='remove','Only Management may retry this delivery.',403);
                require('./access').requirePersonnel(authorization.access,event);
            }
            const blocked=await one(conn,`SELECT e.payload FROM pd_decisions e JOIN pd_delivery d ON d.event_id=e.event_id
                WHERE e.event_id=? AND d.destination='native' AND d.state='blocked' FOR UPDATE`,[id]);
            if(blocked)require('./access').requirePersonnel(authorization?.access,JSON.parse(blocked.payload));
        }
        const [result] = await conn.query(`UPDATE pd_delivery SET state='pending', attempts=0, issue=NULL, due_ms=0
            WHERE event_id=? AND state='blocked'`, [id]);
        requireThat(result.affectedRows, 'No blocked deliveries to retry.');
        await recordAudit(conn, actorId, 'PD sync retry ' + id);
    });
}

async function editOfficer(actorId,body,authorization){
    const snapshot=native ? await game.snapshot() : null;
    return locked(async ctx=>{
        ctx.authorization=authorization;
        const {b,rows,officers,pending}=ctx;
        requireThat(b.imported&&body.version===b.version,'The roster changed. Refresh before editing.');
        const source=rows.find(r=>r.callsign===body.source);
        requireThat(source && !pending.some(e=>[e.callsign,e.previous?.callsign].includes(body.source)),
            'This position cannot be edited at this time.');
        const existing=officers.find(o=>o.callsign===body.source);
        const discordId=existing?.discordId || source.discordId;
        if(websiteOnly&&!body.discordId&&!existing)body={...body,discordId:/^\d{17,20}$/.test(discordId)?discordId:testAccount()};
        const candidate=body.discordId;
        requireThat(actorId!==candidate&&actorId!==discordId,'Another PD manager must edit your record.');
        requireThat(typeof body.reason==='string'&&body.reason.trim().length>=3&&body.reason.trim().length<=500,
            'Enter the reason for this change.',400);
        if(existing){
            requireThat(candidate===existing.discordId,'Account links cannot be reassigned.');
            const moving=body.callsign!==body.source;
            return change(ctx,{actorId,snapshot,subject:candidate,action:moving?'transfer':'correct',
                body:{...body,expectedCallsign:existing.callsign,expectedStrikes:existing.strikes}});
        }
        requireThat(!/^\d{17,20}$/.test(discordId)||discordId===candidate,'The recorded Discord account must match.');
        requireThat(body.callsign===source.callsign&&body.department===source.department&&body.rank===source.rank,
            'Link this position before changing its assignment.');
        requireThat(!source.rawBadge || source.badge, 'Resolve the damaged badge number before assigning this slot.');
        if(source.badge){
            requireThat(typeof body.icName==='string'&&body.icName.trim().length>0&&body.icName.trim().length<=100&&
                !/^\d+$/.test(body.icName.trim())&&['M','F'].includes(body.sex),'Enter a valid character name and sex.',400);
            requireThat(!rows.some(r=>r!==source&&r.icName.toLowerCase()===body.icName.trim().toLowerCase()),'That officer name is in use.');
            Object.assign(source,{icName:body.icName.trim(),sex:body.sex,reserved:false});
            return change(ctx,{actorId,snapshot,action:'link',body});
        }
        // Repair legacy placeholder rows only after explicit confirmation.
        requireThat(!source.reserved||body.confirmRepair===true,'Confirm the correction of this incomplete row.');
        if(source.reserved)Object.assign(source,{reserved:false,icName:'',discordId:''});
        return change(ctx,{actorId,snapshot,action:'assign',body});
    });
}
module.exports={initialize,editOfficer,syncExisting,commit,locked,change,directory,retry,createTestInterview,nativeRecords};
