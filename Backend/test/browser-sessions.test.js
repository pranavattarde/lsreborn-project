'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {createBrowserSessions,lifetime}=require('../auth/browserSessions');
const {browserStore}=require('../auth/browserStore');

test('independent JWTs, rolling refresh, membership renewal and immediate logout',async()=>{
    let now=Date.now(), renewals=0;
    const store=browserStore(null);
    const origin='https://lsreborn.in';
    const opts={store,clock:()=>now,issuer:'api',secret:randomBytes(32),
        membership:async ({profile})=>({...profile,inGuild:true,roles:['2']}),
        renew:async identity=>{renewals++;return {...identity,expiresAt:now+86400000};}};
    const api=createBrowserSessions(opts);
    const members=await Promise.all(Array.from({length:500},(_,i)=>api.start({
        profile:{id:String(i+1)},accessToken:'secret-grant',expiresAt:now+3600000
    },origin)));
    assert.equal(new Set(members.map(m=>m.sid)).size,500);
    await Promise.all(members.map(async(m,i)=>assert.equal((await api.userFor(m.token)).id,String(i+1))));
    const [a,b]=members;
    assert.ok(!(await store.find(a.sid)).sealed.includes('secret-grant'));
    assert.equal(api.verify(a.token+'x'),null);
    assert.equal(await api.refresh(a.sid,b.refresh,origin),null);
    assert.equal(await api.refresh(a.sid,a.refresh,'https://other.example'),null);
    now+=7*86400000;
    assert.equal(await api.userFor(a.token),null);
    const restarted=createBrowserSessions(opts);
    const concurrent=await Promise.all(Array.from({length:6},()=>restarted.refresh(a.sid,a.refresh,origin)));
    assert.equal(concurrent.filter(r=>r.stale).length,5);
    assert.equal(renewals,1);
    const next=concurrent.find(r=>r.token);
    assert.equal((await restarted.userFor(next.token)).id,'1');
    assert.equal(await restarted.logout(a.sid,b.refresh,b.token,origin),false);
    assert.equal(await restarted.logout(a.sid,next.refresh,next.token,origin),true);
    assert.equal(await restarted.userFor(next.token),null);
    assert.equal(await restarted.refresh(a.sid,next.refresh,origin),null);
    assert.equal((await restarted.refresh(b.sid,b.refresh,origin)).sid,b.sid);
    now+=lifetime+1;
    await restarted.sweep();
    assert.equal(await store.find(b.sid),undefined);
});
