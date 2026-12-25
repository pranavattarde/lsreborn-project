'use strict';
const { sign } = require('./channel');
const { requireThat } = require('./personnel');
const { native } = require('./workspace');
const { createHash } = require('node:crypto');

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
            method:'POST', redirect:'error', body, signal:AbortSignal.timeout(16000),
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
    for (const s of state.slots) {
        if (s.state==='available' && !empty(data.positions.find(p=>match(p,s)))) s.state='reserved';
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
async function send(event){
    const {id,action,actorId,icName,department,rank,callsign,badge,rehire,previous}=event;
    const before = previous && {icName:previous.icName,department:previous.department,
        rank:previous.rank,callsign:previous.callsign,badge:previous.badge};
    const result=await invoke('event',{id,action,actorId,icName,department,rank,callsign,badge,rehire,previous:before});
    requireThat(result.confirmed===id,'No FiveM confirmation.',503);
}
async function getRoster() {
    const {reservedBadges, ...data}=await snapshot();
    const {officers,pending}=await require('./storage').nativeRecords();
    for (const p of data.positions) p.managed=officers.some(o=>o.callsign===p.callsign) ||
        pending.some(e=>[e.callsign,e.previous?.callsign].includes(p.callsign));
    return data;
}
async function editSlot(slotId,body,actorId) {
    const data=await snapshot();
    const p=data.positions.find(r=>r.id===slotId);
    requireThat(p,'Unknown FiveM position.',404);
    requireThat(body.revision===p.revision,'The roster changed. Refresh before editing.');
    const storage=require('./storage');
    const {officers,pending,rows}=await storage.nativeRecords();
    const owner=officers.find(o=>o.callsign===p.callsign);
    requireThat(!owner || owner.discordId!==actorId,'Another manager must edit your own record.',403);
    requireThat(!pending.some(e=>[e.callsign,e.previous?.callsign].includes(p.callsign)), 'This position has a pending update.');
    const reservedBadges = [...new Set([...rows.map(r=>r.badge),...(rows.historyBadges||[]),
        ...officers.map(o=>o.badge), ...data.reservedBadges])].filter(n=>Number.isSafeInteger(n)&&n>0);
    return invoke('slot',{slotId,actorId,body,managed:Boolean(owner),reservedBadges});
}
module.exports={invoke,snapshot,constrain,used,check,send,getRoster,editSlot};
