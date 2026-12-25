'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require.resolve('../db');
require.cache[db] = { id: db, filename: db, loaded: true, exports: {} };
const book = require('../pd/book');
const { roster, decision } = require('../pd/personnel');
const structure = require('../pd/structure.json');

function workbook() {
    return ['SASP','LSPD','BCSO','Training Sheet','FTD','Chain of Command','VEHICLE AUTHORIZATION',
        'FIRE  RESIGN  REINSTATE','HEATMPUASD','Uniform'].map(name => ({
        name, rows: structure.filter(s => s.department === name)
            .map(s => ({ n: s.row, values: { B: s.rank, D: s.callsign } }))
    }));
}

test('BCSO template labels leave unassigned positions open without altering the workbook', () => {
    const tabs = workbook();
    const labels = ['Team -1', 'team -2', '1.0', '2.0', '10.0'];
    labels.forEach((F, i) => Object.assign(tabs[2].rows[i].values, { F, J: 'Acitve', K: '0' }));
    const original = structuredClone(tabs);
    const slots = roster(book.layout(tabs), [], []).filter(s => s.department === 'BCSO');
    assert.equal(slots.length, 45);
    assert.ok(slots.every(s => s.state === 'available' && s.officer === null));
    assert.deepEqual(tabs, original);
});

test('BCSO label detection leaves incomplete identities, other departments and status holds intact', () => {
    const tabs = workbook();
    const examples = [{ H: '1014' }, { H: 'damaged' }, { I: 'legacy-handle' }, { I: '200000000000000001' },
        { E: 'F' }, { K: '1' }, { F: 'Team -1 Smith' }, { F: '1.5' }];
    examples.forEach((values, i) => Object.assign(tabs[2].rows[i].values, { F: 'Team -1', ...values }));
    tabs[1].rows[0].values.F = '1.0';
    const linked = tabs[2].rows[examples.length].values;
    linked.F = '2.0';
    Object.assign(tabs[2].rows[examples.length + 1].values, { F: '3.0', J: 'Leave' });
    const officers = [{ callsign: linked.D }];
    const slots = roster(book.layout(tabs, officers), officers, []);
    assert.equal(slots.find(s => s.department === 'LSPD').officer.icName, '1.0');
    const bcso = slots.filter(s => s.department === 'BCSO');
    examples.forEach(({ F }, i) => assert.equal(bcso[i].officer.icName, F || 'Team -1'));
    assert.equal(bcso[examples.length].officer.icName, '2.0');
    assert.equal(bcso[examples.length + 1].state, 'reserved');
});

test('a former BCSO label can be appointed and corrected through the original worksheet row', () => {
    const tabs = workbook();
    const values = tabs[2].rows[0].values;
    values.F = 'Team -1';
    const rows = book.layout(tabs);
    const slot = rows.find(s => s.department === 'BCSO');
    const event = decision({ action: 'appoint', actorId: '200000000000000002', rows, officers: [], pending: [],
        cursor: 1015, websiteOnly: true, body: { ...slot, sex: 'F', citizenId: 'WEB_200000000000000001' },
        application: { status: 'approved', discord_id: '200000000000000001', character_name: 'Test Deputy' } });
    book.updateAssignment(tabs, event);
    assert.equal(values.F, 'Test Deputy');
    const corrected = { ...event, action: 'correct', icName: 'Corrected Deputy' };
    book.updateAssignment(tabs, corrected);
    const current = roster(book.layout(tabs, [corrected]), [corrected], []).find(s => s.callsign === slot.callsign);
    assert.equal(current.state, 'occupied');
    assert.equal(current.officer.icName, 'Corrected Deputy');
    assert.equal(current.officer.badge, 1015);
});
