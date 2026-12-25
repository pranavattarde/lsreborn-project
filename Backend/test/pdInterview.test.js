const test = require('node:test');
const assert = require('node:assert/strict');
const db = {};
const id = require.resolve('../db');
require.cache[id] = { id, filename:id, loaded:true, exports: db };
const pdInterview = require('../pdInterview');
const originalFetch = global.fetch;
const guild = '1322660458888695818';
const channel = '1519955434096689283';
const user = '1322660458888695819';
let row, calls, claimCount;
test.beforeEach(() => {
    process.env.ACTIVE_BOT_TOKEN = 'fake-test-token';
    process.env.ACTIVE_GUILD_ID = guild;
    delete process.env.PD_INTERVIEW_CHANNEL_ID;
    row = { id: 9, discord_id: user, character_name: 'John **Doe** @everyone', interview_at: '2099-08-12T00:40', interview_delivery:'pending', retry:0 };
    calls = [];
    claimCount = 0;
    db.query = async (sql, values) => {
        if (sql.startsWith('SELECT id, discord_id')) return [[{...row}]];
        if (sql.includes("SET interview_delivery='sending'")) {
            if (!['pending','sending'].includes(row.interview_delivery) || row.retry > values[2] || row.interview_at!==values[3]) return [{affectedRows:0}];
            row.interview_delivery = 'sending';
            row.retry = values[0];
            claimCount++;
            return [{affectedRows:1}];
        }
        if (sql.includes("SET interview_delivery='posting'")) {
            if (row.interview_delivery !== 'sending' || row.interview_at !== values[2] || row.retry !== values[3] || row.decided) return [{affectedRows:0}];
            row.interview_delivery = 'posting';
            row.retry = values[0];
            return [{affectedRows:1}];
        }
        if (sql.includes('SET interview_delivery=?')) {
            if (row.interview_delivery!==values[4] || row.retry!==values[5]) return [{affectedRows:0}];
            [row.interview_delivery,row.messageId,row.retry] = values;
            return [{affectedRows:1}];
        }
        if (sql.startsWith('SELECT id, interview_delivery')) return [row.interview_at &&
            ['pending','sending','posting'].includes(row.interview_delivery) && row.retry <= values[0]
                ? [{ id:row.id, interview_delivery:row.interview_delivery, interview_retry_at:row.retry }] : []];
        throw new Error('Unexpected statement');
    };
    global.fetch = async (url, options) => {
        calls.push({url,options});
        return Response.json(options.method === 'GET' ? {id:channel,guild_id:guild,type:0} : {id:'9999',channel_id:channel});
    };
});
test.afterEach(() => { global.fetch=originalFetch; delete process.env.ACTIVE_BOT_TOKEN; delete process.env.ACTIVE_GUILD_ID; });
test('correct IST midnight/noon, valid leap date, rejects missing/impossible/past', () => {
    assert.equal(pdInterview.formatSchedule('2099-08-12T00:40'), '12:40 AM 12/08/2099');
    assert.equal(pdInterview.formatSchedule('2099-08-12T12:40'), '12:40 PM 12/08/2099');
    assert.equal(pdInterview.validSchedule('2100-02-29T12:00'), false);
    assert.equal(pdInterview.validSchedule('2096-02-29T12:00'), true);
    assert.equal(pdInterview.validSchedule('2000-01-01T12:00'), false);
    assert.equal(pdInterview.validSchedule(''), false);
});
test('new approval has exact recipient, date, IC name, attire and venue; no arbitrary pings', async () => {
    assert.equal(await pdInterview.send(row.id),'sent');
    assert.equal(row.messageId,'9999');
    const post=JSON.parse(calls[1].options.body);
    assert.equal(calls[1].url,'https://discord.com/api/v10/channels/'+channel+'/messages');
    assert.deepEqual(post.allowed_mentions,{parse:[],users:[user],roles:[],replied_user:false});
    assert.match(post.content,new RegExp('<@'+user+'>'));
    assert.match(post.content,/12:40 AM 12\/08\/2099/);
    assert.match(post.content,/MRPD/);
    assert.match(post.content,/formal attire/);
    assert.ok(post.content.includes('John \\*\\*Doe\\*\\* @\u200beveryone'));
    assert.equal(post.enforce_nonce,true);
});
test('legacy approvals without a scheduled time cannot send on startup or direct retry', async () => {
    row.interview_at = null;
    await pdInterview.runOnce();
    assert.equal(await pdInterview.send(row.id),'unscheduled');
    assert.equal(calls.length,0);
});
test('the interview scheduler cannot accidentally use the PD outcome channel', async () => {
    process.env.PD_INTERVIEW_CHANNEL_ID = '1519956243144511558';
    assert.equal(await pdInterview.send(row.id),'pending');
    assert.equal(calls.length,0);
});
test('an outcome recorded prior to the final send suppresses the pending invitation', async () => {
    row.decided = true;
    assert.equal(await pdInterview.send(row.id),'superseded');
    assert.equal(row.interview_delivery,'superseded');
    assert.equal(calls.filter(call=>call.options.method==='POST').length,0);
});
test('an outcome recorded while Discord validates the channel wins the race', async () => {
    global.fetch = async (_, options) => {
        calls.push(options.method);
        row.interview_delivery = 'superseded';
        return Response.json({id:channel,guild_id:guild,type:0});
    };
    assert.equal(await pdInterview.send(row.id),'superseded');
    assert.deepEqual(calls,['GET']);
});
test('parallel API and retry claims send only once', async () => {
    await Promise.all([pdInterview.send(row.id),pdInterview.send(row.id)]);
    assert.equal(claimCount,1);
    assert.equal(calls.filter(call=>call.options.method==='POST').length,1);
    assert.equal(row.interview_delivery,'sent');
});
test('wrong Discord guild blocks send, definite rate limit retry can resume', async () => {
    global.fetch = async () => Response.json({id:channel,guild_id:'123',type:0});
    assert.equal(await pdInterview.send(row.id),'invalid');
    row.interview_delivery='pending';
    global.fetch=async (_, options) => options.method==='GET' ? Response.json({id:channel,guild_id:guild,type:0}) : new Response(null,{status:429,headers:{'retry-after':'120'}});
    assert.equal(await pdInterview.send(row.id),'pending');
    assert.ok(row.retry>Date.now()+110000);
});
test('uncertain POST never blindly resends', async () => {
    global.fetch=async (_, options) => {
        calls.push(options.method);
        if(options.method==='GET') return Response.json({id:channel,guild_id:guild,type:0});
        throw new Error('timed out');
    };
    assert.equal(await pdInterview.send(row.id),'unconfirmed');
    await pdInterview.send(row.id);
    assert.deepEqual(calls,['GET','POST']);
});
test('a committed application responds while Discord is still slow and finishes once', async () => {
    const request = global.fetch;
    let release;
    const paused = new Promise(resolve => { release = resolve; });
    global.fetch = async (...args) => { await paused; return request(...args); };
    assert.equal(await pdInterview.sendAfterApproval(row.id, 10), 'pending');
    assert.equal(row.interview_delivery,'sending');
    await pdInterview.runOnce();
    assert.equal(claimCount,1);
    release();
    await pdInterview.stop();
    assert.equal(row.interview_delivery,'sent');
    assert.equal(calls.filter(c=>c.options.method==='POST').length,1);
});
test('a restart recovers a lost preflight but never replays a lost receipt', async () => {
    row.interview_delivery='sending';
    row.retry=Date.now()-500;
    await pdInterview.runOnce();
    assert.equal(row.interview_delivery,'sent');
    row.interview_delivery='posting';
    row.retry=Date.now()-500;
    await pdInterview.runOnce();
    await pdInterview.runOnce();
    assert.equal(row.interview_delivery,'unconfirmed');
    assert.equal(calls.filter(c=>c.options.method==='POST').length,1);
});
test('an obsolete preflight cannot take over or invalidate the replacement worker', async () => {
    global.fetch = async (_, options) => {
        assert.equal(options.method,'GET');
        row.retry+=45000;
        return Response.json({id:channel,guild_id:guild,type:0});
    };
    await pdInterview.send(row.id);
    assert.equal(row.interview_delivery,'sending');
    assert.ok(row.retry>Date.now()+50000);
});
test('a Discord rate limit at channel lookup is respected before reclaiming', async () => {
    global.fetch = async () => new Response(null,{status:429,headers:{'retry-after':'120.123'}});
    assert.equal(await pdInterview.send(row.id),'pending');
    assert.ok(row.retry>Date.now()+119000 && Number.isSafeInteger(row.retry));
});
test('result notifications require the correct channel receipt and retain Discord retry timing', async () => {
    const {notify}=require('../pd/discord');
    const event={id:'a'.repeat(24),action:'decline',icName:'Test Candidate',discordId:user};
    const resultChannel='1519956243144511558';
    global.fetch=async()=>Response.json({id:'123456789012345678',channel_id:resultChannel});
    await notify(event);
    global.fetch=async()=>Response.json({id:'123456789012345678',channel_id:channel});
    await assert.rejects(notify(event),/receipt/);
    global.fetch=async()=>new Response(null,{status:429,headers:{'retry-after':'120.25'}});
    await assert.rejects(notify(event),{code:'discord_429',retryAfterMs:120250});
});
