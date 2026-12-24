'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createSheets, configured } = require('../pd/sheets');

const ids = { SASP: 1844339016, LSPD: 102021746, BCSO: 2037936784, history: 1323495180 };
const before = { department: 'LSPD', row: 7, rank: 'Officer', callsign: '270', icName: 'Example One',
    sex: 'F', badge: 1015, discordId: '100000000000000001', strikes: 0 };
const deputy = { department: 'SASP', row: 9, rank: 'Deputy Commissioner', callsign: '101' };
const event = { ...before, id: 'event-1', action: 'appoint', actorId: '100000000000000002',
    createdAt: '2026-12-21T18:30:00.000Z', citizenId: 'PRIVATE', previous: null };

function fixture() {
    const books = new Map(), batches = [];
    function sheet(sheetId, title) {
        const tab = { properties: { title, sheetId }, data: [{ rowData: [] }] };
        books.set(sheetId, tab);
    }
    function rows(id) { return books.get(id).data[0].rowData; }
    function set(id, n, values) {
        const data = rows(id);
        while (data.length < n) data.push({ values: [] });
        data[n - 1] = { values: values.map(entry => typeof entry === 'object' ? entry || {} :
            { userEnteredValue: { stringValue: entry } }) };
    }
    function cell(id, n, col) { return rows(id)[n - 1].values[col]; }
    function read(id, n, col) {
        const value = cell(id, n, col)?.userEnteredValue;
        return value?.stringValue ?? value?.numberValue ?? '';
    }
    for (const key of ['SASP', 'LSPD', 'BCSO']) sheet(ids[key], key);
    sheet(ids.history, ' FIRE / RESIGN / REINSTATE');
    set(ids.SASP, 5, [null, 'RANK', 'NAME', 'CallSign', 'ACTIVE', null, 'Discord ID', 'SEX', 'BADGE']);
    set(ids.SASP, 9, [null, 'Deputy Commissioner', null, null, 'Active']);
    for (const id of [ids.LSPD, ids.BCSO]) {
        set(id, 6, [null, 'RANK', null, 'CALLSIGN', 'SEX', 'NAME', null, 'BADGE NO.', 'DISCORD ID', 'STATUS']);
    }
    set(ids.LSPD, 7, [null, 'Officer', null, '270', 'M', { userEnteredFormat: { textFormat: { bold: true } } },
        null, null, null, 'ACTIVE']);
    set(ids.LSPD, 8, [null, 'Officer', null, '271', 'M', null, null, null, null, 'ACTIVE']);
    set(ids.BCSO, 7, [null, 'Deputy', null, '370', null, null, null, null, null, 'Acitve']);
    set(ids.history, 3, [null, 'Officer Name', 'Badge Number', 'Discord', 'Reason', 'Status', 'Date',
        'Accepting Officer', 'Reinstate', 'Reinstate Date']);
    set(ids.history, 4, [null, 'Retired', '1014', '100000000000000010', null, 'RESIGNED']);
    set(ids.history, 5, [null, null, null, null, null, 'BLACKLISTED']);
    function apply(changes) {
        for (const { addSheet, appendCells, updateCells } of changes) {
            if (addSheet) {
                assert.equal(addSheet.properties.hidden, true);
                sheet(addSheet.properties.sheetId, addSheet.properties.title);
            } else if (appendCells) {
                rows(appendCells.sheetId).push(...structuredClone(appendCells.rows));
            } else {
                const { sheetId, rowIndex, columnIndex } = updateCells.start;
                const target = rows(sheetId)[rowIndex].values;
                const field = updateCells.fields;
                assert.ok(['userEnteredValue', 'note'].includes(field));
                target[columnIndex] ??= {};
                const value = updateCells.rows[0].values[0][field];
                if (value == null) delete target[columnIndex][field];
                else target[columnIndex][field] = structuredClone(value);
            }
        }
    }
    const options = { loseResponse: false };
    const api = createSheets(async (method, body) => {
        if (method === 'metadata') return { sheets: [...books.values()].map(({ properties }) => ({ properties })) };
        if (method === 'grid') {
            return { sheets: body.dataFilters.map(({ gridRange }) => structuredClone(books.get(gridRange.sheetId))) };
        }
        assert.equal(method, 'batchUpdate');
        batches.push(body.requests);
        apply(body.requests);
        if (options.loseResponse) throw new Error('Ambiguous network outcome');
        return {};
    });
    return { ...api, set, cell, read, rows, batches, options };
}

const conflict = { status: 409, code: 'PD_SHEET_CONFLICT' };

test('disabled connector needs explicit service credentials and never falls back to machine credentials', async t => {
    const old = { ...process.env };
    t.after(() => { process.env = old; });
    delete process.env.PD_SHEETS_CREDENTIALS_JSON;
    delete process.env.PD_SHEETS_CREDENTIALS_FILE;
    assert.equal(configured(), false);
    await assert.rejects(require('../pd/sheets').readRoster(), { code: 'PD_SHEET_CONFIG' });
    process.env.PD_SHEETS_CREDENTIALS_JSON = '{"type":"authorized_user"}';
    assert.equal(configured(), false);
    process.env.PD_SHEETS_CREDENTIALS_JSON = JSON.stringify({type:'service_account',
        client_email:'roster@fixture.iam.gserviceaccount.com',private_key:'-----BEGIN PRIVATE KEY-----test'});
    process.env.PD_SHEETS_WORKBOOK_ID = '../non-workbook';
    assert.equal(configured(), false);
    process.env.PD_SHEETS_WORKBOOK_ID = 'fixture_roster_012345';
    assert.equal(configured(), true);
});

test('read dynamic slots, hold incomplete data, retain raw handles and historical badges', async () => {
    const client = fixture();
    client.set(ids.LSPD, 9, [null, 'Officer', null, '272', null, 'Example', null, '1000', 'legacy-handle', 'ACTIVE']);
    client.set(ids.LSPD, 10, [null, 'Officer', null, '273', null, null, null, 'malformed']);
    client.set(ids.BCSO, 8, [null, 'Deputy', null, '371', null, null, null, null, null, 'Acitve', 'FTD']);
    const seats = await client.readRoster();
    assert.equal(seats.length, 7);
    assert.deepEqual(seats.historyBadges, [1014]);
    assert.equal(seats[0].assignedCallsign, true);
    assert.equal(seats[0].callsign, '101');
    assert.equal(seats[3].discordId, 'legacy-handle');
    assert.equal(seats[4].rawBadge, 'malformed');
    assert.equal(seats[4].reserved, true);
    assert.equal(seats[6].reserved, true);
    assert.equal(client.batches.length, 0);
});

test('revalidate 101 globally and never rewrite occupied or formula-backed D9', async () => {
    for (const condition of ['in-use', 'formula', 'explicit']) {
        const c = fixture();
        if (condition === 'in-use') c.set(ids.BCSO, 17, [null, null, null, '101']);
        if (condition === 'formula') c.cell(ids.SASP, 9, 3).userEnteredValue = { formulaValue: '=""' };
        if (condition === 'explicit') c.cell(ids.SASP, 9, 3).userEnteredValue = { stringValue: '102' };
        assert.notEqual((await c.readRoster())[0].callsign, '101');
        await assert.rejects(c.writeEvent({ ...event, ...deputy }), conflict);
        assert.equal(c.batches.length, 0);
    }
});

test('appoint, strike, transfer, then fire keeps static slots, formats and archive and replays safely', async () => {
    const c = fixture();
    await c.writeEvent(event);
    assert.equal(c.read(ids.LSPD, 7, 5), before.icName);
    assert.equal(c.read(ids.LSPD, 7, 7), 1015);
    assert.equal(c.read(ids.LSPD, 7, 8), before.discordId);
    assert.equal(c.read(ids.SASP, 9, 3), '');
    const struck = { ...event, id: 'event-2', action: 'strike', previous: before, strikes: 2, reason: 'Internal only' };
    await c.writeEvent(struck);
    assert.equal((await c.readRoster())[1].strikes, 2);
    assert.doesNotMatch(JSON.stringify(c.batches), /Internal only|PRIVATE/);
    const promoted = { ...struck, ...deputy, id: 'event-3', action: 'transfer', previous: struck };
    await c.writeEvent(promoted);
    assert.equal(c.read(ids.LSPD, 7, 3), '270');
    assert.equal(c.read(ids.LSPD, 7, 5), '');
    assert.equal(c.cell(ids.LSPD, 7, 5).userEnteredFormat.textFormat.bold, true);
    assert.equal(c.read(ids.SASP, 9, 2), before.icName);
    assert.equal(c.read(ids.SASP, 9, 3), '101');
    assert.equal(c.read(ids.SASP, 9, 6), before.discordId);
    assert.equal(c.read(ids.SASP, 9, 7), 'F');
    assert.equal(c.read(ids.SASP, 9, 8), 1015);
    assert.equal((await c.readRoster())[0].strikes, 2);
    const fired = { ...promoted, id: 'event-4', action: 'fire', previous: promoted, reason: '=literal' };
    await c.writeEvent(fired);
    assert.equal(c.read(ids.SASP, 9, 3), '101');
    assert.equal(c.read(ids.SASP, 9, 6), '');
    const roster = await c.readRoster();
    assert.equal(roster[0].reserved, false);
    assert.equal(roster[0].strikes, 0);
    assert.deepEqual(roster.historyBadges, [1014, 1015]);
    assert.equal(c.read(ids.history, 5, 5), 'BLACKLISTED');
    assert.deepEqual(Array.from({ length: 7 }, (_, i) => c.read(ids.history, 6, i + 1)),
        [before.icName, 1015, before.discordId, '=literal', 'FIRED', '2026-12-21', event.actorId]);
    for (const replay of [event, struck, promoted, fired]) assert.equal((await c.writeEvent(replay)).alreadyApplied, true);
    assert.equal(c.batches.length, 4);
    await assert.rejects(c.writeEvent({ ...event, id: 'event-5', discordId: '100000000000000003' }), conflict);
});

test('recheck protected fields and manual edits before committing a batch', async () => {
    for (const [column, data] of [[5, { userEnteredValue: { stringValue: 'New occupant' } }],
        [7, { userEnteredValue: { formulaValue: '=""' } }], [9, { userEnteredValue: { stringValue: 'Suspended' } }],
        [5, { note: 'Reserved manually' }], [3, { userEnteredValue: { stringValue: '271' } }]]) {
        const c = fixture();
        Object.assign(c.cell(ids.LSPD, 7, column), data);
        await assert.rejects(c.writeEvent(event), conflict);
        assert.equal(c.batches.length, 0);
    }
    const c = fixture();
    await c.writeEvent(event);
    c.cell(ids.LSPD, 7, 5).userEnteredValue.stringValue = 'Changed elsewhere';
    await assert.rejects(c.writeEvent({ ...event, id: 'event-2', action: 'fire', previous: before, reason: 'Test' }), conflict);
    assert.equal(c.batches.length, 1);
});

test('link legacy identities only after checking the original handle and numeric badge', async () => {
    const c = fixture();
    c.set(ids.LSPD, 7, [null, 'Officer', null, '270', 'F', before.icName, null, '1015', 'legacy', 'ACTIVE']);
    const link = { ...event, action: 'link', previous: { ...before, discordId: 'legacy' } };
    await assert.rejects(c.writeEvent({ ...link, previous: { ...before, discordId: '' } }), conflict);
    await c.writeEvent(link);
    assert.equal(c.read(ids.LSPD, 7, 8), before.discordId);
    await assert.rejects(c.writeEvent({ ...link, previous: before, id: 'new', discordId: '100000000000000003' }), conflict);
    assert.equal(c.batches.length, 1);
});

test('lost acknowledgment and simultaneous claims do not duplicate appointments', async () => {
    const c = fixture();
    c.options.loseResponse = true;
    await assert.rejects(c.writeEvent(event), /Ambiguous/);
    c.options.loseResponse = false;
    assert.equal((await c.writeEvent(event)).alreadyApplied, true);
    await assert.rejects(c.writeEvent({ ...event, badge: 1017 }), conflict);
    assert.equal(c.batches.length, 1);
    const other = fixture();
    const results = await Promise.allSettled([other.writeEvent(event), other.writeEvent({
        ...event, id: 'new', badge: 1016, discordId: '100000000000000003'
    })]);
    assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected']);
    assert.equal(other.batches.length, 1);
});
