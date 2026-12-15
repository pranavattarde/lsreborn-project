const test = require('node:test');
const assert = require('node:assert/strict');

// Stand-in for the postgres adapter. No credentials or database needed.
const db = { isPostgres: true };
const dbPath = require.resolve('../db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };

function fixture(t, options = {}) {
    const original = process.env;
    process.env = {
        LSR_ROLE_WORKER: 'true', ACTIVE_BOT_TOKEN: 'fixture-token', ACTIVE_GUILD_ID: '9',
        APPLICATION_ROLE_ID: '11', PREMIUM_APPLICANT_ROLE_ID: '12', WAITING_FOR_APPROVAL_ROLE_ID: '13',
        WHITELISTED_ROLE_ID: '14', COOLDOWN_ROLE_ID: '15', TARGET_CHANNEL_ID: '16', LSR_ADMIN_ROLE_ID: '17'
    };
    db.isPostgres = true;
    delete require.cache[require.resolve('../roleWorker')];
    const worker = require('../roleWorker');
    t.after(async () => { await worker.stop(); process.env = original; });
    const data = {
        app: { id: 401, status: 'pending', notified: 0, quiz: false, ...options.app },
        user: { expired: false, cooling: false, original_applicant_role_id: null, ...options.user },
        roles: new Set(options.roles || []), events: [], calls: [], messages: [], queries: [],
        acquired: true, queryError: null, refusal: null
    };
    t.mock.method(console, 'warn', (...args) => {
        assert.doesNotMatch(args.join(' '), /fixture-token/);
    });
    async function query(sql, args = []) {
        const statement = sql.replace(/\s+/g, ' ').trim();
        data.queries.push(statement);
        assert.equal((statement.match(/\?/g) || []).length, args.length);
        if (statement.startsWith('SELECT discord_id FROM (')) {
            assert.match(statement, /NOT EXISTS .*newer.id>a.id/);
            assert.match(statement, /a.notified IN \(0,2\)/);
            return [[{ discord_id: '99' }]];
        }
        if (statement.includes('pg_try_advisory_xact_lock')) return [[{ acquired: data.acquired }]];
        if (statement.includes('FROM discord_users WHERE discord_id')) {
            assert.match(statement, /FOR UPDATE SKIP LOCKED/);
            return [data.user ? [{ ...data.user }] : []];
        }
        if (statement.includes('FROM applications WHERE discordId')) {
            assert.match(statement, /ORDER BY id DESC LIMIT 1 FOR UPDATE NOWAIT/);
            if (data.queryError) throw data.queryError;
            return [data.app ? [{ ...data.app }] : []];
        }
        if (statement.startsWith('UPDATE discord_users SET original_applicant_role_id')) {
            data.user.original_applicant_role_id = args[0];
        } else if (statement.startsWith('UPDATE discord_users SET cooldown_expiry=NULL')) {
            data.user.expired = false;
            if (!args[0]) data.user.original_applicant_role_id = null;
        } else if (statement.startsWith('UPDATE applications SET notified=?')) {
            const [next, appId, discordId, status, previous] = args;
            assert.deepEqual([appId, discordId, status, previous], [data.app.id, '99', data.app.status, data.app.notified]);
            data.app.notified = next;
        } else if (statement.startsWith('UPDATE applications SET notified=2')) {
            assert.equal(data.app.notified, 1);
            data.app.notified = 2;
        } else if (statement.startsWith('UPDATE quiz_attempts SET granted')) {
            data.quizGranted = true;
        } else {
            throw new Error('Unexpected SQL');
        }
        return [{ affectedRows: 1 }];
    }
    db.query = query;
    db.getConnection = async () => ({
        query, beginTransaction: async () => data.events.push('begin'),
        commit: async () => data.events.push('commit'),
        rollback: async () => data.events.push('rollback'),
        release: () => data.events.push('release')
    });
    t.mock.method(global, 'fetch', async (url, opts) => {
        const { pathname } = new URL(url);
        data.calls.push(opts.method + ' ' + pathname);
        assert.equal(opts.headers.Authorization, 'Bot fixture-token');
        assert.equal(opts.redirect, 'error');
        assert.ok(opts.signal);
        if (opts.method === 'POST') {
            assert.equal(pathname, '/api/v10/channels/16/messages');
            assert.equal(data.app.notified, 1);
            assert.equal(data.events.at(-1), 'release');
            data.messages.push(JSON.parse(opts.body));
        }
        if (data.refusal?.method === opts.method) {
            if (data.refusal.timeout) throw new Error('fixture-token');
            return new Response(null, { status: data.refusal.status, headers: { 'retry-after': '20' } });
        }
        if (opts.method === 'GET') {
            assert.equal(pathname, '/api/v10/guilds/9/members/99');
            return Response.json({ user: { id: '99' }, roles: [...data.roles] });
        }
        if (opts.method === 'PUT' || opts.method === 'DELETE') {
            assert.match(pathname, /^\/api\/v10\/guilds\/9\/members\/99\/roles\/1[12345]$/);
            const role = pathname.split('/').at(-1);
            if (opts.method === 'PUT') data.roles.add(role);
            else data.roles.delete(role);
        }
        return new Response(null, { status: 204 });
    });
    return { ...worker, data };
}

test('worker requires explicit opt-in, PostgreSQL, bot credential and distinct nonprivileged roles', async t => {
    const { data, runOnce } = fixture(t);
    delete process.env.LSR_ROLE_WORKER;
    await runOnce();
    process.env.LSR_ROLE_WORKER = 'true';
    db.isPostgres = false;
    await runOnce();
    db.isPostgres = true;
    process.env.ACTIVE_BOT_TOKEN = '';
    await runOnce();
    process.env.ACTIVE_BOT_TOKEN = 'fixture-token';
    process.env.WHITELISTED_ROLE_ID = '17';
    await runOnce();
    process.env.WHITELISTED_ROLE_ID = '13';
    await runOnce();
    process.env.WHITELISTED_ROLE_ID = '1330603132094386238';
    await runOnce();
    assert.equal(data.queries.length, 0);
    assert.equal(data.calls.length, 0);
});

test('start is idempotent, overlapping polls share work, and stop drains then disables the timer', async t => {
    const { start, stop, runOnce, data } = fixture(t);
    const timer = { unref() {} };
    const schedule = t.mock.method(global, 'setInterval', () => timer);
    const clear = t.mock.method(global, 'clearInterval', () => {});
    start();
    start();
    assert.equal(schedule.mock.callCount(), 1);
    const poll = runOnce();
    assert.equal(runOnce(), poll);
    await stop();
    assert.equal(clear.mock.calls[0].arguments[0], timer);
    const queries = data.queries.length;
    await runOnce();
    assert.equal(data.queries.length, queries);
});

test('pending applications persist the original premium role before removing applicant roles', async t => {
    const { data, runOnce } = fixture(t, { roles: ['11','12','18'] });
    await runOnce();
    assert.equal(data.user.original_applicant_role_id, '12');
    assert.equal(data.app.notified, 0);
    assert.deepEqual([...data.roles], ['11','12','18']);
    assert.deepEqual(data.events, ['begin','commit','release']);
    await runOnce();
    assert.deepEqual([...data.roles], ['18','13']);
    assert.equal(data.user.original_applicant_role_id, '12');
    assert.equal(data.app.notified, 1);
    assert.deepEqual(data.messages, []);
});

test('locked, already claimed, or superseded applications cause no role changes', async t => {
    const { data, runOnce } = fixture(t);
    data.acquired = false;
    await runOnce();
    data.acquired = true;
    data.queryError = Object.assign(new Error('locked'), { code: '55P03' });
    await runOnce();
    assert.ok(data.events.includes('rollback'));
    data.queryError = null;
    data.app = { id: 402, status: 'approved', notified: 1 };
    await runOnce();
    data.app = null;
    await runOnce();
    assert.deepEqual(data.calls, []);
});

test('written decisions retry failed roles, claim before send and never repost completed messages', async t => {
    const { data, runOnce } = fixture(t, { app: { status: 'approved' }, roles: ['13'] });
    data.refusal = { method: 'PUT', status: 403 };
    await runOnce();
    assert.equal(data.app.notified, 0);
    assert.equal(data.messages.length, 0);
    data.refusal = null;
    await runOnce();
    await runOnce();
    assert.deepEqual([...data.roles], ['14']);
    assert.deepEqual(data.messages, [{
        content: 'Whitelist application approved for <@99>.',
        nonce: 'lsr-401-approved', enforce_nonce: true, allowed_mentions: { parse: [] }
    }]);
});

test('quiz role retry marks the attempt granted without another score announcement', async t => {
    const { data, runOnce } = fixture(t, { app: { status: 'approved', quiz: true } });
    await runOnce();
    assert.equal(data.quizGranted, true);
    assert.equal(data.app.notified, 1);
    assert.deepEqual([...data.roles], ['14']);
    assert.equal(data.messages.length, 0);
});

test('a missing optional cooldown role does not block a newer approval or erase saved expiry', async t => {
    const { data, runOnce } = fixture(t, { user: { expired: true }, app: { status: 'approved' } });
    delete process.env.COOLDOWN_ROLE_ID;
    await runOnce();
    assert.equal(data.user.expired, true);
    assert.equal(data.app.notified, 1);
    assert.deepEqual([...data.roles], ['14']);
});

test('rejected decision respects the existing cooldown and restores only the original allowed role at expiry', async t => {
    const { data, runOnce } = fixture(t, {
        app: { status: 'rejected' }, user: { cooling: true, original_applicant_role_id: '12' }, roles: ['13','18']
    });
    await runOnce();
    assert.deepEqual([...data.roles], ['18','15']);
    assert.equal(data.queries.some(sql => sql.startsWith('UPDATE discord_users')), false);
    data.user.cooling = false;
    data.user.expired = true;
    await runOnce();
    assert.deepEqual([...data.roles], ['18','12']);
    assert.equal(data.user.original_applicant_role_id, null);
    assert.equal(data.messages.length, 1);
});

test('cooldown expiry never restores unrelated roles or supersedes newer applications', async t => {
    const { data, runOnce } = fixture(t, { user: { expired: true, original_applicant_role_id: '17' }, roles: ['15'] });
    data.app = null;
    await runOnce();
    assert.equal(data.user.expired, false);
    assert.deepEqual([...data.roles], []);
    data.user = { expired: true, original_applicant_role_id: '12' };
    data.app = { id: 402, status: 'pending', notified: 1 };
    data.roles = new Set(['13','15']);
    await runOnce();
    assert.deepEqual([...data.roles], ['13']);
    assert.equal(data.user.original_applicant_role_id, '12');
});

test('missing channel and explicit message refusal retry only the announcement, never reapply roles', async t => {
    const { data, runOnce } = fixture(t, { app: { status: 'approved' } });
    delete process.env.TARGET_CHANNEL_ID;
    await runOnce();
    assert.equal(data.app.notified, 2);
    assert.equal(data.messages.length, 0);
    const roleCalls = data.calls.length;
    process.env.TARGET_CHANNEL_ID = '16';
    data.refusal = { method: 'POST', status: 403 };
    await runOnce();
    assert.equal(data.app.notified, 2);
    data.refusal = null;
    await runOnce();
    assert.equal(data.app.notified, 1);
    assert.equal(data.calls.length, roleCalls + 2);
    assert.equal(data.messages[0].nonce, data.messages[1].nonce);
});

test('ambiguous message timeout remains claimed and never triggers a second send', async t => {
    const { data, runOnce } = fixture(t, { app: { status: 'approved' } });
    data.refusal = { method: 'POST', timeout: true };
    await runOnce();
    await runOnce();
    assert.equal(data.messages.length, 1);
    assert.equal(data.app.notified, 1);
});

test('Discord rate limits pause the worker before the next database poll', async t => {
    const { data, runOnce } = fixture(t);
    data.refusal = { method: 'GET', status: 429 };
    await runOnce();
    const queries = data.queries.length;
    await runOnce();
    assert.equal(data.queries.length, queries);
    assert.equal(data.app.notified, 0);
});
