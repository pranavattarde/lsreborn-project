const test = require('node:test');
const assert = require('node:assert/strict');
const { checkBot, decisionChannel } = require('../discordReadiness');

test('bot readiness is read only and only restores a confirmed LSR destination', async t => {
    const previous = { ...process.env };
    t.after(() => { process.env = previous; });
    const guild = '1322660458888695818';
    Object.assign(process.env, {
        ACTIVE_GUILD_ID: guild, TARGET_CHANNEL_ID: '', LOG_CHANNEL_ID: '',
        ACTIVE_BOT_TOKEN: 'fixture', WHITELISTED_ROLE_ID: '123'
    });
    let targetGuild = 'other', status = 200;
    const calls = [];
    t.mock.method(global, 'fetch', async (url, opts) => {
        calls.push([opts.method, new URL(url).origin, opts.redirect]);
        if (status !== 200) return new Response('private diagnostic', { status });
        return Response.json(url.endsWith('/roles') ? [{ id: '123' }] :
            { id: '1411033400541708339', guild_id: targetGuild, type: 0 });
    });
    assert.equal(await checkBot(), 'decision channel mismatch');
    assert.equal(decisionChannel(), undefined);
    targetGuild = guild;
    assert.equal(await checkBot(), 'guild roles and decision channel readable');
    assert.equal(decisionChannel(), '1411033400541708339');
    status = 401;
    assert.equal(await checkBot(), 'guild roles unavailable (401)');
    assert.equal(decisionChannel(), undefined);
    assert.deepEqual(calls, Array(5).fill(['GET', 'https://discord.com', 'error']));
});
