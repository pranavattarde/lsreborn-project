'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const express=require('express');
const {once}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');

test('outbound game host pairs, backs up returned records, syncs roster and rejects stale, duplicate and cross-workspace jobs',
    {skip:!process.env.LSR_PD_TEST_PORT&&'Requires disposable loopback lsr_pd_test'},async t=>{
    const env=process.env;
    assert.ok(['postgres','mysql'].includes(env.LSR_PD_TEST_ENGINE));
    assert.ok(/^\d+$/.test(env.LSR_PD_TEST_PORT)&&env.LSR_PD_TEST_PASSWORD&&env.LSR_PD_TEST_USER);
    const token=randomBytes(32).toString('hex');
    Object.assign(env,{NODE_ENV:'test',DB_ENGINE:env.LSR_PD_TEST_ENGINE,DB_HOST:'127.0.0.1',DB_PORT:env.LSR_PD_TEST_PORT,
        DB_USER:env.LSR_PD_TEST_USER,DB_PASSWORD:env.LSR_PD_TEST_PASSWORD,DB_NAME:'lsr_pd_test',
        DB_LOCAL_PLAINTEXT:'true',DB_SOCKET_PATH:'',PD_WORKSPACE:'live',PD_MDT_TRANSPORT:'bridge',
        PD_BRIDGE_SECRET:token,LSR_GOV_ENABLED:'false',PD_BACKUP_ENABLED:'false'});
    const db=require('../db'),{sessions}=require('../auth/sessions'),book=require('../pd/book');
    const pd=require('../routes/pd'), manager='100000000000000001',auth='a'.repeat(43);
    t.mock.method(sessions,'userFor',async k=>k===auth?{id:manager,inGuild:true,isPDManagement:true}:null);
    const server=express().use(express.json()).use('/api/pd',pd).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(async()=>{server.close();await pd.stop();await db.end();});
    await require('../schema').initializeForms();
    await require('../audit').initializeAudit(db);
    await pd.initialize();
    await book.importOnce((await book.read()).tabs);
    const api=async(path,body,key=auth)=>{
        const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/pd'+path,{
            method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
            body:body?JSON.stringify(body):undefined});
        return {code:r.status,data:await r.json().catch(()=>null)};
    };
    const post=(path,body={})=>api('/bridge/'+path,body,token);
    const officer={citizenId:'OFF1',discordId:'300000000000000009',department:'LSPD',rank:'Officer',
        callsign:'270',badge:1015,sex:'F',strikes:0,icName:'Fixture Officer'};
    assert.equal((await api('/bridge/roster',{officers:[]})).code,401);
    assert.equal((await api('/state')).data.sync.game,false);
    assert.equal((await api('/mdt')).data.configured,false);
    assert.equal((await post('roster',{officers:[officer]})).data.changed,1);
    assert.equal((await post('roster',{officers:[officer]})).data.changed,0);
    const state=(await api('/state')).data;
    assert.equal(state.sync.game,true);
    assert.equal(state.slots.find(s=>s.callsign==='270').officer.citizenId,'OFF1');
    assert.equal(state.nextBadge,1016);
    assert.equal((await post('roster',{officers:[officer,officer]})).code,409);
    assert.equal((await api('/state')).data.sync.game,false);
    assert.equal((await api('/officers/'+officer.discordId+'/strike',{workspace:'live',expectedCallsign:'270',expectedStrikes:0,amount:1,reason:'Fixture'})).code,503);
    assert.equal((await post('roster',{officers:[officer]})).code,200);
    assert.equal((await api('/officers/'+officer.discordId+'/strike',{workspace:'live',expectedCallsign:'270',expectedStrikes:0,amount:1,reason:'Fixture'})).code,202);
    const change=(await post('pull')).data.items[0];
    assert.equal(change.strikes,1);
    assert.equal((await post('ack',{id:change.id,ok:true,code:'applied'})).code,200);
    assert.equal((await post('roster',{officers:[{...officer,strikes:1}]})).data.changed,0);
    assert.equal((await post('mdt/pull')).data.item,null);
    assert.equal((await api('/mdt/reports',{workspace:'website',values:{}})).code,409);
    const create=api('/mdt/reports',{workspace:'live',values:{title:'Test report'}});
    let item;
    for(let i=0;i<15&&!item;i++){await sleep(35);item=(await post('mdt/pull')).data.item;}
    assert.equal(item.method,'POST');
    assert.equal(item.actorId,manager);
    assert.equal(item.body.values.title,'Test report');
    assert.equal((await post('mdt/pull')).data.item,null);
    const result={id:item.id,status:201,data:{id:'14',title:'Test report',version:'1',details:[]}};
    assert.equal((await post('mdt/result',result)).code,200);
    assert.equal((await post('mdt/result',result)).code,410);
    assert.deepEqual(await create,{code:201,data:result.data});
    assert.equal((await db.query('SELECT digest FROM pd_mdt_copies'))[0].length,1);
    assert.equal((await db.query('SELECT digest FROM pd_game_roster_copies'))[0].length,2);
    assert.equal((await db.query('SELECT * FROM pd_mdt_bridge'))[0].length,0);

    // An actual MySQL round trip through the same connector that runs on FiveM.
    if(env.LSR_PD_TEST_ENGINE==='mysql'){
        const {createConnector}=require('../../integrations/lsr-pd/mdt-connector.cjs');
        const schema=env.LSR_PD_TEST_GAME_SCHEMA||'lsr_pd_test';
        assert.ok(['lsr_pd_test','lsr_mdt_scratch'].includes(schema));
        const game=await require('mysql2/promise').createConnection({host:'127.0.0.1',port:Number(env.LSR_PD_TEST_PORT),
            user:env.LSR_PD_TEST_USER,password:env.LSR_PD_TEST_PASSWORD,database:schema,serverPublicKey:env.LSR_PD_TEST_PUBLIC_KEY});
        t.after(()=>game.end());
        await game.query('CREATE TABLE players(citizenid VARCHAR(32) PRIMARY KEY,charinfo JSON,job JSON,metadata JSON)');
        await game.query('CREATE TABLE mdt_bulletins(id INT AUTO_INCREMENT PRIMARY KEY,content TEXT)');
        await game.query('CREATE TABLE mdt_audit_logs(id INT AUTO_INCREMENT PRIMARY KEY,actor_citizenid TEXT,actor_name TEXT,action TEXT,entity_type TEXT,entity_id TEXT,details TEXT)');
        await game.query('INSERT INTO players VALUES(?,?,?,?)',['CMD1','{"firstname":"Local","lastname":"Manager"}','{"name":"police"}','{"callsign":"230"}']);
        const connector=await createConnector({PD_BRIDGE_SECRET:token,PD_MDT_DB_HOST:'127.0.0.1',
            PD_MDT_DB_USER:env.LSR_PD_TEST_USER,PD_MDT_DB_PORT:env.LSR_PD_TEST_PORT,PD_MDT_DB_NAME:schema,
            PD_MDT_DB_PASSWORD:env.LSR_PD_TEST_PASSWORD,PD_MDT_DB_SERVER_PUBLIC_KEY:env.LSR_PD_TEST_PUBLIC_KEY,
            PD_MDT_ACTORS_JSON:JSON.stringify({[manager]:'CMD1'}),PD_MDT_JOBS_JSON:'["police"]',PD_MDT_WRITES:'true'},
            {fetchBridge:(url,init)=>fetch('http://127.0.0.1:'+server.address().port+new URL(url).pathname,init)});
        t.after(()=>connector.close());
        async function cycle(path,body){
            const promise=api('/mdt/bulletins'+path,body);
            for(let i=0;i<20;i++){
                await sleep(30);
                const [jobs]=await db.query("SELECT id FROM pd_mdt_bridge WHERE state='new'");
                if(jobs.length){await connector.poll();break;}
            }
            return promise;
        }
        const save=await cycle('',{workspace:'live',values:{content:'Actual local round trip'}});
        assert.equal(save.code,201,JSON.stringify(save.data));
        assert.equal((await game.query('SELECT content FROM mdt_bulletins WHERE id=1'))[0][0].content,'Actual local round trip');
        await game.query("UPDATE mdt_bulletins SET content='Updated inside game' WHERE id=1");
        const current=await cycle('/1');
        assert.equal(current.data.values.content,'Updated inside game');
        assert.equal((await game.query('SELECT actor_citizenid FROM mdt_audit_logs'))[0][0].actor_citizenid,'CMD1');
        assert.equal((await db.query('SELECT digest FROM pd_mdt_copies'))[0].length,3);
    }
});
