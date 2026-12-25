'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { writeFileSync, unlinkSync } = require('node:fs');
const { join } = require('node:path');
const { createConnector, parseConnection, startConnector } = require('../mdt-connector.cjs');

const actorId = '100000000000000001';
const env = {
    PD_BRIDGE_SECRET: 'x'.repeat(48), PD_MDT_ACTORS_JSON: JSON.stringify({ [actorId]: 'TEST1' }),
    PD_MDT_JOBS_JSON: '["testjob"]', PD_MDT_DB_HOST: '127.0.0.1',
    PD_MDT_DB_USER: 'testmdt', PD_MDT_DB_PASSWORD: 'unused', PD_MDT_DB_NAME: 'testgame'
};
const connection = 'server=localhost;port=3308;user id=testmdt;password=unused==;database=testgame;charset=utf8mb4;';
const job = overrides => ({
    id: randomUUID().replaceAll('-', ''), actorId, method: 'GET', module: null, recordId: null,
    query: {}, expiresAt: Date.now() + 15000, ...overrides
});
const bulletin = () => job({ module: 'bulletins', method: 'POST', body: { values: { content: 'Test notice' } } });

// Exercise the actual router and SQL adapter over loopback, without a database or external HTTP.
async function fixture(t, overrides = {}, options = {}) {
    const state = { results: [], commits: 0, rollbacks: 0, queries: [], resultStatus: 200, actorJob: 'testjob' };
    let item, entry;
    async function fetchBridge(url, init) {
        assert.equal(init.method, 'POST');
        assert.equal(init.redirect, 'error');
        assert.equal(init.headers.Authorization, 'Bearer ' + env.PD_BRIDGE_SECRET);
        const root = 'https://lsreborn-backend.onrender.com/api/pd/bridge/mdt/';
        if (url === root + 'pull') {
            assert.equal(init.body, '{}');
            return Response.json({ item });
        }
        assert.equal(url, root + 'result');
        const result = JSON.parse(init.body);
        assert.equal(result.id, item.id);
        state.results.push(result);
        return new Response(null, { status: state.resultStatus });
    }
    function makePool(config) {
        state.config = config;
        const conn = {
            async execute({sql}, args) {
                state.queries.push({sql, args});
                if (sql.includes('FROM players WHERE citizenid=')) {
                    return [[{ citizenid: args[0], fullname: 'Test Actor', job: state.actorJob }]];
                }
                if (sql.startsWith('INSERT INTO mdt_bulletins')) {
                    entry = { id: 1, content: args[0] };
                    return [{ insertId: 1 }];
                }
                if (sql.startsWith('UPDATE mdt_bulletins')) entry.content = args[0];
                if (sql.startsWith('INSERT INTO mdt_audit_logs')) state.audit = args;
                if (sql.includes('FROM mdt_bulletins')) return [entry ? [entry] : []];
                if (sql.includes('FROM mdt_reports_warrants')) return [[]];
                return [{}];
            },
            async beginTransaction() {},
            async commit() { state.commits++; },
            async rollback() { state.rollbacks++; },
            release() {}
        };
        return { async getConnection() { return conn; }, async end() {} };
    }
    const connector = await createConnector({ ...env, ...overrides }, { fetchBridge, makePool, ...options });
    t.after(connector.close);
    state.origin = connector.origin;
    state.run = async input => {
        item = input;
        const before = state.results.length;
        await connector.poll();
        return state.results[before];
    };
    return state;
}

test('local files accept one semicolon configuration and never expose rejected values', async t => {
    const raw = 'set mysql_connection_string "' + connection + '"';
    const parsed = parseConnection(raw);
    assert.equal(parsed.PD_MDT_DB_USER, 'testmdt');
    assert.equal(parsed.PD_MDT_DB_PASSWORD, 'unused==');
    for (const suffix of ['user=other', 'multipleStatements=true', '\nset another "line"']) {
        assert.throws(() => parseConnection(connection + suffix), { message: 'Invalid local MDT database configuration.' });
    }
    const file = join(__dirname, randomUUID() + '.tmp');
    writeFileSync(file, raw, { flag: 'wx' });
    t.after(() => unlinkSync(file));
    const state = await fixture(t, { PD_MDT_CONNECTION_FILE: file, PD_MDT_DB_PASSWORD: undefined });
    assert.equal((await state.run(job())).status, 200);
    assert.equal(state.config.host, '127.0.0.1');
    assert.equal(state.config.port, 3308);
    assert.equal(state.config.multipleStatements, false);
    writeFileSync(file, connection.replace('testmdt', 'root'));
    await assert.rejects(createConnector({ ...env, PD_MDT_CONNECTION_FILE: file }), /Invalid local/);
});

test('requires local settings, mapped actors, jobs, and explicit opt-in to an existing game account', async t => {
    for (const change of [
        { PD_BRIDGE_SECRET: 'x'.repeat(31) }, { PD_MDT_DB_HOST: 'db.example' }, { PD_MDT_DB_SOCKET: '/tmp/mysql' },
        { PD_MDT_DB_USER: ' Root ' }, { PD_MDT_ACTORS_JSON: '{}' }, { PD_MDT_JOBS_JSON: '[]' }, { LSR_USE_SERVER_DB: '1' }
    ]) await assert.rejects(createConnector({ ...env, ...change }));
    const connectionString = connection.replace('testmdt', 'root');
    await assert.rejects(createConnector(env, { connectionString }));
    await assert.rejects(createConnector({ ...env, LSR_USE_SERVER_DB: '1' }, {
        connectionString: connectionString.replace('localhost', 'db.example')
    }));
    const state = await fixture(t, { LSR_USE_SERVER_DB: '1' }, { connectionString });
    assert.equal((await state.run(job())).status, 200);
    assert.equal(state.config.user, 'root');
});

test('ephemeral loopback listener rejects actor spoofing and preserves job authorization and search', async t => {
    const state = await fixture(t);
    assert.match(state.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const probe = await fetch(state.origin, {
        headers: { 'X-MDT-Actor': actorId, Authorization: 'Bearer ' + env.PD_BRIDGE_SECRET }
    });
    assert.equal(probe.status, 401);
    assert.equal(await state.run(null), undefined);
    assert.equal((await state.run(job({ actorId: '100000000000000002' }))).status, 403);
    assert.equal((await state.run(bulletin())).status, 403);
    assert.equal(state.queries.length, 0);
    const root = await state.run(job());
    assert.equal(root.data.modules.length, 11);
    assert.equal(root.data.writable, false);
    assert.deepEqual(state.queries[0].args, ['TEST1']);
    const q = 'a&b#c=1?';
    const list = await state.run(job({ module: 'bulletins', query: { q, page: '2' } }));
    assert.equal(list.data.page, 2);
    assert.deepEqual(state.queries.at(-1).args, [q]);
    assert.equal((await state.run(job({ module: 'warrants', recordId: '42:TEST1' }))).status, 404);
    assert.equal(state.queries.at(-1).args[0], '42:TEST1');
    state.actorJob = 'otherjob';
    assert.equal((await state.run(job())).status, 403);
});

test('invalid or expired jobs cannot select a host, route, command or arbitrary SQL', async t => {
    const state = await fixture(t);
    assert.equal(await state.run(job({ expiresAt: Date.now() - 1000 })), undefined);
    await assert.rejects(state.run(job({ id: 'not-an-id' })), /Invalid MDT job/);
    for (const change of [
        { module: 'constructor' }, { module: 'https://example.org' }, { module: 'reports', recordId: '..' },
        { module: 'reports', recordId: '../other' }, { module: 'reports', recordId: 'a\\b' },
        { method: 'DELETE' }, { method: 'POST', module: 'bulletins', body: { values: {}, sql: 'x' } },
        { actorId: 'bad' }, { query: { path: '/reports' } }, { query: { page: 0 } },
        { path: '/other' }, { command: 'x' }, { sql: 'x' }, { host: 'example.org' }
    ]) assert.equal((await state.run(job(change))).status, 400);
    assert.equal(state.queries.length, 0);
});

test('writes use the existing transaction, audit, version conflict and no replay after late or failed results', async t => {
    const state = await fixture(t, { PD_MDT_WRITES: 'true' });
    const request = bulletin();
    state.resultStatus = 410;
    const created = await state.run(request);
    assert.equal(created.status, 201);
    assert.equal(state.audit[0], 'TEST1');
    assert.equal(JSON.parse(state.audit.at(-1)).discordId, actorId);
    assert.equal(await state.run(request), undefined);
    assert.equal(state.commits, 1);
    state.resultStatus = 200;
    const edit = { module: 'bulletins', recordId: created.data.id, method: 'PATCH',
        body: { version: created.data.version, values: { content: 'Updated' } } };
    assert.equal((await state.run(job(edit))).data.values.content, 'Updated');
    assert.equal((await state.run(job(edit))).status, 409);
    assert.equal(state.rollbacks, 1);
    state.resultStatus = 503;
    const lost = bulletin();
    await assert.rejects(state.run(lost), /bridge unavailable/);
    assert.equal(await state.run(lost), undefined);
    assert.equal(state.commits, 3);
});

test('the exported cleanup waits for an in-flight poll to finish', async () => {
    const pending = Promise.withResolvers();
    let calls = 0;
    const stop = await startConnector(env, { fetchBridge: () => { calls++; return pending.promise; } });
    const done = stop();
    pending.resolve(Response.json({ item: null }));
    await done;
    assert.equal(calls, 1);
});
