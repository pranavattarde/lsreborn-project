'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { appFor, connection, read, roster, mdt } = require('../pd/reader');
const config = { PD_READER_HOST: 'db.invalid', PD_READER_USER: 'lsr_pd_reader',
    PD_READER_PASSWORD: 'test-only', PD_READER_SCHEMA: 'test' };
const header = 'Bearer ' + 'x'.repeat(43);
const actor = { id: '100000000000000099', inGuild: true, isPDManagement: true };

test('only the restricted user works, TLS is the default and plaintext requires a deliberate opt-in', () => {
    const db = connection(config);
    assert.equal(db.ssl.rejectUnauthorized, true);
    assert.equal(db.ssl.verifyIdentity, true);
    assert.equal(db.multipleStatements, false);
    assert.equal(db.flags, '-LOCAL_FILES');
    const plaintext = { ...config, PD_READER_ALLOW_PLAINTEXT_READS: 'yes' };
    assert.equal(connection(plaintext).ssl, false);
    assert.throws(() => connection({ ...plaintext, PD_READER_USER: 'root' }));
    assert.throws(() => connection({ ...plaintext, PD_READER_CA: 'pem' }));
});

test('all game routes validate a real server session and disallow mutations', async t => {
    const queries = [];
    const conn = {
        query: async ({ sql }) => queries.push(sql),
        execute: async ({ sql }) => { queries.push(sql); return [[]]; },
        release: () => {}, destroy: () => assert.fail('client was healthy')
    };
    let status = 200, user = actor, attempts = 0;
    const pool = { getConnection: async () => conn };
    const app = appFor(pool, async (url, options) => {
        attempts++;
        assert.equal(url, 'https://lsreborn-backend.onrender.com/api/auth/me');
        assert.equal(options.redirect, 'error');
        assert.deepEqual(options.headers, { Authorization: header });
        return Response.json(user, { status });
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await new Promise(resolve => server.once('listening', resolve));
    const send = (path, method='GET', token=header) => fetch('http://127.0.0.1:' + server.address().port + path,
        { method, headers: { authorization: token, 'x-user-id': actor.id, 'x-pd-management': 'true' } });
    for (const path of ['/mdt', '/mdt/reports', '/mdt/reports/1', '/game-roster']) {
        assert.equal((await send(path, 'GET', '')).status, 401);
        for (const method of ['POST','PATCH','PUT','DELETE']) assert.equal((await send(path,method)).status, 405);
    }
    assert.equal(attempts, 0);
    status = 401;
    assert.equal((await send('/mdt')).status, 401);
    status = 503;
    assert.equal((await send('/game-roster')).status, 503);
    status = 200;
    for (user of [{ ...actor, inGuild:false },{ ...actor, isPDManagement:false, isAdmin:true }, { ...actor, isPDManagement:'true' }]) {
        assert.equal((await send('/mdt')).status, 403);
        assert.equal((await send('/game-roster')).status, 403);
    }
    assert.deepEqual(queries, []);
    user = actor;
    const resp = await send('/mdt');
    assert.equal(resp.status, 200);
    assert.match(resp.headers.get('cache-control'),/no-store/);
    const section = await resp.json();
    assert.equal(section.writable, false);
    assert.equal(section.modules.length, 11);
    assert.ok(section.modules.every(m => !m.createFields && !m.editFields));
    assert.equal((await send('/game-roster')).status, 200);
    assert.equal((await send('/mdt/constructor')).status, 404);
    assert.equal((await send('/mdt/reports?page=0')).status, 400);
    assert.equal((await send('/mdt/reports?q=x&q=y')).status, 400);
    assert.equal((await send('/mdt/reports/1')).status, 404);
    assert.ok(queries.every(sql => /^(SELECT |START TRANSACTION READ ONLY|ROLLBACK)/.test(sql)));
    assert.equal(queries[0], 'START TRANSACTION READ ONLY');
    assert.equal(queries.at(-1), 'ROLLBACK');
});

test('department queries keep restrictions, with no citizen impersonation', async () => {
    const db = { execute: async ({sql},params) => {
        assert.match(sql,/mdt_reports_restrictions/);
        assert.deepEqual(params, ['police', null, 'search term']);
        return [[]];
    }};
    await mdt(db,'reports',undefined,{q:'search term'});
});

test('a matching callsign does not assign a character or leak their IDs', async () => {
    const db = { execute: async ({sql}, params) => {
        if (sql.includes('lsr_pd_roster_officers')) return [[{id:3,department:'LSPD',callsign:'100',divisions:'["FTO"]'}]];
        assert.deepEqual(params, ['police']);
        return [[{icName:'Officer Test',callsign:'100',badge:'1050',job:'police',citizenid:'PRIVATE',license:'SECRET'}]];
    }};
    const snapshot = await roster(db);
    assert.equal(snapshot.positions[0].icName,'');
    assert.deepEqual(snapshot.positions[0].units,['FTO']);
    assert.equal(snapshot.characters[0].callsign,'100');
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE|SECRET/);
});

test('a broken transaction is never released back into the pool', async () => {
    let destroyed = false;
    const db = { getConnection: async () => ({
        query: async ({sql}) => { if(sql === 'ROLLBACK') throw new Error('connection lost'); },
        release: () => assert.fail('pool contamination'), destroy: () => { destroyed = true; }
    })};
    await assert.rejects(read(db,async () => 1),/connection lost/);
    assert.ok(destroyed);
});
