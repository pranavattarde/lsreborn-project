'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MdtError } = require('../pd/mdt/store');
const { editSlot, applyEvent } = require('../pd/reader/rosterWriter');
const structure = require('../pd/structure.json');
const { decision } = require('../pd/personnel');
const slot = sign => structure.find(s => s.callsign === sign);
const actorId = '200000000000000001';
const body = { revision: 1, icName: "Zoë O'Neil", badge: '1015', status: 'Leave',
    units: ['Air Support', 'FTO-1', 'Team A/B'], reason: 'Reviewed assignment' };
const clear = { icName: '', badge: '', status: '', units: [] };
const failure = status => err => err instanceof MdtError && err.status === status;

// Mirror the native columns and model rollback in the caller. Fail if the writer
// attempts transaction control, unlocks early or changes any position metadata.
function fixture() {
    const rows = structure.filter(s => s.callsign !== '101').map(({ department, callsign }, i) => ({
        id: i + 1, department, callsign, icName: '', rankName: '', badge: '', status: '', divisions: '[]', revision: 1
    }));
    const at = sign => rows.find(r => r.callsign === sign);
    const options = { failAt: 0 };
    const history = [];
    async function transaction(work) {
        const pending = structuredClone(rows);
        let locked = false, writes = 0;
        const conn = { execute: async ({ sql, timeout }, args) => {
            assert.equal(timeout, 7000);
            history.push(sql);
            if (sql.startsWith('SELECT ')) {
                assert.match(sql, /FROM lsr_pd_roster_officers o JOIN lsr_pd_roster_departments d ON d.id=o.department_id ORDER BY o.id FOR UPDATE$/);
                assert.doesNotMatch(sql, /\bWHERE\b|\bLIMIT\b/);
                locked = true;
                return [structuredClone(pending)];
            }
            assert.equal(locked, true);
            assert.match(sql, /^UPDATE lsr_pd_roster_officers SET officer_name=\?, rank_name=\?, badge=\?, status=\?, divisions=\?, revision=revision\+1 WHERE id=\? AND revision=\?$/);
            const [icName, rankName, badge, status, divisions, id, revision] = args;
            const row = pending.find(r => r.id === id && r.revision === revision);
            if (!row || ++writes === options.failAt) return [{ affectedRows: 0 }];
            Object.assign(row, { icName, rankName, badge, status, divisions, revision: revision + 1 });
            return [{ affectedRows: 1 }];
        } };
        const result = await work(conn);
        rows.splice(0, rows.length, ...pending);
        return result;
    }
    const edit = (sign, values = {}, args = {}) => transaction(conn => editSlot(conn, {
        slotId: at(sign).id, actorId, managed: false, reservedBadges: [], body: { ...body, ...values }, ...args
    }));
    const apply = event => transaction(conn => applyEvent(conn, event));
    return { rows, at, options, edit, apply, history };
}

test('manual assignment, correction and release retain physical columns and use the current revision', async () => {
    const { rows, at, edit } = fixture();
    assert.equal(rows.length, 94);
    const original = structuredClone(at('270'));
    assert.ok((await edit('270')).message);
    assert.deepEqual(at('270'), { ...original, icName: body.icName, rankName: 'Officer', badge: '1015',
        status: 'Leave', divisions: JSON.stringify(body.units), revision: 2 });
    await assert.rejects(edit('270', { icName: 'Stale' }), failure(409));
    await edit('270', { revision: 2, icName: 'New Name' });
    assert.equal(at('270').icName, 'New Name');
    await edit('270', { revision: 3, ...clear });
    assert.deepEqual(at('270'), { ...original, revision: 4 });
    at('270').rankName = 'Patrol Officer';
    await edit('270', { revision: 4, status: '' });
    assert.equal(at('270').rankName, 'Patrol Officer');
    assert.equal(at('270').status, 'Active');
});

test('manual edits reject malformed or oversized fields, untrusted flags and incomplete clear requests', async () => {
    const { edit, history } = fixture();
    for (const values of [
        { revision: '1' }, { reason: 'x' }, { reason: 'z'.repeat(501) }, { reason: 'bad\nreason' },
        { icName: 'x'.repeat(73) }, { icName: '' }, { icName: '<html>' }, { icName: '123' },
        { badge: 1015 }, { badge: '1014' }, { badge: '100000000' }, { badge: '01015' }, { badge: '' },
        { status: 'x'.repeat(13) }, { status: '<bad>' }, { units: null }, { units: [null] },
        { units: ['HR', 'hr'] }, { units: ['!'] }, { units: ['x'.repeat(33)] },
        { units: Array.from({length: 20}, (_, i) => 'x'.repeat(29) + i) },
        { rank: 'Captain' }, { managed: false }, { icName: '', badge: '' }
    ]) await assert.rejects(edit('270', values), failure(400));
    for (const args of [{ managed: 0 }, { reservedBadges: ['1015'] }, { slotId: '1 OR 1=1' }, { slotId: [1] }])
        await assert.rejects(edit('270', {}, args), failure(400));
    await assert.rejects(edit('270', {}, { actorId: null }), failure(403));
    assert.ok(history.every(sql => sql.startsWith('SELECT ')));
});

test('manual edits protect permanent badges, reserved badges and identities managed by the website', async () => {
    const { edit, at } = fixture();
    await assert.rejects(edit('270', {}, { reservedBadges: [1015] }), failure(409));
    await edit('270');
    await assert.rejects(edit('271', { icName: 'Another Name' }), failure(409));
    await assert.rejects(edit('271', { icName: "ZOË  O'NEIL", badge: '1016' }), failure(409));
    await assert.rejects(edit('270', { revision: 2, badge: '1016' }), failure(409));
    const managed = { managed: true, reservedBadges: [1015] };
    await assert.rejects(edit('270', { revision: 2, icName: 'Changed Name' }, managed), failure(409));
    await assert.rejects(edit('270', { revision: 2, ...clear }, managed), failure(409));
    await edit('270', { revision: 2, status: 'Active', units: ['FTD'] }, managed);
    assert.equal(at('270').divisions, '["FTD"]');
    at('270').badge = '1003';
    await edit('270', { revision: 3, badge: '1003' }, { managed: true, reservedBadges: [1003] });
    assert.equal(at('270').badge, '1003');
});

const appointment = decision({ action: 'appoint', actorId, officers: [], pending: [], rows: structure, cursor: 1015,
    application: { status: 'approved', id: 1, discord_id: '200000000000000002', character_name: body.icName },
    body: { ...slot('270'), sex: 'F', citizenId: 'TEST1' } });
const change = (action, previous, sign, extra = {}) =>
    ({ ...appointment, ...slot(sign), icName: previous.icName, action, previous, ...extra });

test('only a verified returning officer can bring a lower badge to an empty slot', async () => {
    for (const action of ['appoint', 'link']) {
        const { apply, at } = fixture();
        const event = { ...appointment, action, badge: 1014 };
        await assert.rejects(apply(event), failure(400));
        await assert.rejects(apply({ ...event, rehire: 'true' }), failure(400));
        await apply({ ...event, rehire: true });
        assert.equal(at('270').badge, '1014');
        await apply(event);
        assert.equal(at('270').revision, 2);
        await apply(change('transfer', event, '271', { badge: 1014 }));
        assert.equal(at('271').badge, '1014');
    }
});

test('event retries do not increment revisions or reset native duty details', async () => {
    const { at, apply, edit } = fixture();
    const repeat = async e => {
        assert.ok((await apply(e)).message);
        const version = at(e.callsign).revision;
        await apply(e);
        assert.equal(at(e.callsign).revision, version);
    };
    await repeat(appointment);
    await edit('270', { revision: 2 }, { managed: true });
    await repeat({ ...appointment, action: 'link' });
    const corrected = change('correct', appointment, '270', { icName: 'Corrected Name' });
    await repeat(corrected);
    assert.equal(at('270').icName, corrected.icName);
    const promoted = change('transfer', corrected, '260');
    await repeat(promoted);
    assert.equal(at('270').badge, '');
    assert.equal(at('270').divisions, '[]');
    assert.equal(at('260').rankName, 'Senior Officer');
    assert.equal(at('260').status, 'Leave');
    assert.equal(at('260').divisions, JSON.stringify(body.units));
    const moved = change('transfer', promoted, '370', { icName: 'Renamed Deputy' });
    await repeat(moved);
    assert.equal(at('370').status, 'Active');
    assert.equal(at('370').divisions, '[]');
    assert.equal(at('370').icName, 'Renamed Deputy');
    const released = change('fire', moved, '370');
    await repeat(released);
    assert.equal(at('370').rankName, '');
    assert.equal(at('370').icName, '');
    assert.equal(at('370').status, '');
});

test('missing, mismatched, reassigned and occupied positions fail without overwriting an officer', async () => {
    const { apply, edit, rows, at } = fixture();
    await apply({ ...appointment, action: 'link' });
    await edit('271', { icName: 'Different Officer', badge: '1016' });
    const snapshot = structuredClone(rows);
    for (const event of [
        { ...appointment, ...slot('101') }, { ...appointment, rank: 'Captain' }, { ...appointment, department: 'BCSO' },
        { ...appointment, ...slot('272') }, { ...appointment, icName: 'Different Officer' },
        change('transfer', appointment, '271'), change('transfer', appointment, '270'),
        change('transfer', { ...appointment, icName: 'Wrong' }, '272'),
        change('correct', { ...appointment, badge: 1020 }, '270', { icName: 'Changed' }),
        change('fire', appointment, '271'), change('fire', { ...appointment, icName: 'Wrong' }, '270')
    ]) await assert.rejects(apply(event), failure(409));
    assert.deepEqual(rows, snapshot);
    at('272').badge = '1066';
    await assert.rejects(apply({ ...appointment, ...slot('272'), badge: 1066, icName: 'Unverified' }), failure(409));
    at('270').icName = 'Different Name';
    await assert.rejects(apply(change('fire', appointment, '270')), failure(409));
    rows.push({ ...at('270'), id: 101 });
    await assert.rejects(edit('270', { revision: 2 }), failure(409));
});

test('a stale second transfer write aborts the caller transaction and SQL errors stay private', async () => {
    const { apply, options, rows } = fixture();
    await apply(appointment);
    const before = structuredClone(rows);
    options.failAt = 2;
    await assert.rejects(apply(change('transfer', appointment, '271')), failure(409));
    assert.deepEqual(rows, before);
    const broken = { execute: async () => { throw Error('Private data'); } };
    await assert.rejects(applyEvent(broken, appointment), e => failure(503)(e) && !e.message.includes('Private'));
});

test('discipline remains on the website and cannot touch FiveM columns', async () => {
    const { apply, history } = fixture();
    for (const action of ['strike', 'overturn']) await apply({ ...appointment, action });
    await assert.rejects(apply({ ...appointment, action: 'delete' }), failure(400));
    assert.deepEqual(history, []);
});
