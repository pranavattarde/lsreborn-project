'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const { createWebsiteMdt } = require('../pd/mdt/website');
const manager = { id: '100000000000000001', username: 'Officer One', isPDManagement: true, inGuild: true };
const other = { ...manager, id: '100000000000000002', username: 'Officer Two' };
const integration = !!process.env.LSR_PD_TEST_PORT;
const workspace = 'website';

async function fixture(t, online) {
    const env = process.env;
    if (online) {
        assert.ok(['postgres', 'mysql'].includes(env.LSR_PD_TEST_ENGINE));
        assert.ok(env.LSR_PD_TEST_USER && env.LSR_PD_TEST_PASSWORD && /^\d+$/.test(env.LSR_PD_TEST_PORT));
    }
    Object.assign(env, { NODE_ENV: 'test', DB_ENGINE: online ? env.LSR_PD_TEST_ENGINE : 'mysql',
        DB_USER: online ? env.LSR_PD_TEST_USER : 'disabled', DB_PASSWORD: online ? env.LSR_PD_TEST_PASSWORD : '',
        DB_HOST: '127.0.0.1', DB_PORT: online ? env.LSR_PD_TEST_PORT : '1',
        DB_NAME: 'lsr_pd_test', DB_SOCKET_PATH: '', DB_LOCAL_PLAINTEXT: 'true' });
    const router = createWebsiteMdt();
    if (online) { await router.initialize(); await router.initialize(); }
    const server = express().use(express.json()).use((req, res, next) => {
        req.user = req.get('X-Actor') === 'other' ? other : req.get('X-Actor') === 'admin'
            ? { ...manager, isAdmin: true, isPDManagement: false } : manager;
        next();
    }).use(router).listen(0, '127.0.0.1');
    t.after(async () => {
        server.close();
        await require('../db').end();
    });
    await once(server, 'listening');
    return async (path, expected, body, actor = 'manager', method) => {
        const response = await fetch('http://127.0.0.1:' + server.address().port + path, {
            method: method || (!body ? 'GET' : path.split('/').length === 2 ? 'POST' : 'PATCH'),
            headers: { 'X-Actor': actor, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
        });
        const result = await response.json();
        assert.equal(response.headers.get('cache-control'), 'private, no-store');
        if (expected) assert.equal(response.status, expected, path + ' ' + JSON.stringify(result));
        return { ...result, httpStatus: response.status };
    };
}

test('website MDT requires PD management and advertises all eleven local form types', { skip: integration }, async t => {
    const request = await fixture(t, false);
    await request('/', 403, undefined, 'admin');
    await request('/reports', 403, { workspace, values: {} }, 'admin');
    await request('/constructor', 404);
    const result = await request('/', 200);
    assert.equal(result.mode, 'website');
    assert.equal(result.modules.length, 11);
    for (const spec of result.modules) assert.ok(spec.createFields.length && spec.editFields.length);
});

// Only run with an empty, disposable loopback lsr_pd_test database.
test('website MDT persists all modules, signed revisions, search, archive, links and concurrent saves', {
    skip: !integration && 'Requires dedicated local lsr_pd_test'
}, async t => {
    const request = await fixture(t, true);
    await request('/reports', 400, { workspace, values: {} });
    await request('/reports', 409, { values: {} });
    await request('/reports', 400, { workspace, values: {}, author: 'Spoofed' });
    await request('/reports?q=x&q=y', 400);
    await request('/reports?page=0', 400);
    const create = (path, values, code = 201) => request('/' + path, code, { workspace, values });
    const report = await create('reports', { title: 'Harbour', type: 'Incident Report', content: 'Part A', tag: 'General' });
    assert.equal(report.workspace, workspace);
    await request('/cases/' + report.id, 404);
    await request('/reports/' + report.id + '/history', 403, undefined, 'admin');
    await request('/reports/' + report.id, 400, { workspace, values: { title: 'Fake', content: 'Changed' }, version: '1' });
    const path = '/reports/' + report.id;
    const patch = name => request(path, null, { workspace, values: { title: name, addendum: 'Signed note' }, version: '1' }, 'other');
    const saved = await Promise.all([patch('Dock'), patch('City')]);
    assert.deepEqual(saved.map(item => item.httpStatus).sort(), [200, 409]);
    const detail = await request(path, 200);
    assert.equal(detail.version, '2');
    assert.equal(detail.values.addendum, '');
    assert.ok(detail.details.some(d => d.value === 'Part A'));
    const history = await request(path + '/history', 200);
    assert.equal(history.items.length, 2);
    assert.equal(history.items[0].actorId, other.id);
    assert.equal(history.items[0].operation, 'addendum');
    assert.equal(history.items[0].changes[1].value, 'Signed note');
    assert.equal(history.items[1].actorId, manager.id);
    const citizen = await create('citizens', { citizenid: 'CID123', fullname: 'Test Citizen' });
    await create('citizens', { citizenid: 'cid123', fullname: 'Duplicates' }, 409);
    await create('citizens', { citizenid: 'CID124', fullname: 'Incorrect date', dob: '2025-02-29' }, 400);
    const vehicle = { plate: 'ABC 001', vehicle: 'Test car', owner: 'CID123', status: 'registered', points: '0' };
    await create('vehicles', vehicle);
    await create('vehicles', { ...vehicle, plate: 'ABC001' }, 409);
    await create('vehicles', { ...vehicle, plate: '223355', points: '-1' }, 400);
    await create('weapons', { serial: 'Gun123', model: 'Test model', status: 'registered' });
    await create('charges', { code: '12', label: 'Test code', class: 'misdemeanor', months: '5', fine: '100' });
    await create('sop', { title: 'Procedure 01', category: 'Patrol', content: 'RP instruction' });
    const file = await create('cases', { title: 'Open case', priority: 'low', status: 'open', report_id: report.id });
    await create('warrants', { citizenid: 'CID123', subject: 'Test Citizen', report_id: report.id, expires: '2099-01-01',
        charges: 'Test charges', status: 'active' });
    const bolo = { subject_name: 'Test Citizen', subject_id: 'CID123', type: 'citizen', reportId: report.id };
    const alert = await create('bolos', bolo);
    await create('bolos', bolo, 409);
    await request('/bolos/' + alert.id, 200, { workspace, version: alert.version, values: { status: 'resolved', notes: 'Found' } });
    await create('bolos', bolo);
    const evidence = { title: 'Log', type: 'Photo', case_id: file.id, report_id: report.id, status: 'collected' };
    await create('evidence', { ...evidence, report_id: file.id }, 400);
    await create('evidence', evidence);
    for (let i = 0; i < 25; i++) await create('bulletins', { content: 'Bulletin ' + i });
    assert.equal((await request('/bulletins', 200)).hasMore, true);
    assert.equal((await request('/bulletins?page=2', 200)).items.length, 1);
    assert.equal((await request('/citizens?q=TEST', 200)).items[0].id, citizen.id);
    assert.equal((await request('/citizens?q=%25', 200)).items.length, 0);
    assert.equal((await request('/citizens?q=%23' + citizen.id, 200)).items[0].id, citizen.id);
    const archived = await request(path, 200, { workspace, archived: true, version: detail.version });
    assert.equal(archived.archived, true);
    assert.equal((await request('/reports', 200)).items.length, 0);
    assert.equal((await request('/reports?archived=1', 200)).items[0].id, report.id);
    await create('evidence', evidence, 400);
    const restored = await request(path, 200, { workspace, archived: false, version: archived.version });
    assert.equal(restored.archived, false);
    assert.equal((await request(path + '/history', 200)).items.length, 4);
});
