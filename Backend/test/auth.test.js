const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const cookieParser = require('cookie-parser');
const { createSessions, randomKey } = require('../auth/sessions');
const { getAllowedOrigins, parseOrigin } = require('../origins');
const { isAuthenticated } = require('../middleware/auth');

const challenge = verifier => createHash('sha256').update(verifier).digest('base64url');

test('only current Discord membership grants the exact allowlist role, independently of whitelist and staff', async t => {
    const { loadUser } = require('../auth/discord');
    const keys = ['MASTER_ADMIN_ID','ALLOWLISTED_ROLE_ID','WHITELISTED_ROLE_ID','STAFF_ROLE_ID','LSR_ADMIN_ROLE_ID','PD_HIGH_COMMAND_ROLE_ID'];
    for (const key of keys) {
        const old = process.env[key];
        delete process.env[key];
        t.after(() => { if (old == null) delete process.env[key]; else process.env[key] = old; });
    }
    const member = { profile: { id: '33454', username: 'Test' }, accessToken: 'test' };
    let roles = ['1322673719000305744'];
    t.mock.method(global, 'fetch', async () => roles ? Response.json({ roles }) : new Response(null, {status:404}));
    const eligible = await loadUser(member);
    assert.equal(eligible.isAllowlisted, true);
    assert.equal(eligible.isWhitelisted, false);
    assert.equal(eligible.isStaff || eligible.isAdmin || eligible.isPDLead || eligible.isEMSLead, false);
    roles = ['1322673719000305745'];
    assert.equal((await loadUser(member)).isAllowlisted, false);
    roles = ['1322674155107127458'];
    const whitelisted = await loadUser(member);
    assert.equal(whitelisted.isAllowlisted, false);
    assert.equal(whitelisted.isWhitelisted, true);
    roles = null;
    const departed = await loadUser(member);
    assert.equal(departed.inGuild || departed.isAllowlisted, false);
    process.env.MASTER_ADMIN_ID = member.profile.id;
    assert.equal((await loadUser(member)).isAllowlisted, false);
    assert.equal((await loadUser(member)).isPDManagement, false);
    roles = ['1323071939476066344'];
    assert.equal((await loadUser(member)).isPDManagement, false);
    roles = ['1333342119569522729'];
    assert.equal((await loadUser(member)).isPDManagement, true);
    process.env.PD_HIGH_COMMAND_ROLE_ID = '4455';
    assert.equal((await loadUser(member)).isPDManagement, false);
    roles = ['4455'];
    assert.equal((await loadUser(member)).isPDManagement, true);
});

test('private concurrency signal needs two distinct current members with recent activity', async () => {
    let now = 100000;
    const reports = [];
    const store = createSessions({
        clock: () => now, refresh: async s => s.profile,
        onConcurrent: (...values) => reports.push(values)
    });
    function signIn(id, inGuild = true) {
        const verifier = randomKey();
        const ticket = store.issue({ profile: { id, inGuild, roles: [] }, expiresAt: now + 500000 }, challenge(verifier));
        return store.exchange(ticket, verifier);
    }
    const a = signIn('1'), otherTab = signIn('1'), outsider = signIn('3', false);
    await Promise.all([a, otherTab, outsider].map(store.userFor));
    store.revoke(otherTab);
    now += 61000;
    const b = signIn('2');
    await store.userFor(b);
    assert.equal(reports.length, 0);
    await store.userFor(a);
    await store.userFor(b);
    assert.deepEqual(reports, [[]]);
    store.revoke(a);
    now += 61000;
    await store.userFor(b);
    assert.deepEqual(reports, [[]]);
});

test('allowlisted frontend origins are exact, normalized and protocol restricted', () => {
    assert.equal(parseOrigin('https://example.test/'), 'https://example.test');
    assert.equal(parseOrigin('http://localhost:5173'), 'http://localhost:5173');
    for (const value of ['http://example.test', 'https://example.test/path', '*', 'https://user@example.test']) {
        assert.equal(parseOrigin(value), null);
    }
});

test('parallel Discord logins and logout stay independent with the database offline', async t => {
    const previous = { ...process.env };
    t.after(() => { process.env = previous; });
    Object.assign(process.env, {
        NODE_ENV: 'production', BACKEND_URL: 'https://api.example.test/',
        FRONTEND_URL: 'https://app.example.test/', FRONTEND_ORIGINS: ' https://second.example.test, *',
        DISCORD_CLIENT_ID: '11', DISCORD_CLIENT_SECRET: 'fixture', ACTIVE_GUILD_ID: '22',
        STAFF_ROLE_ID: '33', MASTER_ADMIN_ID: '', ACTIVE_BOT_TOKEN: '',
        DISCORD_BOT_TOKEN: '', JWT_SECRET: '',
    });
    assert.deepEqual(getAllowedOrigins(), ['https://app.example.test', 'https://second.example.test']);
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/auth', require('../routes/auth'));
    app.get('/member', isAuthenticated, (req, res) => res.json(req.user));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const client = global.fetch.bind(global);
    const url = 'http://127.0.0.1:' + server.address().port;
    let offline = false;
    let calls = 0;
    // All external HTTP is replaced. Only the localhost Express fixture is contacted.
    t.mock.method(global, 'fetch', async (endpoint, options) => {
        calls++;
        assert.equal(new URL(endpoint).origin, 'https://discord.com');
        if (endpoint.endsWith('/oauth2/token')) {
            return Response.json({ access_token: options.body.get('code'), expires_in: 7200 });
        }
        const id = options.headers.Authorization.split(' ')[1];
        if (endpoint.endsWith('/users/@me')) return Response.json({ id, username: 'User ' + id });
        if (offline) return Response.json({}, { status: 503 });
        if (id === '103') return Response.json({}, { status: 404 });
        return Response.json({ roles: id === '101' ? ['33'] : [] });
    });

    async function start(origin) {
        const verifier = randomKey();
        const params = new URLSearchParams({ origin, challenge: challenge(verifier) });
        const res = await client(url + '/api/auth/discord?' + params, { redirect: 'manual' });
        assert.equal(res.status, 302);
        const location = new URL(res.headers.get('location'));
        assert.equal(location.searchParams.get('redirect_uri'), 'https://api.example.test/api/auth/discord/callback');
        const cookie = res.headers.get('set-cookie');
        assert.match(cookie, /HttpOnly/);
        assert.match(cookie, /Secure/);
        assert.match(cookie, /SameSite=Lax/);
        return { state: location.searchParams.get('state'), cookie: cookie.split(';')[0], verifier, origin };
    }
    async function callback(flow, code) {
        const params = new URLSearchParams({ state: flow.state, code });
        const res = await client(url + '/api/auth/discord/callback?' + params, {
            headers: { cookie: flow.cookie }, redirect: 'manual',
        });
        assert.equal(res.status, 302);
        return new URL(res.headers.get('location'));
    }
    const exchange = (ticket, verifier) => client(url + '/api/auth/exchange', {
        headers: { 'Content-Type': 'application/json' }, method: 'POST', body: JSON.stringify({ ticket, verifier }),
    });
    const as = (token, path = '/api/auth/me', method = 'GET') => client(url + path, {
        method, headers: { Authorization: 'Bearer ' + token },
    });

    const [a, b] = await Promise.all(getAllowedOrigins().map(start));
    assert.notEqual(a.state, b.state);
    const mismatch = await callback({ ...a, cookie: b.cookie }, '101');
    assert.equal(mismatch.searchParams.get('login'), 'expired');
    assert.equal(calls, 0);
    const logins = await Promise.all([callback(a, '101'), callback(b, '102')]);
    const tokens = await Promise.all(logins.map(async (location, index) => {
        const flow = [a, b][index];
        assert.equal(location.origin, flow.origin);
        assert.equal(location.search, '');
        const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket');
        assert.ok(ticket);
        assert.equal((await exchange(ticket, randomKey())).status, 401);
        const response = await exchange(ticket, flow.verifier);
        assert.equal(response.status, 200);
        assert.match(response.headers.get('cache-control'), /no-store/);
        assert.equal((await exchange(ticket, flow.verifier)).status, 401);
        return (await response.json()).token;
    }));
    assert.notEqual(...tokens);
    offline = true;
    assert.equal((await as(tokens[0])).status, 503);
    offline = false;
    const users = await Promise.all(tokens.map(async token => (await as(token)).json()));
    assert.deepEqual(users.map(user => [user.id, user.isStaff]), [['101', true], ['102', false]]);
    assert.ok(users.every(user => !('accessToken' in user)));
    assert.equal((await as(tokens[0], '/api/auth/logout', 'POST')).status, 204);
    assert.equal((await as(tokens[0])).status, 401);
    assert.equal((await as(tokens[1], '/member')).status, 200);

    const visitor = await start(a.origin);
    const visitorLogin = await callback(visitor, '103');
    const visitorTicket = new URLSearchParams(visitorLogin.hash.slice(1)).get('ticket');
    const { token } = await (await exchange(visitorTicket, visitor.verifier)).json();
    assert.equal((await (await as(token)).json()).inGuild, false);
    assert.equal((await as(token, '/member')).status, 403);
});

test('tickets expire, session capacity protects active logins and access expires', async () => {
    let now = 0;
    const store = createSessions({ clock: () => now, limit: 1, refresh: async () => ({ roles: [] }) });
    const verifier = randomKey();
    const issue = () => store.issue({ expiresAt: 120_000 }, challenge(verifier));
    const ticket = issue();
    now = 90_000;
    assert.equal(store.exchange(ticket, verifier), null);
    const token = store.exchange(issue(), verifier);
    assert.throws(() => store.exchange(issue(), verifier), /capacity/);
    assert.ok(await store.userFor(token));
    now = 120_000;
    assert.equal(await store.userFor(token), null);
});

test('concurrent requests share one role refresh and cannot mutate session permissions', async () => {
    let now = 0;
    let count = 0;
    const store = createSessions({
        clock: () => now,
        refresh: async () => ({ roles: ++count === 1 ? ['1'] : [] }),
    });
    const verifier = randomKey();
    const token = store.exchange(store.issue({ expiresAt: 60_000 }, challenge(verifier)), verifier);
    const users = await Promise.all(Array.from({ length: 25 }, () => store.userFor(token)));
    assert.equal(count, 1);
    users[0].roles.push('2');
    assert.deepEqual((await store.userFor(token)).roles, ['1']);
    now = 30_000;
    assert.deepEqual((await store.userFor(token)).roles, []);
    assert.equal(count, 2);
});

test('logout during verification discards the pending identity', async () => {
    const store = createSessions({ refresh: async () => ({ roles: [] }) });
    const verifier = randomKey();
    const token = store.exchange(store.issue({ expiresAt: Date.now() + 60_000 }, challenge(verifier)), verifier);
    const pending = store.userFor(token);
    store.revoke(token);
    assert.equal(await pending, null);
});
