'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {configuration,createClient,memberChanges,validateChannel}=require('../government/discord');
const {preview}=require('../government/plan');

const id=n=>'830000000000000'+String(n).padStart(3,'0');
const roles={management:[id(1)],officer:id(2),departments:{LSPD:id(3)},ranks:{LSPD:{Officer:id(4),Corporal:id(5)}}};
const channels={onboarding:id(6),management:id(7),audit:id(8)};
const guild=id(10), bot=id(11), officer=id(12), botRole=id(13), other=id(14);
const env={PD_WORKSPACE:'live',LSR_GOV_ENABLED:'true',LSR_GOV_GUILD_ID:guild,LSR_GOV_BOT_ID:bot,
    LSR_GOV_BOT_TOKEN:'test-credential',LSR_GOV_CHANNELS_JSON:JSON.stringify(channels),LSR_GOV_ROLES_JSON:JSON.stringify(roles)};
const config=configuration(env);
const event={id:'a'.repeat(24), action:'appoint',icName:'Test Officer',rank:'Officer',department:'LSPD',callsign:'270',
    discordId:officer,badge:1015,citizenId:'PRIVATECHAR',reason:'PRIVATE REASON'};
const self={user:{id:bot,bot:true},roles:[botRole]};
const baseRoles=[guild,roles.officer,roles.departments.LSPD,id(4),id(5),other,botRole].map((role,i)=>({
    id:role,position:i+1,permissions:role===botRole?'402653184':'0',managed:role===botRole
}));
function channel(name='management') {
    return {type:0,id:channels[name],guild_id:guild,permission_overwrites:[
        {id:guild,type:0,deny:'1024',allow:'0'},
        {id:name==='onboarding'?roles.officer:roles.management[0],type:0,allow:'1024',deny:'0'}
    ]};
}
function transport() {
    const calls=[];
    let nick='Previous name', assigned=[other], nextError=null;
    const server=async(url,o)=>{
        assert.equal(o.headers.Authorization,'Bot test-credential');
        assert.equal(o.redirect,'error');
        const path=url.split('https://discord.com/api/v10')[1];
        const body=o.body && JSON.parse(o.body);
        calls.push({path,method:o.method,body});
        if(path==='/users/@me')return Response.json(self.user);
        if(path==='/guilds/'+guild+'/members/'+bot)return Response.json(self);
        if(path==='/guilds/'+guild+'/roles')return Response.json(baseRoles);
        const member='/guilds/'+guild+'/members/'+officer;
        if(path===member && o.method==='GET')return Response.json({user:{id:officer},roles:assigned,nick});
        if(path===member && o.method==='PATCH'){nick=body.nick;return Response.json({nick});}
        if(path.startsWith(member+'/roles/')){
            const role=path.split('/').pop();
            if(o.method==='PUT')assigned.push(role);
            else if(o.method==='DELETE')assigned=assigned.filter(r=>r!==role);
            else throw Error('Unexpected method');
            return new Response(null,{status:204});
        }
        if(path==='/users/@me/channels')return Response.json({id:id(42),type:1,recipients:[{id:officer}]});
        if(path.endsWith('/messages')){
            if(nextError){const failure=nextError;nextError=null;return failure();}
            return Response.json({id:id(30),channel_id:path.split('/')[2]});
        }
        for(const [name,target] of Object.entries(channels))if(path==='/channels/'+target)return Response.json(channel(name));
        throw Error('Unexpected API request');
    };
    return {server,calls,assignment:()=>({nick,assigned}),fail:fn=>nextError=fn};
}
test('Government config fails closed outside live mode, on reused credentials, privileged mappings and malformed IDs',()=>{
    assert.equal(config.enabled,true);
    for(const override of [{PD_WORKSPACE:''},{PD_WORKSPACE:'website'},{LSR_GOV_ENABLED:'false'},
        {LSR_GOV_BOT_TOKEN:''},{ACTIVE_BOT_TOKEN:env.LSR_GOV_BOT_TOKEN},{ACTIVE_GUILD_ID:guild},
        {LSR_GOV_ROLES_JSON:'{}'},{LSR_GOV_GUILD_ID:'not-a-snowflake'},
        {LSR_GOV_ROLES_JSON:JSON.stringify({...roles,management:[roles.officer]})}])
        assert.equal(configuration({...env,...override}).enabled,false);
});
test('Notices omit application answers, citizen IDs, dispute notes, and mention syntax',()=>{
    for(const action of ['appoint','fire','link','transfer','strike','overturn','leave','transfer_request','appeal','promotion_request',
        'interview_reminder','shift','inactivity','onboarding','sync_error','decline']){
        const jobs=preview({...event,action,icName:'Test @everyone <@123> #spam'});
        assert.ok(jobs.length>0,action);
        assert.doesNotMatch(JSON.stringify(jobs),/PRIVATE|@|<@/);
        if(action==='strike')assert.deepEqual(jobs.map(n=>n.type),['management','direct','audit']);
        if(action==='transfer_request')assert.ok(jobs.every(n=>n.type!=='member'));
    }
    assert.deepEqual(preview({...event,action:'anything'}),[]);
});
test('Government notifications cannot post in public, other-guild, or broadly visible channels',()=>{
    const valid=channel();
    validateChannel(valid,config,'management',[]);
    for(const override of [{guild_id:other},{type:5},{id:other},{permission_overwrites:[]},
        {permission_overwrites:[...valid.permission_overwrites,{type:1,id:other,allow:'1024'}]},
        {permission_overwrites:[...valid.permission_overwrites,{type:0,id:roles.officer,allow:'1024'}]}])
        assert.throws(()=>validateChannel({...valid,...override},config,'management',[]));
});
test('Role reconciliation scopes changes to PD, checks hierarchy and never grants moderation permissions',()=>{
    const member={roles:[id(5),other],user:{id:officer}};
    const changes=memberChanges(event,config,baseRoles,self,member);
    assert.deepEqual(changes,{add:[id(2),id(3),id(4)],remove:[id(5)],canRename:true});
    for(const override of [{managed:true},{permissions:'8'},{position:20}]){
        const changed=baseRoles.map(r=>r.id===id(4)?{...r,...override}:r);
        assert.throws(()=>memberChanges(event,config,changed,self,member));
    }
    assert.throws(()=>memberChanges({...event,rank:'Unknown'},config,baseRoles,self,member));
    assert.deepEqual(memberChanges({...event,action:'fire'},config,baseRoles,self,member).remove,[id(5)]);
});
test('REST delivery uses an explicit recipient, deduplication, rate limit handling and uncertain-send quarantine',async()=>{
    const t=transport(),client=createClient(config,t.server);
    const dm={...preview({...event,action:'strike'})[1],id:event.id};
    await client.message(dm,event,async()=>{});
    const last=t.calls.at(-1);
    assert.equal(last.path,'/channels/'+id(42)+'/messages');
    assert.equal(last.body.nonce,event.id);
    assert.equal(last.body.enforce_nonce,true);
    assert.deepEqual(last.body.allowed_mentions,{parse:[],roles:[],users:[],replied_user:false});
    t.fail(()=>Response.json({retry_after:100},{status:429}));
    await assert.rejects(client.message(dm,event,async()=>{}),{retry:true,delay:100000,uncertain:false});
    t.fail(()=>{throw new Error('timeout');});
    await assert.rejects(client.message(dm,event,async()=>{}),{uncertain:true});
});

test('Government worker integration, only against an empty disposable loopback fixture', {
    skip:!process.env.LSR_GOV_TEST_PORT && 'Requires dedicated local lsr_pd_test'
},async t=>{
    const local=process.env;
    assert.ok(['mysql','postgres'].includes(local.LSR_PD_TEST_ENGINE));
    assert.ok(local.LSR_PD_TEST_USER && local.LSR_PD_TEST_PASSWORD && /^\d+$/.test(local.LSR_GOV_TEST_PORT));
    Object.assign(local,env,{NODE_ENV:'test',DB_ENGINE:local.LSR_PD_TEST_ENGINE, DB_HOST:'127.0.0.1',DB_LOCAL_PLAINTEXT:'true',
        DB_NAME:'lsr_pd_test', DB_SOCKET_PATH:'', DB_PORT:local.LSR_GOV_TEST_PORT,DB_USER:local.LSR_PD_TEST_USER,
        DB_PASSWORD:local.LSR_PD_TEST_PASSWORD,ACTIVE_GUILD_ID:'',ACTIVE_BOT_TOKEN:'',GUILD_ID:'',DISCORD_BOT_TOKEN:''});
    const mock=transport();
    t.mock.method(global,'fetch',mock.server);
    const db=require('../db'), gov=require('../government');
    t.after(async()=>{await gov.stop();await db.end();});
    // Deliberately reject any pre-existing tables.
    await db.query('CREATE TABLE pd_officers(discord_id VARCHAR(20) PRIMARY KEY, rank_name VARCHAR(100),callsign VARCHAR(12),department VARCHAR(12),badge INT)');
    await db.query('CREATE TABLE pd_decisions(application_id INT)');
    await db.query('CREATE TABLE pd_applications(id INT PRIMARY KEY,discord_id VARCHAR(20),status VARCHAR(20),interview_at VARCHAR(20))');
    await db.query('CREATE TABLE pd_delivery(event_id CHAR(24),destination VARCHAR(10),state VARCHAR(10),issue VARCHAR(60))');
    await gov.initialize();
    await gov.initialize();
    const run=async()=>{
        await db.query("UPDATE pd_gov_jobs SET due_ms=0 WHERE state='pending'");
        await gov.runOnce();
    };
    await gov.enqueue(db,{...event,websiteOnly:true});
    assert.deepEqual(await gov.recent(),[]);
    await db.query("INSERT INTO pd_officers VALUES(?,'Officer','270','LSPD',1015)",[officer]);
    await db.query("INSERT INTO pd_delivery VALUES(?,'game','pending',NULL)",[event.id]);
    await gov.enqueue(db,event);
    await gov.enqueue(db,event);
    await run();
    assert.equal((await gov.recent()).length,4);
    assert.deepEqual(mock.assignment().assigned,[other]);
    assert.ok((await gov.recent()).some(j=>j.issue==='awaiting_fivem'));
    await db.query("UPDATE pd_delivery SET state='sent'");
    await run();
    assert.deepEqual(mock.assignment(),{nick:'[270] Test Officer',assigned:[other,id(2),id(3),id(4)]});
    assert.ok((await gov.recent()).every(j=>j.status==='sent'));
    const start=mock.calls.length;
    await run();
    assert.equal(mock.calls.length,start);
    const fire={...event,action:'fire',id:'b'.repeat(24)};
    await db.query('UPDATE pd_officers SET callsign=NULL');
    await gov.enqueue(db,fire);
    await run();
    assert.deepEqual(mock.assignment(),{nick:'Previous name',assigned:[other]});
    await db.query("INSERT INTO pd_applications VALUES(42,?,'approved','2099-08-01T10:10')",[officer]);
    await gov.enqueue(db,{...event,action:'interview_reminder',applicationId:42,interviewAt:'2099-08-01T10:10',id:'interview-42'});
    await db.query('INSERT INTO pd_decisions VALUES(42)');
    await run();
    assert.equal((await gov.recent()).filter(j=>j.status==='superseded').length,2);
    await gov.enqueue(db,{...event,id:'one-shift',action:'shift',status:'ended'});
    mock.fail(()=>{throw new Error('timeout');});
    await run();
    const uncertain=(await gov.recent()).find(j=>j.status==='unconfirmed');
    assert.ok(uncertain);
    assert.equal(await gov.retry(uncertain.id),false);
    await run();
    assert.ok((await gov.recent()).some(j=>j.title==='Delivery needs attention' && j.status==='sent'));
    await db.query("UPDATE pd_delivery SET state='blocked',issue='job_conflict'");
    await run();
    assert.ok((await gov.recent()).some(j=>j.body.includes('job conflict') && j.status==='sent'));
});
