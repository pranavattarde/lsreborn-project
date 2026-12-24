'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');

// Run only in a newly created disposable loopback database named lsr_pd_test.
// No Google, Discord or FiveM requests are made.
test('website PD management owns the roster, interviews and duty without external writes', {
    skip: !process.env.LSR_PD_TEST_PORT && 'Requires dedicated local lsr_pd_test',
}, async t => {
    const env = process.env;
    assert.ok(['mysql','postgres'].includes(env.LSR_PD_TEST_ENGINE));
    assert.ok(env.LSR_PD_TEST_USER && env.LSR_PD_TEST_PASSWORD && /^\d+$/.test(env.LSR_PD_TEST_PORT));
    const secret=randomBytes(32).toString('hex');
    Object.assign(env,{NODE_ENV:'test', DB_ENGINE:env.LSR_PD_TEST_ENGINE, DB_HOST:'127.0.0.1',
        DB_NAME:'lsr_pd_test',DB_PORT:env.LSR_PD_TEST_PORT,DB_USER:env.LSR_PD_TEST_USER,
        DB_PASSWORD:env.LSR_PD_TEST_PASSWORD,DB_LOCAL_PLAINTEXT:'true', DB_SOCKET_PATH:'',
        PD_WORKSPACE:'website', LSR_GOV_ENABLED:'false', PD_BACKUP_ENABLED:'false',
        PD_BRIDGE_SECRET:secret, PD_MDT_DB_HOST:'', PD_MDT_DB_SOCKET:''});
    const db=require('../db');
    const {sessions}=require('../auth/sessions');
    const book=require('../pd/book');
    const client=global.fetch.bind(global),external=[];
    t.mock.method(global,'fetch',async()=>{ external.push(1); throw Error('External request'); });
    t.mock.method(sessions,'userFor',async key=>key?{
        id:key[0]==='a'?'100000000000000001':'100000000000000002',inGuild:true,isPDManagement:key[0]!=='c'
    }:null);
    const pd=require('../routes/pd');
    const server=express().use(express.json()).use('/api/pd',pd).listen(0,'127.0.0.1');
    t.after(async()=>{server.close();await pd.stop();await db.end();});
    await once(server,'listening');
    await require('../schema').initializeForms();
    await require('../audit').initializeAudit(db);
    await pd.initialize();
    const source=(await book.read()).tabs;
    Object.assign(source[1].rows[0].values,{F:'Old appointment',H:'1014',K:'1'});
    const tabs=book.withOpenLspd(source);
    assert.equal(source[1].rows[0].values.H,'1014');
    const original=tabs[0].rows[0].values;
    Object.assign(original,{C:'Legacy Officer',I:'1014',H:'M'});
    tabs[2].rows[0].values.F='1';
    tabs[3].rows.push({n:6,values:{}});
    await book.importOnce(tabs);
    await db.query("INSERT INTO pd_applications (id,character_name,discord_id,status) VALUES (1,'Candidate A','300000000000000001','approved')");
    async function api(url, body, key='a', origin) {
        const r=await client('http://127.0.0.1:'+server.address().port+'/api/pd'+url,{
            method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(origin?{origin}:{}),
                ...(key?{Authorization:'Bearer '+(key.length===1?key.repeat(43):key)}:{})},
            body:body?JSON.stringify(url.startsWith('/bridge/') ? body : {workspace:'website',...body}):undefined,
        });
        return { status:r.status, data:await r.json().catch(()=>null) };
    }

    const ok=async(url,body,key)=>{
        const r=await api(url,body,key);
        assert.ok(r.status>=200&&r.status<300,url+' '+JSON.stringify(r.data?.message));
        return r.data;
    };
    const state=()=>ok('/state'), ops=()=>ok('/operations');
    assert.equal((await api('/records',null,'c')).status,403);
    assert.equal((await api('/roster',{workspace:'live'})).status,409);
    assert.equal((await api('/operations/messages/000000000000000000000000/retry',{})).status,409);
    assert.equal((await state()).applications[0].id,1);
    assert.equal((await state()).slots.filter(s=>s.department==='LSPD' && s.state==='available').length,46);
    const reason='Test change',sex='M';
    const target=({department,rank,callsign})=>({department,rank,callsign});
    const slot=(await state()).slots.filter(s=>s.department==='LSPD').at(-1);
    const appointment={outcome:'appoint',sex,...target(slot)};
    const testId=(await ok('/test-interviews',{icName:'Second candidate'})).id;
    assert.ok(testId<0);
    const result=await Promise.all([api('/interviews/1',appointment),api('/interviews/'+testId,appointment,'b')]);
    assert.deepEqual(result.map(r=>r.status).sort(),[202,409]);
    const other=(await state()).applications[0].id;
    await ok('/interviews/'+other,{outcome:'decline',reason});
    assert.equal((await api('/interviews/'+other,{outcome:'decline',reason})).status,409);
    assert.equal((await state()).applications.length,0);
    assert.equal((await db.query('SELECT status FROM pd_applications WHERE id=1'))[0][0].status,'approved');
    const assigned=s=>s.callsign===slot.callsign;
    const person=(await state()).slots.find(assigned).officer;
    assert.equal(person.badge,1015);
    const {discordId}=person;
    const data=await state();
    const edit={...target(slot),source:slot.callsign,version:data.revision,discordId,sex,reason,icName:'Corrected'};
    await ok('/roster',edit);
    assert.equal((await api('/roster',edit)).status,409);
    assert.equal((await state()).slots.find(assigned).officer.icName,'Corrected');
    const record=await ok('/records');
    await ok('/records',{version:record.version,tab:'LSPD',row:slot.row,values:{J:'Active',K:'1'}});
    assert.equal((await api('/records',{version:record.version+1,tab:'LSPD',row:slot.row,values:{H:'5'}})).status,400);
    await ok('/records',{version:record.version+1,tab:'Training Sheet',row:6,values:{B:'Trainee',I:'1'}});
    for(const action of ['start','end'])await ok('/operations/duty',{action,discordId});
    const manage='/officers/'+discordId+'/';
    await ok(manage+'strike',{reason,expectedCallsign:slot.callsign,expectedStrikes:0,amount:1});
    const to=(await state()).slots.find(s=>s.state==='available'&&s.department==='LSPD');
    for(const data of [{type:'appeal'},{type:'promotion',...target(to)},{type:'leave',startDate:'2099-01-01',endDate:'2099-01-02'}]){
        await ok('/operations/requests',{...data,reason,discordId});
        const request=(await ops()).requests.find(r=>r.status==='pending');
        await ok('/operations/requests/'+request.id,{decision:'approve',reason},'b');
    }
    assert.equal((await ops()).officers[0].strikes,0);
    await ok(manage+'fire',{expectedCallsign:to.callsign,expectedStrikes:0,reason});
    assert.equal((await state()).slots.find(s=>s.callsign===to.callsign).state,'available');
    const assign=async (s,icName,extra={})=>ok('/roster',{source:s.callsign,...target(s),sex,icName,reason,version:(await state()).revision,...extra});
    await assign(slot,person.icName,{discordId});
    assert.equal((await state()).slots.find(assigned).officer.badge,1015);
    await assign(data.slots[0],'Original officer');
    assert.equal((await state()).slots[0].officer.badge,1014);
    await assign(data.slots.find(s=>s.department==='BCSO'),'Repaired',{confirmRepair:true});
    const move=(await state()).slots.find(s=>s.state==='available');
    await ok('/roster',{...edit,...target(move),version:(await state()).revision});
    assert.equal((await state()).slots.find(s=>s.callsign===move.callsign).officer.badge,1015);
    assert.ok((await ops()).messages.some(m=>m.type==='response'));
    assert.equal((await db.query('SELECT * FROM pd_web_delivery'))[0].length,0);
    assert.equal(external.length,0);
});
