const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const { randomKey } = require('../auth/sessions');

test('500 community members on one network can sign in and log out independently', { timeout: 90_000 }, async t => {
    const origin = 'https://community.example.test';
    Object.assign(process.env, {
        NODE_ENV: 'production', RENDER: 'true',
        BACKEND_URL: 'https://api.example.test', FRONTEND_URL: origin,
        FRONTEND_ORIGINS: '', DISCORD_CLIENT_ID: '1', DISCORD_CLIENT_SECRET: 'fixture',
        ACTIVE_GUILD_ID: '2', STAFF_ROLE_ID: '3', MASTER_ADMIN_ID: '',
        DISCORD_BOT_TOKEN: '', ACTIVE_BOT_TOKEN: '',
    });
    // This test runs in its own Node test process. No database or external HTTP.
    const dbPath = require.resolve('../db');
    require.cache[dbPath] = {
        id: dbPath, filename: dbPath, loaded: true,
        exports: { end: async () => {}, query: async () => { throw new Error('Unexpected SQL'); } },
    };
    const client = global.fetch.bind(global);
    let simulatedCalls = 0;
    t.mock.method(global, 'fetch', async (endpoint, options) => {
        assert.equal(new URL(endpoint).origin, 'https://discord.com');
        simulatedCalls++;
        await new Promise(resolve => setImmediate(resolve));
        if (endpoint.endsWith('/oauth2/token')) {
            return Response.json({ access_token: options.body.get('code'), expires_in: 7200 });
        }
        const id = options.headers.Authorization.split(' ')[1];
        if (endpoint.endsWith('/users/@me')) return Response.json({ id, username: 'Player ' + id });
        assert.ok(endpoint.endsWith('/users/@me/guilds/2/member'));
        return Response.json({ user: { id }, roles: Number(id) % 17 === 0 ? ['3', id] : [id] });
    });

    const { app, stop } = require('../server');
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
        server.close();
        server.closeAllConnections();
        await stop();
    });
    const api = 'http://127.0.0.1:' + server.address().port + '/api/auth/';
    let requests = 0;
    async function request(path, expected, { headers, ...options } = {}) {
        requests++;
        const response = await client(api + path, {
            redirect: 'manual', headers: { Origin: origin, ...headers }, ...options,
        }).catch(error => { throw error.cause || error; });
        assert.equal(response.status, expected, path.split('?')[0] + ' returned ' + response.status);
        assert.equal(response.headers.get('access-control-allow-origin'), origin);
        return response;
    }
    async function identify({ id, token }, revoked = false) {
        const response = await request('me', revoked ? 401 : 200, {
            headers: { Authorization: 'Bearer ' + token },
        });
        const profile = await response.json();
        if (revoked) return;
        assert.equal(profile.id, id);
        assert.equal(profile.username, 'Player ' + id);
        assert.equal(profile.roles.at(-1), id);
        assert.equal(profile.isStaff, Number(id) % 17 === 0);
        assert.equal(profile.isAdmin, false);
        assert.match(response.headers.get('ratelimit'), /limit=300, remaining=29[89]/);
    }
    const durations = [];
    async function login(id) {
        const start = performance.now();
        const verifier = randomKey();
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        const initiate = await request('discord?' + new URLSearchParams({ origin, challenge }), 302);
        const state = new URL(initiate.headers.get('location')).searchParams.get('state');
        const cookie = initiate.headers.get('set-cookie').split(';')[0];
        await initiate.text();
        const callback = await request('discord/callback?' + new URLSearchParams({ state, code: id }), 302, {
            headers: { cookie },
        });
        const ticket = new URLSearchParams(new URL(callback.headers.get('location')).hash.slice(1)).get('ticket');
        await callback.text();
        assert.ok(ticket);
        const exchange = await request('exchange', 200, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ticket, verifier }),
        });
        const { token } = await exchange.json();
        const member = { id, token };
        await identify(member);
        durations.push(performance.now() - start);
        return member;
    }
    // Bound in-flight sockets so this also runs on Windows hosts with a short
    // accept backlog. All 500 sessions remain active before anyone logs out.
    async function waves(items, action) {
        const results = [];
        for (let i = 0; i < items.length; i += 50) {
            results.push(...await Promise.all(items.slice(i, i + 50).map(action)));
        }
        return results;
    }
    const start = performance.now();
    const members = await waves(Array.from({ length: 500 }, (_, i) => String(1000 + i)), login);
    const loginMs = performance.now() - start;
    assert.equal(new Set(members.map(member => member.token)).size, 500);
    assert.equal(simulatedCalls, 1500);
    const leaving = members.filter((_, index) => index % 5 === 3);
    await waves(leaving, ({ token }) => request('logout', 204, {
        method: 'POST', headers: { Authorization: 'Bearer ' + token },
    }));
    await waves(members, member => identify(member, leaving.includes(member)));
    const elapsedMs = performance.now() - start;
    durations.sort((a, b) => a - b);
    t.diagnostic(`Loopback only, mocked Discord, offline DB. 500 active sessions (50 parallel sign-ins per wave) in ${Math.round(loginMs)} ms, ` +
        `p95 ${Math.round(durations[474])} ms. 100 revoked, 400 retained. ${requests} HTTP calls in ${Math.round(elapsedMs)} ms.`);
});
