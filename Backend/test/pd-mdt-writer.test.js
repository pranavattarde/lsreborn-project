'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { writeCatalog, writeMdt, permissions } = require('../pd/reader/mdtWriter');
const { modules } = require('../pd/mdt/catalog');
const store = require('../pd/mdt/store');

const actorId = '111111111111111111';
const report = { title: 'Patrol', type: 'Incident Report', tag: 'Incident', content: 'Traffic & transit' };
const incident = { title: 'Case', status: 'open', priority: 'high', summary: 'Summary' };
const evidence = { title: 'Print', type: 'Physical', serial: '001', location: 'Locker', notes: 'Item' };
const bolo = { type: 'vehicle', subject_name: 'Truck', subject_id: 'AB123', reportId: '1', notes: 'Note' };
const create = (conn, key, values) => writeMdt(conn, { key, id: null, actorId, body: { values } });

// Exercise real catalog, validation, scoped SQL and serialization. No database,
// credentials or network access. Only result sets are simulated.
function fixture(rows = {}) {
    const calls = [];
    return {
        calls, rows,
        writes: () => calls.filter(c => !c.sql.startsWith('SELECT ')),
        async execute({ sql }, params) {
            calls.push({ sql, params });
            if (sql.includes('FROM mdt_tags ')) return [[{ name: 'Incident' }]];
            if (sql.startsWith('INSERT INTO ')) return [{ insertId: 1 }];
            if (sql.startsWith('UPDATE ')) return [{ affectedRows: 1 }];
            if (sql.includes('mdt_reports_restrictions')) {
                assert.deepEqual(params.slice(1, 3), ['police', null]);
            }
            const key = Object.keys(modules).find(k => sql.includes(' FROM ' + modules[k].from + ' WHERE '));
            return [key && rows[key] ? [rows[key]] : []];
        }
    };
}

async function edit(conn, key, values) {
    const row = conn.rows[key];
    const { version } = await store.detail(conn, modules[key], row);
    return writeMdt(conn, { key, actorId, id: String(row.id), body: { values, version } });
}

test('write catalog offers live report tags, supported operations and installed column lengths', async () => {
    const db = fixture();
    const sections = await writeCatalog(db);
    assert.match(db.calls[0].sql, /type='report' AND job_type IN \('leo','all'\)/);
    assert.deepEqual(sections.filter(m => m.createFields).map(m => m.key),
        ['reports', 'cases', 'bolos', 'evidence', 'bulletins']);
    assert.deepEqual(sections.filter(m => m.editFields).map(m => m.key),
        ['reports', 'cases', 'bolos', 'citizens', 'vehicles', 'evidence', 'bulletins']);
    const field = (key, name) => sections.find(m => m.key === key).createFields.find(f => f.key === name);
    assert.deepEqual(field('reports', 'tag').options, ['Incident']);
    assert.equal(field('cases', 'title').maxLength, 100);
    assert.deepEqual(['title', 'type', 'serial', 'location'].map(k => field('evidence', k).maxLength),
        [100, 50, 100, 100]);
});

test('invalid forms, forged authors, markup, stale tags and read-only actions cannot write', async () => {
    const db = fixture();
    const valid = { key: 'bulletins', actorId, body: { values: { content: 'Test' } } };
    for (const [patch, status] of [
        [{ actorId: 123 }, 403], [{ key: 'constructor' }, 404], [{ key: 'sop' }, 403],
        [{ key: 'citizens' }, 403], [{ id: '' }, 404], [{ id: '1' }, 409],
        [{ body: { ...valid.body, actorId } }, 400], [{ body: { ...valid.body, version: '1' } }, 400]
    ]) await assert.rejects(writeMdt(db, { ...valid, ...patch }), { status });
    for (const change of [{ author: 'OFFICER' }, { content: '<script>alert(1)</script>' },
        { content: '\ud800' }, { tag: 'EMS' }, { title: null }]) {
        await assert.rejects(create(db, 'reports', { ...report, ...change }), { code: 'invalid' });
    }
    await assert.rejects(create(db, 'cases', { ...incident, title: 'x'.repeat(101) }), { code: 'invalid' });
    assert.deepEqual(db.writes(), []);
});

test('report creation identifies the Discord actor only in the audit and inserts restriction and tag', async () => {
    const db = fixture({ reports: { id: 1, title: 'Patrol' } });
    const result = await create(db, 'reports', report);
    const [insert, restriction, tag, audit] = db.writes();
    assert.equal(result.id, '1');
    assert.match(result.version, /^[a-f0-9]{64}$/);
    assert.equal(JSON.parse(insert.params[2]), '<p>Traffic &amp; transit</p>');
    assert.equal(insert.params[3], JSON.parse(insert.params[2]));
    assert.deepEqual(insert.params.slice(4), ['WEB_PD', 'PD Management (Web)']);
    assert.match(restriction.sql, /mdt_reports_restrictions.*'jobtype','leo'/);
    assert.deepEqual(tag.params, [1, 'Incident']);
    assert.match(audit.sql, /INSERT INTO mdt_audit_logs/);
    assert.deepEqual(audit.params.slice(0, 5), ['WEB_PD', 'PD Management (Web)', 'web_create', 'reports', '1']);
    assert.equal(JSON.parse(audit.params[5]).discordId, actorId);
    assert.ok(!JSON.stringify([insert, restriction, tag, result]).includes(actorId));
});

test('signed addenda preserve JSON BLOB narratives and reject unknown or lossy formats', async () => {
    const content = '<p>First <b>statement</b> 🚓</p>';
    const original = { id: 1, contentplaintext: content, contentyjs: Buffer.from(JSON.stringify(content)) };
    const values = { title: 'Updated', addendum: 'Follow up & review' };
    const db = fixture({ reports: original });
    await edit(db, 'reports', values);
    const [change, audit] = db.writes();
    assert.match(db.calls.find(c => c.sql.includes('FROM mdt_reports d')).sql, /FOR UPDATE$/);
    assert.equal(JSON.parse(change.params[1]), change.params[2]);
    assert.ok(change.params[2].startsWith(content + '<p>Addendum · PD Management (Web)'));
    assert.ok(change.params[2].endsWith('<br>Follow up &amp; review</p>'));
    assert.equal(audit.params[2], 'web_update');
    for (const blob of [Buffer.from(content), Buffer.from('"changed"'), Buffer.from('{}'), Buffer.from([34, 255, 34])]) {
        const denied = fixture({ reports: { ...original, contentyjs: blob,
            contentplaintext: blob.length === 3 ? '\ufffd' : content } });
        await assert.rejects(edit(denied, 'reports', values), { code: 'native_editor' });
        assert.deepEqual(denied.writes(), []);
    }
});

test('writes respect scope on linked and target records, stale edits and the profile name limit', async () => {
    const db = fixture({ citizens: { id: 'PLAYER1', fullname: 'x'.repeat(51) } });
    await assert.rejects(create(db, 'evidence', { ...evidence, case_id: '2' }), { status: 404 });
    assert.deepEqual(db.calls[0].params, ['2', 'police']);
    await assert.rejects(create(db, 'evidence', { ...evidence, report_id: '1' }), { status: 404 });
    await assert.rejects(create(db, 'bolos', bolo), { status: 404 });
    const update = { actorId, id: '1', key: 'reports', body: { values: { title: 'Revised', addendum: '' },
        version: 'a'.repeat(64) } };
    await assert.rejects(writeMdt(db, update), { status: 404 });
    db.rows.reports = { id: 1, title: 'Changed on server' };
    await assert.rejects(writeMdt(db, update), { code: 'conflict' });
    await assert.rejects(edit(db, 'citizens', { notes: 'Details' }), { status: 400 });
    assert.deepEqual(db.writes(), []);
});

test('supported operations use exactly the declared additional column grants', async () => {
    const db = fixture(Object.fromEntries(Object.keys(modules).map(key => [key, { id: 1, content: 'Note' }])));
    db.rows.citizens = { id: 'PLAYER1', fullname: 'Officer' };
    db.rows.reports.contentplaintext = 'Existing';
    db.rows.reports.contentyjs = Buffer.from('"Existing"');
    for (const [key, values] of Object.entries({ reports: report, cases: incident, bolos: bolo,
        evidence: { ...evidence, case_id: '1', report_id: '1' }, bulletins: { content: 'Briefing' } })) {
        await create(db, key, values);
    }
    for (const [key, values] of Object.entries({ reports: { title: 'Title', addendum: 'Text' },
        cases: incident, bolos: { notes: 'Details', status: 'resolved' }, evidence,
        citizens: { notes: 'New' }, vehicles: { information: 'New' }, bulletins: { content: 'New' } })) {
        await edit(db, key, values);
    }
    db.rows.citizens.profile_id = 2;
    await edit(db, 'citizens', { notes: 'Revised' });
    const observed = { mdt_tags: { select: 'name type job_type' } };
    for (const { sql } of db.writes()) {
        const insert = sql.match(/^INSERT INTO (\w+) \(([^)]+)\)/);
        const [, table, columns] = insert || sql.match(/^UPDATE (\w+) SET (.*?) WHERE /);
        const operation = insert ? 'insert' : 'update';
        const fields = insert ? columns.replaceAll('\x60', '').split(',') :
            [...columns.matchAll(/(?:^|,)(\w+)=/g)].map(match => match[1]);
        observed[table] ??= {};
        observed[table][operation] = [...new Set([...(observed[table][operation] || []), ...fields])];
    }
    for (const [table, grants] of Object.entries(observed)) {
        for (const [type, fields] of Object.entries(grants)) {
            if (Array.isArray(fields)) observed[table][type] = fields.join(' ');
        }
    }
    assert.deepEqual(observed, permissions);
});

test('audit failure propagates to the transaction owner without a success response', async () => {
    const db = fixture();
    const execute = db.execute;
    db.execute = async (statement, params) => {
        if (statement.sql.includes('mdt_audit_logs')) throw new Error('audit unavailable');
        return execute(statement, params);
    };
    await assert.rejects(create(db, 'bulletins', { content: 'Briefing' }), /audit unavailable/);
    assert.equal(db.writes().length, 1);
});
