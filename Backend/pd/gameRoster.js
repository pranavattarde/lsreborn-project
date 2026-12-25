'use strict';

const db=require('../db');
const book=require('./book');
const {createHash}=require('node:crypto');
const {snowflake,requireThat,roster}=require('./personnel');
const slots=require('./structure.json');
const {recordAudit}=require('../audit');

const issues=['mapping_missing','invalid_roster','source_unavailable'];
const suffix=db.isPostgres?'':' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
async function initialize(){
    await db.query(`CREATE TABLE IF NOT EXISTS pd_game_roster (
        id INT PRIMARY KEY, checked_ms BIGINT NOT NULL, issue VARCHAR(40), digest CHAR(64)
    )${suffix}`);
    await db.query(`INSERT INTO pd_game_roster(id,checked_ms) VALUES(1,0)
        ${db.isPostgres?'ON CONFLICT DO NOTHING':'ON DUPLICATE KEY UPDATE id=id'}`);
    await db.query(`CREATE TABLE IF NOT EXISTS pd_game_roster_copies(
        digest CHAR(64) PRIMARY KEY,captured_ms BIGINT NOT NULL,payload ${db.isPostgres?'TEXT':'MEDIUMTEXT'} NOT NULL
    )${suffix}`);
}
async function health(conn=db){
    const [[r]]=await conn.query('SELECT * FROM pd_game_roster WHERE id=1');
    const checked=Number(r?.checked_ms||0);
    return {online:Boolean(r?.digest&&!r.issue&&checked>Date.now()-150000),
        last:checked?new Date(checked).toISOString():null,issue:r?.issue||null};
}
function normalize(list){
    requireThat(Array.isArray(list)&&list.length<=slots.length,'Invalid number of positions.',400);
    const ids=new Set(),signs=new Set(),badges=new Set(),members=new Set();
    return list.map(row=>{
        const slot=slots.find(s=>s.callsign===row?.callsign&&s.department===row.department&&s.rank===row.rank);
        requireThat(slot&&typeof row.icName==='string'&&row.icName.trim()&&row.icName.length<=100&&
            typeof row.citizenId==='string'&&/^[a-z0-9_-]{1,50}$/i.test(row.citizenId)&&
            (row.discordId==null||snowflake(row.discordId))&&
            (row.badge===null||(Number.isSafeInteger(row.badge)&&row.badge>0&&row.badge<=99999999))&&
            (row.strikes==null||(Number.isInteger(row.strikes)&&row.strikes>=0&&row.strikes<=3)),
            'Check the server department, grade, badge and callsign mappings.',400);
        const key=row.citizenId.toUpperCase();
        requireThat(!ids.has(key)&&!signs.has(slot.callsign)&&(!row.badge||!badges.has(row.badge))&&
            (!row.discordId||!members.has(row.discordId)),'Duplicate game roster entry.');
        ids.add(key);signs.add(slot.callsign);badges.add(row.badge);members.add(row.discordId);
        return {...slot,icName:row.icName.trim(),citizenId:row.citizenId,badge:row.badge,
            discordId:row.discordId||null,strikes:row.strikes??null,sex:['M','F'].includes(row.sex)?row.sex:''};
    }).sort((a,b)=>a.callsign.localeCompare(b.callsign));
}
async function reject(issue){
    await db.query('UPDATE pd_game_roster SET checked_ms=?,issue=? WHERE id=1',[Date.now(),issue]);
    return {ok:false,issue};
}
async function receive(body){
    if(issues.includes(body?.issue))return reject(body.issue);
    try{
        const players=normalize(body?.officers);
        const payload=JSON.stringify(players);
        const digest=createHash('sha256').update(payload).digest('hex');
        return await require('./storage').locked(async ctx=>{
            const {conn,b,rows,officers,pending}=ctx;
            requireThat(b.imported,'Import the source roster before pairing.');
            await conn.query(`INSERT INTO pd_game_roster_copies(digest,captured_ms,payload) VALUES(?,?,?)
                ${db.isPostgres?'ON CONFLICT DO NOTHING':'ON DUPLICATE KEY UPDATE digest=digest'}`,
                [digest,Date.now(),payload]);
            const held=new Set(pending.flatMap(e=>[e.callsign,e.previous?.callsign]));
            let changed=0;
            for(const p of players){
                if(held.has(p.callsign)||pending.some(e=>e.citizenId===p.citizenId))continue;
                const current=officers.find(o=>o.citizenId===p.citizenId);
                const dst=rows.find(r=>r.callsign===p.callsign);
                const uid=p.discordId||current?.discordId;
                requireThat(!officers.some(o=>o!==current&&(o.callsign===p.callsign||
                    (p.badge&&o.badge===p.badge)||o.discordId===uid)), 'A website assignment conflicts with the game.');
                requireThat(!current||(current.callsign&&current.discordId===uid&&current.badge===p.badge),
                    'Reconcile the officer identity or badge before synchronizing.');
                requireThat(!dst.badge||(dst.badge===p.badge&&(!snowflake(dst.discordId)||dst.discordId===uid)),
                    'A legacy position conflicts with this game officer.');
                requireThat(!rows.some(r=>r!==dst&&r.callsign!==current?.callsign&&
                    ((p.badge&&r.badge===p.badge)||(uid&&r.discordId===uid))),'A badge is reserved in another position.');
                const sex=p.sex||current?.sex||dst.sex||'';
                const strikes=p.strikes??current?.strikes??0;
                // Offline characters cannot issue themselves a Discord identity. Reserve
                // their live slot until a verified identifier is available.
                if(!uid||!p.badge){
                    if(dst.icName!==p.icName||dst.badge!==p.badge){
                        book.updateAssignment(b.tabs,{...p,action:'link',discordId:uid||'',badge:p.badge||'',sex});
                        changed++;
                    }
                    continue;
                }
                const position=[p.callsign,p.department,p.rank,p.icName,sex,strikes];
                if(!current){
                    await conn.query('INSERT INTO pd_officers(callsign,department,rank_name,ic_name,sex,strikes,discord_id,citizen_id,badge) VALUES(?,?,?,?,?,?,?,?,?)',
                        [...position,uid,p.citizenId,p.badge]);
                    book.updateAssignment(b.tabs,{...p,action:'link',discordId:uid,sex});
                }else{
                    const moved=p.callsign!==current.callsign;
                    if(!moved&&current.icName===p.icName&&current.sex===sex&&current.strikes===strikes)continue;
                    const previous={...current,row:rows.find(r=>r.callsign===current.callsign).row};
                    await conn.query('UPDATE pd_officers SET callsign=?,department=?,rank_name=?,ic_name=?,sex=?,strikes=? WHERE discord_id=?',
                        [...position,uid]);
                    book.updateAssignment(b.tabs,{...p,action:moved?'transfer':'correct',previous,discordId:uid,sex});
                }
                changed++;
            }
            if(changed){
                roster(book.layout(b.tabs),[],[]);
                await book.save(conn,b);
                await recordAudit(conn,'system','FiveM roster synchronized · '+changed+' changes');
            }
            await conn.query('UPDATE pd_game_roster SET checked_ms=?,issue=NULL,digest=? WHERE id=1',[Date.now(),digest]);
            return {ok:true,changed};
        });
    }catch(error){
        await reject(error.status===400?'mapping_missing':'invalid_roster');
        throw error;
    }
}
module.exports={initialize,health,normalize,receive};
