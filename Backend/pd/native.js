'use strict';
const { sign } = require('./channel');
const { requireThat } = require('./personnel');
const { native } = require('./workspace');
const { createHash } = require('node:crypto');
const acl=require('./access');

// Keep immutable snapshots of distinct versions on the website database.
// A backup failure after a committed game transaction must not prompt a duplicate write.
async function backup(section, data) {
    const db=require('../db');
    const duplicate = db.isPostgres ? ' ON CONFLICT DO NOTHING' : ' ON DUPLICATE KEY UPDATE digest=digest';
    const payload=JSON.stringify(data);
    const digest=createHash('sha256').update(section+'\n'+payload).digest('hex');
    if (section==='roster') {
        await db.query('INSERT INTO pd_game_roster_copies(digest,captured_ms,payload) VALUES(?,?,?)'+duplicate,
            [digest, Date.now(), payload]);
    } else {
        await db.query('INSERT INTO pd_mdt_copies(digest,section,record_id,captured_ms,payload) VALUES(?,?,?,?,?)'+duplicate,
            [digest, section, String(data.id), Date.now(), payload]);
    }
}

async function invoke(op,payload={}) {
    const key = require('./delivery').siteKey();
    requireThat(native && key,'The game connection is unavailable.',503);
    const {body,signature} = sign(key,op,payload);
    let res, data;
    try {
        res=await fetch('https://lsreborn.in/api/pd-feed/internal', {
            method:'POST', redirect:'error', body, signal:AbortSignal.timeout(op==='checkJob'?8000:20000),
            headers:{'Content-Type':'application/json','X-LSR-Signature':signature}
        });
        data=await res.json();
    } catch { requireThat(false,'No confirmation from FiveM. Refresh before retrying.',503); }
    if (!res.ok) {
        const status = [400,403,404,409].includes(res.status) ? res.status : 503;
        const message = status!==503 && typeof data?.message==='string' ? data.message : 'FiveM could not complete this request.';
        throw Object.assign(new Error(message),{publicMessage:message,status,code:data?.code});
    }
    requireThat(data && typeof data==='object','Invalid game response.',503);
    if (op==='mdt' || op==='detail') {
        await backup(payload.key,data).catch(()=>console.warn('[PD] MDT backup deferred'));
    }
    return data;
}
async function snapshot() {
    const data = await invoke('roster');
    requireThat(data.writable && Array.isArray(data.positions) && data.positions.length &&
        Array.isArray(data.reservedBadges), 'The game roster is not ready.',503);
    await backup('roster', data.positions);
    return data;
}
const match = (a,b) => a.department===b.department && a.callsign===b.callsign && a.rank===b.rank;
const empty = r => r && !r.icName && !r.badge && !/^reserved$/i.test(r.status);
function constrain(state, data) {
    if(data.jobSync){
        state.sync.jobSync=true;
        state.sync.reviewCount=data.characters.filter(c=>c.syncStatus==='review').length;
    }
    for (const s of state.slots) {
        const pos=data.positions.find(p=>match(p,s));
        if (s.state==='available' && (!empty(pos)||pos?.gradeAvailable===false)) s.state='reserved';
        if(data.jobSync && s.officer && pos?.citizenId && s.officer.icName===pos.icName &&
            s.officer.badge===Number(pos.badge)) s.officer.citizenId=pos.citizenId;
    }
    const badges=used(data);
    while (state.nextBadge && badges.includes(state.nextBadge)) state.nextBadge++;
}
const used = data => [...new Set([...data.reservedBadges,...data.positions.map(p=>Number(p.badge))])].filter(n=>Number.isSafeInteger(n)&&n>0);

function check(e, data) {
    if (!['appoint','link','assign','correct','fire','transfer'].includes(e.action)) return;
    const dst=data.positions.find(p=>match(p,e));
    const same=(p,item)=>p && p.icName===item.icName && Number(p.badge)===item.badge;
    const conflict='The FiveM roster changed. Check the position, badge and officer before continuing.';
    requireThat(e.icName.length<=72 && /\p{L}/u.test(e.icName) && !/[^\p{L}\p{M}\p{N} .’'-]/u.test(e.icName),
        'Check the character name. FiveM allows up to 72 characters.',400);
    requireThat(dst, 'This position has no matching FiveM slot.');
    if(data.jobSync){
        requireThat(e.citizenId && dst.gradeAvailable,'A verified citizen ID and supported job grade are required.');
        requireThat(!dst.citizenId || dst.citizenId===e.citizenId,'This callsign belongs to another character.');
        if(['transfer','correct','fire'].includes(e.action)) requireThat(
            data.positions.find(p=>match(p,e.previous))?.citizenId===e.citizenId,conflict);
    }
    if(['transfer','correct','fire'].includes(e.action)){
        const src=data.positions.find(p=>match(p,e.previous));
        requireThat(same(src,e.previous),conflict);
    }
    if (['appoint','assign','transfer','link'].includes(e.action))
        requireThat(empty(dst) || (e.action==='link' && same(dst,e)), conflict);
    if (e.action!=='fire') requireThat(!data.positions.some(p => !match(p,e) &&
        !(e.previous && match(p,e.previous)) && (Number(p.badge)===e.badge ||
        p.icName.trim().toLowerCase()===e.icName.trim().toLowerCase())),conflict);
}
function jobEvent(event){
    const {id,action,actorId,icName,department,rank,callsign,badge,rehire,previous}=event;
    const before = previous && {icName:previous.icName,department:previous.department,
        rank:previous.rank,callsign:previous.callsign,badge:previous.badge};
    return {id,action,actorId,icName,department,rank,callsign,badge,rehire,previous:before,
        citizenId:event.citizenId||undefined,authority:event.authority};
}
async function send(event){
    const result=await invoke('event',jobEvent(event));
    requireThat(result.confirmed===event.id,'No FiveM confirmation.',503);
}
async function accessFor(user,{allowMissingRank=false}={}){
    const authority=acl.rosterActor(user,await require('./storage').nativeRecords());
    let verified={grade:null};
    if(authority.slot){
        try { verified=await module.exports.invoke('rank',authority); }
        catch(error) {
            // A game outage cannot grant personnel privileges. Keep the
            // website queue visible and require a new check before saving.
            if(!allowMissingRank || error.status!==503)throw error;
            verified={grade:null,unavailable:true};
        }
    }
    const access=acl.flags(authority.tier,verified.grade);
    if(verified.unavailable)access.rankUnavailable=true;
    if(access.grade!==null)access.rank=authority.slot.rank;
    return {authority,access};
}
async function getRoster(access) {
    const {reservedBadges, ...data}=await module.exports.snapshot();
    const {officers,pending,rows}=await require('./storage').nativeRecords();
    for (const p of data.positions) p.managed=Boolean(p.citizenId)||officers.some(o=>o.callsign===p.callsign) ||
        pending.some(e=>[e.callsign,e.previous?.callsign].includes(p.callsign));
    for (const p of data.positions) if(data.jobSync&&!p.icName&&rows.some(s=>
        s.callsign===p.callsign&&(s.icName||s.reserved||s.badge)))p.gradeAvailable=false;
    for (const c of data.characters || []) {
        if(c.syncStatus!=='review')continue;
        const slot=rows.find(r=>r.callsign===c.callsign);
        if(slot?.icName && slot.icName.trim().toLowerCase()!==c.icName.trim().toLowerCase()){
            c.issue='The existing department roster has a different officer at '+slot.callsign+'. Review both records.';
        }
    }
    if(access){
        data.writable=Boolean(data.writable && data.jobSync && access.canEditRoster);
        for(const p of data.positions)p.canEdit=acl.lower(access,p) && p.gradeAvailable!==false;
        if(!access.canManage){
            delete data.departures;
            for(const p of data.positions)delete p.citizenId;
            for(const p of data.characters||[])delete p.citizenId;
        }
    }
    return data;
}
async function editSlot(slotId,body,actorId,{authority,access}) {
    const data=await snapshot();
    requireThat(data.jobSync===true,'FiveM job sync must be online before editing positions.',503);
    const p=data.positions.find(r=>r.id===slotId);
    requireThat(p,'Unknown FiveM position.',404);
    acl.requirePersonnel(access,{action:'assign',...p});
    if(p.icName && access.tier!=='management')requireThat(body.icName===p.icName &&
        String(body.badge)===String(p.badge),'Only Management can remove or replace an officer.',403);
    requireThat(body.revision===p.revision,'The roster changed. Refresh before editing.');
    const storage=require('./storage');
    const {officers,pending,rows}=await storage.nativeRecords();
    const row=rows.find(s=>s.callsign===p.callsign);
    if(data.jobSync && !p.icName)requireThat(p.gradeAvailable && row && !row.icName && !row.reserved && !row.badge,
        'This position is held by the existing roster or has no verified grade.');
    const owner=officers.find(o=>o.callsign===p.callsign);
    requireThat(!owner || owner.discordId!==actorId,'Another manager must edit your own record.',403);
    requireThat(!pending.some(e=>[e.callsign,e.previous?.callsign].includes(p.callsign)), 'This position has a pending update.');
    const reservedBadges = [...new Set([...rows.map(r=>r.badge),...(rows.historyBadges||[]),
        ...officers.map(o=>o.badge), ...data.reservedBadges])].filter(n=>Number.isSafeInteger(n)&&n>0);
    return invoke('slot',{slotId,actorId,body,managed:Boolean(owner),reservedBadges,authority});
}
let active;
async function refreshJobs(){
    if(active)return active;
    active=(async()=>{
        const {rows,pending}=await require('./storage').nativeRecords();
        const held=rows.filter(s=>s.icName||s.reserved||s.badge||s.discordId);
        const result=await invoke('syncJobs',{
            signs:held.map(s=>s.callsign),badges:[...held.map(s=>s.badge),...(rows.historyBadges||[])].filter(Boolean),
            pending:pending.flatMap(e=>[e.callsign,e.previous?.callsign]).filter(Boolean)
        });
        const data=await snapshot();
        const reconciled=await require('./inbound').reconcile(data);
        return {gameChanges:result.changed,...reconciled,matchedCharacters:data.characters.filter(p=>p.syncStatus==='matched').length,
            review:data.characters.filter(p=>p.syncStatus==='review').length};
    })().finally(()=>{active=null;});
    return active;
}
module.exports={invoke,snapshot,constrain,used,check,send,getRoster,editSlot,jobEvent,refreshJobs,accessFor};
