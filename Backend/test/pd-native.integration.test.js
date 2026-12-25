'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,createHash}=require('node:crypto');
const express=require('express');
const {once}=require('node:events');
const {setTimeout:sleep}=require('node:timers/promises');

test('live interview decisions wait for a confirmed native save and never announce a callsign',
    {skip:!process.env.LSR_PD_TEST_PORT&&'Requires disposable loopback lsr_pd_test'},async t=>{
    const env=process.env;
    assert.ok(['postgres','mysql'].includes(env.LSR_PD_TEST_ENGINE));
    assert.ok(/^\d+$/.test(env.LSR_PD_TEST_PORT)&&env.LSR_PD_TEST_PASSWORD&&env.LSR_PD_TEST_USER);
    const token=randomBytes(32).toString('hex');
    Object.assign(env,{NODE_ENV:'test',DB_ENGINE:env.LSR_PD_TEST_ENGINE,DB_HOST:'127.0.0.1',DB_PORT:env.LSR_PD_TEST_PORT,
        DB_USER:env.LSR_PD_TEST_USER,DB_PASSWORD:env.LSR_PD_TEST_PASSWORD,DB_NAME:'lsr_pd_test',
        DB_LOCAL_PLAINTEXT:'true',DB_SOCKET_PATH:'',PD_WORKSPACE:'live',PD_MDT_TRANSPORT:'bridge',
        PD_NATIVE_ROSTER:'true',PD_BRIDGE_SECRET:token,LSR_GOV_ENABLED:'false',PD_BACKUP_ENABLED:'false'});
    const db=require('../db'),{sessions}=require('../auth/sessions'),book=require('../pd/book');
    const pd=require('../routes/pd'), manager='100000000000000001',auth='a'.repeat(43);
    const hr='h'.repeat(43),officer='o'.repeat(43),admin='s'.repeat(43);
    const accounts=new Map([
        [auth,{id:manager,inGuild:true,isPDManagement:true}],
        [hr,{id:'100000000000000002',inGuild:true,isPDHR:true}],
        [officer,{id:'100000000000000003',inGuild:true,isSALE:true}],
        [admin,{id:'100000000000000004',inGuild:true,isAdmin:true}]
    ]);
    let dashboard;
    t.mock.method(sessions,'userFor',async(k,opts)=>k?.includes('.') ? dashboard.userFor(k,opts) : accounts.get(k)||null);
    const server=express().use(express.json()).use('/api/pd',pd)
        .use('/api/management',require('../routes/management')).listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(async()=>{server.close();await pd.stop();await db.end();});
    await require('../schema').initializeForms();
    await require('../audit').initializeAudit(db);
    const discord=require('../pd/discord'),game=require('../pd/native');
    const messages=[];
    const roleChanges=[];
    t.mock.method(require('../pd/saleRole'),'sync',async e=>roleChanges.push([e.discordId,e.roleChange]));
    t.mock.method(discord,'configured',()=>true);
    t.mock.method(discord,'notify',async e=>messages.push(discord.announcement(e)));
    const slot={id:1,department:'LSPD',rank:'Officer',callsign:'270',icName:'',badge:'',status:'',revision:1};
    t.mock.method(game,'snapshot',async()=>({positions:[{...slot,gradeAvailable:true}],reservedBadges:[1015],writable:true,jobSync:true,characters:[]}));
    let rankOffline=false;
    t.mock.method(game,'invoke',async(op,payload)=>{
        if(op==='rank'&&rankOffline)throw Object.assign(Error('game unavailable'),{status:503});
        if(op==='rank')return {grade:require('../pd/reader/jobSync').grade(payload.slot)};
        assert.equal(op,'checkJob');
        assert.equal(payload.authority.id,payload.action==='fire'?manager:accounts.get(hr).id);
        return {ok:true};
    });
    let failed=true, attempted=false;
    t.mock.method(game,'send',async e=>{
        attempted=true;
        if(failed)throw Error('simulated outage');
        Object.assign(slot,e.action==='fire'?{icName:'',badge:'',citizenId:null}:
            {icName:e.icName,badge:String(e.badge),citizenId:e.citizenId});
    });
    await pd.initialize();
    const {tabs}=await book.read();
    Object.assign(tabs[1].rows.find(r=>r.values.D==='240').values,{I:manager,F:'Test Sergeant',H:'1001',J:'Active'});
    Object.assign(tabs[1].rows.find(r=>r.values.D==='230').values,{I:'existing.hr',F:'Head Sergeant',H:'1002',J:'Active'});
    await book.importOnce(tabs);
    const api=async(path,body,key=auth)=>{
        const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/pd'+path,{
            method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
            body:body?JSON.stringify(body):undefined});
        return {code:r.status,data:await r.json().catch(()=>null)};
    };

    assert.equal((await api('/workspace',null,admin)).data.code,'pd_role_required');
    assert.equal((await api('/workspace',null,hr)).data.access.canManage,true);
    assert.equal((await api('/workspace',null,officer)).data.access.tier,'officer');
    assert.equal((await api('/game-roster',null,officer)).data.writable,false);
    assert.equal((await api('/state',null,officer)).code,403);
    assert.equal((await api('/interviews/1',{workspace:'live',outcome:'decline'},officer)).code,403);
    assert.equal((await api('/state',null,hr)).code,200);
    assert.equal((await api('/officers/'+manager+'/fire',{workspace:'live'},hr)).code,403);
    assert.equal((await api('/records',null,hr)).code,403);
    assert.equal((await api('/operations',null,hr)).code,403);
    assert.equal((await api('/workspace')).data.access.grade,7);
    rankOffline=true;
    const delayed=(await api('/workspace')).data.access;
    assert.equal(delayed.rankUnavailable,true);
    assert.equal(delayed.canHire,false);
    rankOffline=false;
    const {browserStore}=require('../auth/browserStore');
    const {createBrowserSessions}=require('../auth/browserSessions');
    const opts={secret:randomBytes(32),issuer:'local',membership:async ({profile})=>({...profile,roles:['23']})};
    const origin='https://example.test';
    const session=createBrowserSessions({...opts,store:browserStore(db)});
    const login=await session.start({profile:{id:manager},expiresAt:Date.now()+3600000},origin);
    const restarted=createBrowserSessions({...opts,store:browserStore(db)});
    const rotated=await restarted.refresh(login.sid,login.refresh,origin);
    assert.equal((await session.userFor(rotated.token)).id,manager);
    assert.ok(await restarted.logout(login.sid,rotated.refresh,rotated.token,origin));
    assert.equal(await session.userFor(login.token),null);
    // An HR user completes OAuth across a backend restart. The single-use
    // exchange survives, and an approval must not be replayed when the
    // following dashboard read is interrupted by a Discord outage.
    let outage=false, checks=0, invitations=0;
    dashboard=createBrowserSessions({...opts,store:browserStore(db),membership:async({profile})=>{
        checks++;
        if(outage)throw Object.assign(Error('interruption'),{dependency:'discord',status:429,retryAfter:5});
        return {...profile,inGuild:true,isPDHR:true,roles:['1585910327227318292']};
    }});
    const verifier=randomBytes(32).toString('base64url');
    const ticket=await session.issueLogin({profile:{id:accounts.get(hr).id},expiresAt:Date.now()+3600000},
        origin, createHash('sha256').update(verifier).digest('base64url'));
    const attempts=await Promise.all([dashboard,session].map(worker=>worker.redeemLogin(ticket,verifier,origin)));
    assert.equal(attempts.filter(Boolean).length,1);
    const sessionToken=attempts.find(Boolean).token;
    const scheduler=require('../pdInterview');
    t.mock.method(scheduler,'sendAfterApproval',async id=>{
        invitations++;
        outage=true;
        await db.query("UPDATE pd_applications SET interview_delivery='sent' WHERE id=?",[id]);
        return 'sent';
    });
    const review=async (suffix='',method='GET')=>fetch('http://127.0.0.1:'+server.address().port+'/api/management/pd'+suffix,{
        method,headers:{Authorization:'Bearer '+sessionToken,'Content-Type':'application/json'},
        body:method==='PUT'?JSON.stringify({status:'approved',interviewAt:'2099-03-10T15:45'}):undefined
    });
    assert.equal((await review()).status,200);
    await db.query("INSERT INTO pd_applications (id,character_name,discord_id,status) VALUES (2,'Applicant',?,'pending')",['300000000000000008']);
    assert.equal((await review('/2','PUT')).status,200);
    assert.equal((await (await review()).json())[0].status,'approved');
    assert.equal(checks,2);
    const limited=await review('?refresh=1');
    assert.equal(limited.status,503);
    assert.equal((await limited.json()).code,'discord_unavailable');
    assert.equal(limited.headers.get('retry-after'),'5');
    assert.equal((await api('/workspace',null,sessionToken)).code,503);
    outage=false;
    assert.equal((await api('/workspace',null,sessionToken)).data.access.tier,'hr');
    assert.equal((await review('/2','PUT')).status,409);
    assert.equal(invitations,1);
    assert.equal((await (await review()).json())[0].interview_at,'2099-03-10T15:45');
    await db.query('DELETE FROM pd_applications WHERE id=2');
    const applicant='300000000000000009';
    await db.query("INSERT INTO pd_applications (id,character_name,discord_id,status) VALUES (1,'Officer A',?,'approved')",[applicant]);
    const state=(await api('/state')).data;
    assert.equal(state.sync.nativeRoster,true);
    assert.equal(state.sync.bridge.online,true);
    assert.equal(state.nextBadge,1016);
    const payload={workspace:'live',outcome:'appoint',department:'LSPD',rank:'Officer',callsign:'270',sex:'M',citizenId:'TEST01'};
    assert.equal((await api('/interviews/1',payload,hr)).code,403);
    accounts.get(hr).discordUsername='existing.hr';
    const access=(await api('/workspace',null,hr)).data.access;
    assert.ok(access.canManage && access.canHire && !access.canFire);
    const response=await api('/interviews/1',payload,hr);
    assert.equal(response.code,202,JSON.stringify(response));
    assert.equal((await api('/interviews/1',payload)).code,409);
    for(let i=0;i<70&&!attempted;i++)await sleep(200);
    assert.ok(attempted);
    await sleep(200);
    assert.equal(messages.length,0);
    assert.deepEqual(roleChanges,[]);
    const delivery=require('../pd/delivery');
    assert.deepEqual(await delivery.claim('discord',1),[]);
    assert.deepEqual(await delivery.claim('sale',1),[]);
    failed=false;
    await db.query("UPDATE pd_delivery SET due_ms=0 WHERE destination='native'");
    const jobs=await delivery.claim('native',1);
    if(jobs.length) {
        await game.send(jobs[0].event);
        await delivery.finish(jobs[0].event.id,'native',jobs[0].attempt);
    }
    const task=delivery.worker();
    task.wake();
    for(let i=0;i<30&&(!messages.length||!roleChanges.length);i++)await sleep(100);
    await task.stop();
    assert.equal(slot.badge,'1016');
    assert.equal(messages.length,1);
    assert.deepEqual(roleChanges,[[applicant,'grant']]);
    const fire={workspace:'live',reason:'test only',expectedCallsign:'270',expectedStrikes:0};
    assert.equal((await api('/officers/'+applicant+'/fire',fire,hr)).code,403);
    assert.equal((await api('/officers/'+applicant+'/strike',{...fire,amount:1},hr)).code,202);
    assert.doesNotMatch(JSON.stringify(messages[0].embeds),/270|callsign/i);
    assert.equal((await api('/state')).data.applications.length,0);
    const fired=await api('/officers/'+applicant+'/fire',{...fire,expectedStrikes:1});
    assert.equal(fired.code,202,JSON.stringify(fired));
    for(let i=0;i<35&&roleChanges.length<2;i++)await sleep(100);
    assert.deepEqual(roleChanges,[[applicant,'grant'],[applicant,'remove']]);
    assert.equal((await api('/events/'+fired.data.id+'/retry',{workspace:'live'},hr)).code,403);
});
