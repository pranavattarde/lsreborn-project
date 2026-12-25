'use strict';

// The game host initiates all connections. Only catalog operations cross this boundary.
// A claimed job is never reassigned, even when a game write has an uncertain result.
const { randomBytes, createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const express = require('express');
const db = require('../../db');
const { transaction } = require('../../operations');
const { catalog, modules } = require('./catalog');
const { requireThat, snowflake } = require('../personnel');
const { gameConfigured } = require('../delivery');
const waitMs = 25000;
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const duration = 60000;
const suffix = db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const text = db.isPostgres ? 'TEXT' : 'MEDIUMTEXT';

async function initialize(){
    await db.query(`CREATE TABLE IF NOT EXISTS pd_mdt_bridge (
        id CHAR(32) PRIMARY KEY, expires_ms BIGINT NOT NULL, state VARCHAR(12) NOT NULL,
        job ${text} NOT NULL, reply ${text}
    )${suffix}`);
    await db.query(`CREATE TABLE IF NOT EXISTS pd_mdt_copies (
        digest CHAR(64) PRIMARY KEY, section VARCHAR(20) NOT NULL, record_id VARCHAR(128) NOT NULL,
        captured_ms BIGINT NOT NULL, payload ${text} NOT NULL
    )${suffix}`);
}
function toJob(req){
    const {key=null,id=null}=req.params;
    const read=req.method==='GET';
    requireThat(snowflake(req.user.id),'A verified officer is required.',403);
    requireThat((!key||Object.hasOwn(modules,key))&&(!id||id.length<=128&&!/[\\/\x00-\x1f\x7f]/.test(id)&&!['.','..'].includes(id)),
        'Unknown record.',404);
    const {q,page}=req.query;
    requireThat((q===undefined||typeof q==='string'&&q.length<=120)&&
        (page===undefined||typeof page==='string'&&/^[1-9]\d{0,3}$/.test(page)),'Check your search.',400);
    if(!read)requireThat(object(req.body)&&object(req.body.values)&&(!id||typeof req.body.version==='string')&&
        Object.keys(req.body).every(k=>k==='values'||(id&&k==='version')),'Unexpected fields.',400);
    return {id:randomBytes(16).toString('hex'),actorId:req.user.id,method:req.method,module:key,recordId:id,
        query:{q,page},body:read?null:req.body,expiresAt:Date.now()+waitMs};
}

async function pull(){
    return transaction(async conn=>{
        const [[job]]=await conn.query("SELECT id,job FROM pd_mdt_bridge WHERE state='new' AND expires_ms>? ORDER BY expires_ms,id LIMIT 1 FOR UPDATE",[Date.now()+1000]);
        if(!job)return null;
        await conn.query("UPDATE pd_mdt_bridge SET state='claimed' WHERE id=?",[job.id]);
        return JSON.parse(job.job);
    });
}
async function result({id,status,data}){
    requireThat(typeof id==='string' && /^[a-f0-9]{32}$/.test(id) && Number.isInteger(status) &&
        ([200,201].includes(status)||(status>=400&&status<=599))&&object(data),'Invalid game response.',400);
    return transaction(async conn=>{
        const [[row]]=await conn.query("SELECT job FROM pd_mdt_bridge WHERE id=? AND state='claimed' AND expires_ms>? FOR UPDATE",[id,Date.now()]);
        requireThat(row,'This request has expired or was already answered.',410);
        const item=JSON.parse(row.job);
        const detail=item.module && (item.recordId||item.method!=='GET');
        if(status<300 && detail){
            requireThat(typeof data.id==='string'&&data.id.length>0&&data.id.length<=128&&
                (!item.recordId||data.id===item.recordId)&&Array.isArray(data.details)&&typeof data.version==='string',
                'Invalid MDT record returned.',400);
            // Immutable copies of game records read or written through the website.
            const payload=JSON.stringify(data);
            const digest=createHash('sha256').update(item.module+'\n'+payload).digest('hex');
            await conn.query(`INSERT INTO pd_mdt_copies (digest,section,record_id,captured_ms,payload) VALUES(?,?,?,?,?)
                ${db.isPostgres?'ON CONFLICT DO NOTHING':'ON DUPLICATE KEY UPDATE digest=digest'}`,
                [digest,item.module,data.id,Date.now(),payload]);
        }
        await conn.query("UPDATE pd_mdt_bridge SET state='done',job='{}',reply=? WHERE id=?",[JSON.stringify({status,data}),id]);
    });
}
function createRelay(){
    const router=express.Router();
    const cleanup=()=>db.query('DELETE FROM pd_mdt_bridge WHERE expires_ms<?',[Date.now()]).catch(()=>{});
    let timer;
    let lastPoll=0;
    router.initialize=async()=>{
        await initialize();
        if(!timer)timer=setInterval(cleanup,duration).unref();
    };
    router.stop=()=>{clearInterval(timer);timer=null;};
    function mount(bridge){
        bridge.post('/mdt/pull',async(req,res)=>{
            lastPoll=Date.now();
            res.json({item:await pull()});
        });
        bridge.post('/mdt/result',async(req,res)=>{await result(req.body);res.json({ok:true});});
    }
    async function handle(req,res){
        if(!gameConfigured()||Date.now()-lastPoll>30000){
            if(!req.params.key)return res.json({configured:false,writable:false,modules:catalog()});
            return res.status(503).json({message:'The FiveM connector is offline.'});
        }
        const job=toJob(req);
        await db.query("INSERT INTO pd_mdt_bridge(id,expires_ms,state,job) VALUES(?,?,'new',?)",
            [job.id,job.expiresAt,JSON.stringify(job)]);
        try{
            while(Date.now()<job.expiresAt && !res.destroyed){
                await sleep(380);
                const [[r]]=await db.query('SELECT reply FROM pd_mdt_bridge WHERE id=?',[job.id]);
                if(!r)break;
                if(r.reply){
                    const {status,data}=JSON.parse(r.reply);
                    return res.status(status).json(data);
                }
            }
            if(!res.destroyed)res.status(504).json({message:req.method==='GET'?
                'No response from FiveM. Check the game connector.' :
                'No save confirmation. Refresh the game record before trying again.'});
        }finally{
            await db.query('DELETE FROM pd_mdt_bridge WHERE id=?',[job.id]).catch(()=>{});
        }
    }
    router.get('/',handle);
    router.get('/:key',handle);
    router.get('/:key/:id',handle);
    router.post('/:key',handle);
    router.patch('/:key/:id',handle);
    return {router,mount};
}
module.exports={createRelay,toJob};
