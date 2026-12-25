'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');

// Run only in a newly created disposable loopback database named lsr_pd_test.
// No Google, Discord or FiveM requests are made.
test('two PD managers, one callsign, one interview outcome, durable delivery, dismissal and rehire', {
    skip: !process.env.LSR_PD_TEST_PORT && 'Requires dedicated local lsr_pd_test',
}, async t => {
    const env = process.env;
    assert.ok(['mysql','postgres'].includes(env.LSR_PD_TEST_ENGINE));
    assert.ok(env.LSR_PD_TEST_USER && env.LSR_PD_TEST_PASSWORD && /^\d+$/.test(env.LSR_PD_TEST_PORT));
    const secret=randomBytes(32).toString('hex');
    Object.assign(env,{NODE_ENV:'test', DB_ENGINE:env.LSR_PD_TEST_ENGINE, DB_HOST:'127.0.0.1',
        DB_NAME:'lsr_pd_test',DB_PORT:env.LSR_PD_TEST_PORT,DB_USER:env.LSR_PD_TEST_USER,
        DB_PASSWORD:env.LSR_PD_TEST_PASSWORD,DB_LOCAL_PLAINTEXT:'true', DB_SOCKET_PATH:'',
        PD_WORKSPACE:'live', LSR_GOV_ENABLED:'false', PD_BACKUP_ENABLED:'false',
        PD_BRIDGE_SECRET:secret, PD_MDT_DB_HOST:'', PD_MDT_DB_SOCKET:''});
    const db=require('../db');
    const storage=require('../pd/storage'), {sessions}=require('../auth/sessions');
    const book=require('../pd/book'), discord=require('../pd/discord'),delivery=require('../pd/delivery');
    const manager='100000000000000001', a='200000000000000001', b='200000000000000002';
    const calls=[];
    const client=global.fetch.bind(global);
    const posts = [];
    env.ACTIVE_BOT_TOKEN='fixture';
    env.ACTIVE_GUILD_ID='1234';
    env.PD_INTERVIEW_CHANNEL_ID='5678';
    t.mock.method(global,'fetch',async(url, options)=>{
        const channel = 'https://discord.com/api/v10/channels/5678';
        if (url===channel && options.method==='GET') return Response.json({id:'5678',guild_id:'1234',type:0});
        if (url===channel+'/messages' && options.method==='POST') {
            posts.push(JSON.parse(options.body));
            return Response.json({id:'9876',channel_id:'5678'});
        }
        throw Error('unexpected external request');
    });
    let membershipUnavailable=false;
    t.mock.method(sessions,'userFor',async(key,{refreshRoles}={})=>{
        calls.push(refreshRoles);
        if(membershipUnavailable)throw new Error('simulated membership interruption');
        return key ? {id:key[0]==='a'?manager:'100000000000000002',inGuild:true,isAdmin:true,isPDManagement:key[0]!=='c'}:null;
    });
    t.mock.method(discord,'configured',()=>true);
    // Deliver jobs explicitly to exercise the claim, retry and acknowledgement boundaries.
    t.mock.method(delivery,'worker',()=>({wake(){},stop(){}}));
    const pd=require('../routes/pd');
    const scheduler = require('../pdInterview');
    const app=express().use(express.json()).use('/api/pd',pd).use('/api/management',require('../routes/management'));
    const server=app.listen(0,'127.0.0.1');
    t.after(async()=>{server.close();await pd.stop();await db.end();});
    await once(server,'listening');
    await require('../schema').initializeForms();
    await require('../audit').initializeAudit(db);
    // Upstream scheduling works independently when the optional portal tables do not exist.
    await db.query("INSERT INTO pd_applications (id,character_name,discord_id,status,interview_at,interview_delivery) VALUES (6,'Invite only',?,'approved','2099-08-12T00:40','pending')",[manager]);
    assert.equal(await scheduler.send(6),'sent');
    assert.equal(posts.length,1);
    await storage.initialize();
    const blank=await book.read();
    assert.equal(blank.imported,false);
    assert.equal(blank.websiteOnly,false);
    assert.equal((await book.importOnce(blank.tabs)).positions,95);
    await assert.rejects(book.importOnce(blank.tabs));
    await pd.initialize();
    await db.query("INSERT INTO pd_applications (id,character_name,discord_id,status) VALUES (1,'Officer A',?,'approved'),(2,'Officer B',?,'approved'),(3,'Officer C',?,'pending'),(4,'Officer D',?,'approved')",[a,b,a,manager]);
    await db.query("UPDATE pd_applications SET interview_delivery='pending' WHERE id=1");
    await require('../schema').initializeForms();
    await scheduler.runOnce();
    assert.equal(posts.length,1);
    assert.deepEqual((await db.query("SELECT interview_delivery FROM pd_applications WHERE id IN (1,2)"))[0]
        .map(r=>r.interview_delivery),['unscheduled','unscheduled']);
    async function api(url, body, key='a', origin) {
        const r=await client('http://127.0.0.1:'+server.address().port+'/api/pd'+url,{
            method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(origin?{origin}:{}),
                ...(key?{Authorization:'Bearer '+(key.length===1?key.repeat(43):key)}:{})},
            body:body?JSON.stringify(url.startsWith('/bridge/') ? body : {workspace:'live',...body}):undefined,
        });
        return { status:r.status, data:await r.json().catch(()=>null) };
    }
    assert.equal((await api('/state',null,null)).status,401);
    assert.equal((await api('/mdt',null,'c')).status,403);
    assert.equal((await api('/state',null,'c')).status,403);
    assert.equal((await api('/bridge/pull',{})).status,401);
    assert.equal((await api('/workspace')).data.workspace,'live');
    assert.equal((await api('/records')).data.imported,true);
    assert.equal((await api('/state')).data.applications.length,2);
    const payload={outcome:'appoint',department:'LSPD',rank:'Officer',callsign:'270',citizenId:'CHAR1',sex:'M'};
    assert.equal((await api('/interviews/1',{...payload,workspace:'website'})).status,409);
    assert.equal((await api('/interviews/1',{...payload,workspace:undefined})).status,409);
    assert.equal((await api('/interviews/3',payload)).status,409);
    assert.equal((await api('/interviews/4',payload)).status,403);
    assert.equal((await api('/interviews/1',payload,'a','https://other.invalid')).status,403);
    const pair=await Promise.all([api('/interviews/1',payload),api('/interviews/2',{...payload,citizenId:'CHAR2'},'b')]);
    assert.deepEqual(pair.map(x=>x.status).sort(),[202,409],JSON.stringify(pair));
    const winner=pair[0].status===202?1:2;
    const officer=winner===1?a:b;
    const same={...payload,citizenId:'CHAR'+winner};
    assert.equal((await api('/interviews/'+winner,same)).status,409);
    const first=(await api('/state')).data;
    assert.equal(first.history.length,1);
    assert.equal(first.history[0].badge,1015);
    assert.equal(first.slots.find(s=>s.callsign==='270').state,'pending');
    async function deliver(action) {
        // The live site commits the book in the assignment transaction. No
        // external backup has to finish before the receiver can claim the job.
        const [game]=(await api('/bridge/pull',{},secret)).data.items;
        assert.equal(game.badge,1015);
        assert.equal(game.action,action);
        assert.ok(!('reason' in game));
        const snapshot=await book.read();
        const active=book.layout(snapshot.tabs).filter(r=>r.discordId===officer);
        assert.equal(active.length,action==='fire'?0:1);
        if(action==='fire')assert.equal(snapshot.tabs[7].rows.at(-1).values.F,'FIRED');
        else {
            assert.equal(active[0].callsign,game.callsign);
            assert.equal(active[0].badge,game.badge);
        }
        assert.deepEqual((await api('/bridge/pull',{},secret)).data.items,[]);
        const ack={id:game.id,ok:true,code:'applied'};
        assert.equal((await api('/bridge/ack',ack)).status,401);
        assert.equal((await api('/bridge/ack',ack,secret)).status,200);
        assert.equal((await api('/bridge/ack',ack,secret)).status,200);
        const messages=await delivery.claim('discord',1);
        assert.equal(messages.length,['appoint','fire'].includes(action)?1:0);
        if(messages.length) {
            assert.equal(messages[0].event.id,game.id);
            await delivery.finish(game.id,'discord',messages[0].attempt);
        }
    }
    await deliver('appoint');
    const path='/officers/'+officer;
    const args={reason:'Manager review',expectedCallsign:'270',expectedStrikes:0,amount:2};
    assert.equal((await api(path+'/strike',args)).status,202);
    await deliver('strike');
    assert.equal((await api(path+'/fire',args)).status,409);
    assert.equal((await api(path+'/transfer',{...args,expectedStrikes:2,department:'BCSO',rank:'Deputy',callsign:'370'})).status,202);
    await deliver('transfer');
    assert.equal((await api(path+'/fire',{...args,expectedStrikes:2,expectedCallsign:'370'})).status,202);
    await deliver('fire');
    assert.equal((await api('/state')).data.slots.find(s=>s.callsign==='370').state,'available');
    await db.query("INSERT INTO pd_applications (id,character_name,discord_id,status) VALUES (5,'Returning Officer',?,'approved')",[officer]);
    assert.equal((await api('/interviews/5',same)).status,202);
    await deliver('appoint');
    const current=(await api('/state')).data;
    assert.equal(current.nextBadge,1016);
    assert.equal((await book.read()).tabs[7].rows.at(-1).values.I,'YES');
    assert.equal(current.sync.pending,0);
    assert.equal(current.slots.find(s=>s.callsign==='270').officer.strikes,2);
    assert.equal((await api('/interviews/'+(3-winner),{outcome:'decline',reason:'Interview completed'})).status,202);
    assert.ok(calls.includes(true));
    assert.equal((await db.query('SELECT * FROM staff_audit'))[0].length,6);
    const approve = async (interviewAt) => client('http://127.0.0.1:'+server.address().port+'/api/management/pd/3',{
        method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer '+'a'.repeat(43)},
        body:JSON.stringify({status:'approved',interviewAt}),
    });
    assert.equal((await approve('2020-01-01T03:00')).status,400);
    for (const [path,force] of [['/pd',false],['/settings',false],['/pd?refresh=1',true],['/audit',true]]) {
        const result=await client('http://127.0.0.1:'+server.address().port+'/api/management'+path,{
            headers:{Authorization:'Bearer '+'a'.repeat(43)}});
        assert.equal(result.status,200);
        assert.equal(calls.at(-1),force);
    }
    membershipUnavailable=true;
    assert.equal((await approve('2099-08-12T12:40')).status,503);
    assert.equal(calls.at(-1),true);
    assert.equal((await db.query('SELECT status FROM pd_applications WHERE id=3'))[0][0].status,'pending');
    assert.equal(posts.length,1);
    membershipUnavailable=false;
    const approvals=await Promise.all([approve('2099-08-12T12:40'),approve('2099-08-12T12:40')]);
    assert.deepEqual(approvals.map(r=>r.status).sort(),[200,409]);
    const scheduled=approvals.find(r=>r.status===200);
    assert.equal((await scheduled.json()).interviewDelivery,'sent');
    assert.equal(posts.length,2);
    assert.deepEqual(posts[1].allowed_mentions.users,[a]);
    assert((await api('/state')).data.applications.some(app=>String(app.id)==='3'));
    // An in-flight POST has a bounded lease. After it finishes or expires
    // a manager can commit a result, superseding any pending retries.
    await db.query("UPDATE pd_applications SET interview_delivery='posting',interview_retry_at=? WHERE id=3",[Date.now()+15000]);
    const decline={outcome:'decline',reason:'Interview completed'};
    const busy = await api('/interviews/3',decline);
    assert.equal(busy.status,409);
    assert.match(busy.data.message,/15 seconds/);
    await db.query("UPDATE pd_applications SET interview_delivery='pending',interview_retry_at=0 WHERE id=3");
    assert.equal((await api('/interviews/3',decline)).status,202);
    assert.equal((await db.query('SELECT interview_delivery FROM pd_applications WHERE id=3'))[0][0].interview_delivery,'superseded');
    // A previously decided application cannot send even if restored from a
    // stale snapshot with its old pending state.
    await db.query("UPDATE pd_applications SET interview_delivery='pending' WHERE id=3");
    assert.equal(await scheduler.send(3),'superseded');
    assert.equal(posts.length,2);

    // Restarts can reclaim a lost GET, but not an unacknowledged Discord POST.
    await db.query(`INSERT INTO pd_applications (id,character_name,discord_id,status,interview_at,interview_delivery,interview_retry_at)
        VALUES (7,'Preflight',?,'approved','2099-08-12T12:40','sending',1),
               (8,'No receipt',?,'approved','2099-08-12T12:40','posting',1)`,[manager,a]);
    await scheduler.runOnce();
    await scheduler.runOnce();
    assert.equal(posts.length,3);
    assert.deepEqual((await db.query('SELECT interview_delivery FROM pd_applications WHERE id IN (7,8) ORDER BY id'))[0]
        .map(row=>row.interview_delivery),['sent','unconfirmed']);

    // Two pending result announcements. Test a lost receipt and a rate limit.
    const [lost,limited]=await delivery.claim('discord',2);
    assert.ok(lost&&limited);
    await delivery.finish(limited.event.id,'discord',limited.attempt,'discord_429',120000);
    const [[wait]]=await db.query("SELECT state,due_ms FROM pd_delivery WHERE destination='discord' AND event_id=?",[limited.event.id]);
    assert.equal(wait.state,'pending');
    assert.ok(wait.due_ms>Date.now()+110000);
    await db.query("UPDATE pd_delivery SET due_ms=0 WHERE destination='discord' AND event_id=?",[lost.event.id]);
    assert.deepEqual(await delivery.claim('discord',1),[]);
    const [[held]]=await db.query("SELECT state,issue FROM pd_delivery WHERE destination='discord' AND event_id=?",[lost.event.id]);
    assert.deepEqual(held,{state:'blocked',issue:'discord_unavailable'});
    await db.query("UPDATE pd_delivery SET due_ms=0 WHERE destination='discord' AND event_id=?",[limited.event.id]);
    const [retry]=await delivery.claim('discord',1);
    await delivery.finish(retry.event.id,'discord',retry.attempt,'discord_502');
    assert.deepEqual(await delivery.claim('discord',1),[]);
    assert.equal((await db.query("SELECT state FROM pd_delivery WHERE event_id=? AND destination='discord'",[retry.event.id]))[0][0].state,'blocked');
});
