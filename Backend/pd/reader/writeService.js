'use strict';
const { randomBytes, createHash } = require('node:crypto');
const store = require('../mdt/store');
const { verifier } = require('../channel');
const { writeMdt } = require('./mdtWriter');
const { applyEvent, editSlot } = require('./rosterWriter');
const jobs=require('./jobSync');

async function transaction(pool, work) {
    const conn = await pool.getConnection();
    let reuse = false;
    try {
        await conn.beginTransaction();
        try {
            const result = await work(conn);
            await conn.commit();
            reuse = true;
            return result;
        } catch (error) {
            await conn.rollback();
            reuse = true;
            throw error;
        }
    } finally {
        if (reuse) conn.release();
        else conn.destroy();
    }
}
const history = async conn => (await store.query(conn,
    'SELECT DISTINCT badge FROM lsr_pd_web_changes WHERE badge IS NOT NULL')).map(row=>Number(row.badge));

async function write(conn, op, input) {
    if (typeof input?.actorId!=='string' || !/^\d{17,20}$/.test(input.actorId)) throw store.restricted();
    if (op==='mdt') return writeMdt(conn,input);
    if (!['slot','event'].includes(op)) throw store.missing();
    const event = op==='event';
    if (event && !/^[a-f0-9]{24}$/.test(input.id)) throw store.invalid('Invalid event.');
    const id=event?input.id:randomBytes(12).toString('hex');
    const signature=createHash('sha256').update(JSON.stringify(input)).digest('hex');
    // Serialize manual and interview-driven changes and remember successful
    // operations in the same transaction as the actual FiveM row updates.
    const before = await store.query(conn,'SELECT id,callsign,badge,officer_name AS icName FROM lsr_pd_roster_officers ORDER BY id FOR UPDATE');
    if (event) {
        const [existing]=await store.query(conn,'SELECT signature FROM lsr_pd_web_changes WHERE operation_id=? FOR UPDATE',[id]);
        if (existing) {
            if (existing.signature!==signature) throw store.conflict();
            return {confirmed:id};
        }
    }
    const past=await history(conn);
    const slot=event ? before.find(r=>r.callsign===input.callsign) : before.find(r=>Number(r.id)===input.slotId);
    if (!slot) throw store.missing();
    if (event && input.action==='appoint' && !input.rehire && past.includes(input.badge)) throw store.conflict();
    if(jobs.enabled()){
        const writer=require('./jobWriter');
        if(event)await writer.apply(conn,input);
        else{
            const {citizenId,...body}=input.body;
            input={...input,body};
            const [linked]=await store.query(conn,'SELECT citizenid FROM lsr_pd_job_links WHERE callsign=?',[slot.callsign]);
            if(linked)input.managed=true;
            if(!slot.icName && !slot.badge && (body.icName||body.badge)){
                const target=require('../structure.json').find(s=>s.callsign===slot.callsign);
                await writer.apply(conn,{...target,action:'assign',citizenId,icName:body.icName,badge:Number(body.badge)});
            }
        }
    }
    const result=event ? await applyEvent(conn,input) :
        await editSlot(conn,{...input,reservedBadges:[...input.reservedBadges,...past]});
    const badge=Number(event ? input.badge : input.body.badge || slot.badge);
    await store.query(conn,'INSERT INTO lsr_pd_web_changes(operation_id,signature,actor,operation_kind,position_id,badge,reason) VALUES (?,?,?,?,?,?,?)',
        [id,signature,input.actorId,event?input.action:'edit',slot.id,Number.isSafeInteger(badge)&&badge>0?badge:null,
            event?'':input.body.reason.trim()]);
    return event?{confirmed:id}:result;
}

function handler({ pool, key, read, roster, mdt }) {
    const verify=verifier(key);
    return async(req,res)=>{
        const request=verify(req.body,req.get('x-lsr-signature'));
        if(!request) return res.status(401).json({message:'Invalid request.'});
        const {op,payload}=request;
        if(op==='detail') return res.json(await read(pool,conn=>mdt(conn,payload.key,payload.id,{})));
        if(op==='checkJob' && jobs.enabled())return res.json(await read(pool,async conn=>{
            await require('./jobWriter').plan(conn,payload);
            return {ok:true};
        }));
        if(op==='syncJobs' && jobs.enabled()){
            if(!Array.isArray(payload.signs)||!Array.isArray(payload.badges)||!Array.isArray(payload.pending))throw store.invalid('Missing roster exclusions.');
            return res.json(await transaction(pool,conn=>jobs.importVerified(conn,roster,payload)));
        }
        if(op==='roster') return res.json(await read(pool,async conn=>{
            const data={...await roster(conn,true),reservedBadges:await history(conn)};
            return jobs.enabled()?jobs.decorate(conn,data):data;
        }));
        const result=await transaction(pool,conn=>write(conn,op,payload));
        res.json(result);
    };
}
module.exports={handler,write,transaction,history};
