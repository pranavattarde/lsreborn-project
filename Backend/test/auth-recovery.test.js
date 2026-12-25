'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash,randomBytes}=require('node:crypto');
const {browserStore}=require('../auth/browserStore');
const {createBrowserSessions}=require('../auth/browserSessions');
const {loadUser,renewGrant}=require('../auth/discord');

const origin='https://lsreborn.in';
const profile={id:'110000000000000001',username:'Example'};
const challenge=k=>createHash('sha256').update(k).digest('base64url');
const id=()=>randomBytes(32).toString('base64url');

test('single-use sign-in survives a restart and a failed session read but cannot cross origins or tabs',async()=>{
    const store=browserStore(null);
    let now=Date.now();
    const options={store,secret:randomBytes(32),issuer:'test',clock:()=>now};
    const first=createBrowserSessions(options);
    const second=createBrowserSessions(options);
    const identity={profile,accessToken:'example',refreshToken:'fixture',expiresAt:now+3600000};
    const verifier=id();
    const ticket=await first.issueLogin(identity,origin,challenge(verifier));
    assert.equal(await second.redeemLogin(ticket,verifier,'https://other.example'),null);
    assert.equal(await second.redeemLogin(ticket,id(),origin),null);
    const original=store.find;
    store.find=async()=>{throw Object.assign(Error('offline'),{code:'08006'});};
    await assert.rejects(second.redeemLogin(ticket,verifier,origin),{code:'08006'});
    store.find=original;
    const results=await Promise.all([first,second,first].map(a=>a.redeemLogin(ticket,verifier,origin)));
    assert.equal(results.filter(Boolean).length,1);
    assert.equal(first.verify(results.find(Boolean).token).sub,profile.id);
    assert.equal(await second.redeemLogin(ticket,verifier,origin),null);
    const late=await first.issueLogin(identity,origin,challenge(verifier));
    now+=90000;
    assert.equal(await second.redeemLogin(late,verifier,origin),null);
});

test('interruptions do not spend a valid session or reuse privileged roles after a forced check fails',async()=>{
    const store=browserStore(null);
    let offline=false, hr=true, calls=0;
    const api=createBrowserSessions({store,issuer:'test',secret:randomBytes(32),membership:async()=>{
        calls++;
        if(offline)throw Object.assign(Error('rate limited'),{dependency:'discord',status:429});
        return {...profile,inGuild:true,isPDHR:hr,roles:hr?['1585910327227318292']:[]};
    }});
    const s=await api.start({profile,expiresAt:Date.now()+3600000},origin);
    assert.ok((await api.userFor(s.token)).isPDHR);
    offline=true;
    const next=await api.refresh(s.sid,s.refresh,origin);
    assert.equal(calls,1);
    await assert.rejects(api.userFor(next.token,{refreshRoles:true}),{status:429});
    await assert.rejects(api.userFor(next.token),{status:429});
    hr=false;
    offline=false;
    assert.equal((await api.userFor(next.token)).isPDHR,false);
    assert.equal(calls,4);
});

test('Discord retry timing is per credential, respects longer cooldowns and never falls back on a revoked grant',async t=>{
    let calls=0;
    t.mock.method(global,'fetch',async(url,options)=>{
        calls++;
        const auth=options.headers.Authorization;
        if(auth==='Bearer wait')return Response.json({retry_after:9},{status:429,headers:{'Retry-After':'10'}});
        if(auth==='Bearer revoked')return new Response(null,{status:401});
        if(auth==='Bearer brief'&&calls===4)return Response.json({retry_after:0.02},{status:429});
        return Response.json({roles:['1585910327227318292'],user:profile});
    });
    const lookup=accessToken=>loadUser({profile,accessToken});
    await assert.rejects(lookup('wait'),{status:429,dependency:'discord',retryAfter:10});
    await assert.rejects(lookup('wait'),{status:429});
    assert.equal(calls,1);
    assert.equal((await lookup('other')).isPDHR,true);
    await assert.rejects(lookup('revoked'),{expired:true});
    assert.equal((await lookup('brief')).isPDHR,true);
    assert.equal(calls,5);
});

test('OAuth configuration errors do not invalidate a member grant',async t=>{
    process.env.DISCORD_CLIENT_ID='123';
    process.env.DISCORD_CLIENT_SECRET='test';
    let error='invalid_client';
    t.mock.method(global,'fetch',async()=>Response.json({error},{status:400}));
    await assert.rejects(renewGrant({refreshToken:'test'}),e=>e.dependency==='discord'&&!e.expired);
    error='invalid_grant';
    await assert.rejects(renewGrant({refreshToken:'test'}),{expired:true});
});
