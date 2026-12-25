'use strict';

// The caller owns the transaction, authorization, audit and delivery receipt.
const store = require('../mdt/store');
const structure = require('../structure.json');
const conflict = message => new store.MdtError(409, 'conflict', message);
const changed = () => conflict('The FiveM assignment changed. Refresh the roster before continuing.');
const text = value => String(value ?? '').trim();
const nameKey = name => text(name).normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
const badgeNumber = value => Number.isSafeInteger(value) && value > 0 && value <= 99999999;
const label = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .\/-]*$/u;
const fields = ['revision', 'icName', 'badge', 'status', 'units', 'reason'];

async function query(conn, sql, args) {
    try { return await store.query(conn, sql, args); }
    catch {
        throw new store.MdtError(503, 'unavailable', 'FiveM could not save the roster. Please retry.');
    }
}

// Lock in the same order for direct edits and deliveries. The game omits SASP
// 101, so resolve only the requested positions and never create missing rows.
async function lockRoster(conn) {
    return query(conn,
        'SELECT o.id, d.name AS department, o.callsign, o.officer_name AS icName, o.rank_name AS rankName, ' +
        'o.badge, o.status, o.divisions, o.revision FROM lsr_pd_roster_officers o ' +
        'JOIN lsr_pd_roster_departments d ON d.id=o.department_id ORDER BY o.id FOR UPDATE');
}

function position(rows, ref, byId = false) {
    const key = byId ? rows.find(r => r.id === ref) : ref;
    const slot = key && structure.find(s => s.department === key.department && s.callsign === key.callsign);
    if (!slot || (!byId && slot.rank !== key.rank))
        throw conflict('Check the FiveM department, callsign and rank mapping.');
    const found = rows.filter(r => r.department === slot.department && r.callsign === slot.callsign);
    if (found.length !== 1) throw conflict('This position is missing or duplicated in FiveM.');
    const row = found[0];
    if (!Number.isInteger(row.revision) || row.revision < 1 || row.revision >= 0xffffffff) throw changed();
    const rank = text(row.rankName) || slot.rank;
    if (rank.length > 48 || /[<>\p{C}]/u.test(rank)) throw conflict('Check the rank in FiveM.');
    return { ...row, rank };
}

function identity(icName, badge) {
    if (typeof icName !== 'string' || icName.length > 72 || !/\p{L}/u.test(icName) ||
        /[^\p{L}\p{M}\p{N} .’'-]/u.test(icName))
        throw store.invalid('Enter a character name of up to 72 characters.');
    if (!badgeNumber(badge)) throw store.invalid('Enter a valid numeric badge of up to eight digits.');
    return { icName: icName.trim(), badge: String(badge) };
}

function checkUnique(rows, person, dst, src) {
    const key = nameKey(person.icName);
    if (rows.some(r => r.id !== dst.id && r.id !== src?.id &&
        (nameKey(r.icName) === key || Number(r.badge) === Number(person.badge))))
        throw conflict('Another FiveM position already has this name or badge.');
}

function duty(status, units) {
    if (typeof status !== 'string' || status.length > 12 || /\p{C}/u.test(status) ||
        (status && !label.test(status.trim())))
        throw store.invalid('Use a plain status of up to 12 characters.');
    if (!Array.isArray(units) || units.length > 32 ||
        units.some(u => typeof u !== 'string' || u.length > 32 || !label.test(u.trim()) || /\p{C}/u.test(u)))
        throw store.invalid('Use plain division names of up to 32 characters.');
    const trimmed = units.map(u => u.trim());
    const divisions = JSON.stringify(trimmed);
    if (divisions.length > 512 || new Set(trimmed.map(nameKey)).size !== trimmed.length)
        throw store.invalid('Remove duplicate divisions or shorten the list.');
    return { status: status.trim() || 'Active', divisions };
}

async function save(conn, row, person, details) {
    const values = person
        ? [person.icName, row.rank, person.badge, details.status, details.divisions]
        : ['', '', '', '', '[]'];
    const result = await query(conn,
        'UPDATE lsr_pd_roster_officers SET officer_name=?, rank_name=?, badge=?, status=?, divisions=?, ' +
        'revision=revision+1 WHERE id=? AND revision=?', [...values, row.id, row.revision]);
    if (result.affectedRows !== 1) throw changed();
}

async function editSlot(conn, { slotId, body, actorId, managed, reservedBadges } = {}) {
    if (typeof actorId !== 'string' || !/^\d{17,20}$/.test(actorId))
        throw new store.MdtError(403, 'denied', 'PD management role required.');
    if (typeof managed !== 'boolean' || !Array.isArray(reservedBadges) || !reservedBadges.every(badgeNumber))
        throw store.invalid('Verify the website badge reservations before saving.');
    if (!['number', 'string'].includes(typeof slotId) || !/^[1-9]\d{0,9}$/.test(String(slotId)) ||
        !body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !fields.includes(k)) ||
        !Number.isInteger(body.revision) || typeof body.icName !== 'string' || typeof body.badge !== 'string' ||
        typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 500 ||
        /[<>\p{C}]/u.test(body.reason)) throw store.invalid('Check the position and provide a reason of 3–500 characters.');
    const rows = await lockRoster(conn);
    const row = position(rows, Number(slotId), true);
    if (row.revision !== body.revision) throw changed();
    const details = duty(body.status, body.units);
    const clear = !body.icName.trim() && !body.badge.trim();
    if (managed && (clear || body.icName.trim() !== row.icName || body.badge !== row.badge))
        throw conflict('Use Management to change or release a linked officer.');
    if (clear) {
        if (body.status || body.units.length) throw store.invalid('Clear the status and divisions to release this position.');
        await save(conn, row);
        return { message: 'FiveM position cleared.' };
    }
    if (!/^[1-9]\d{0,7}$/.test(body.badge)) throw store.invalid('Enter a numeric badge without leading zeros.');
    const person = identity(body.icName, Number(body.badge));
    if (text(row.badge)) {
        if (row.badge !== person.badge) throw conflict('An existing permanent badge cannot be changed.');
    } else {
        if (Number(person.badge) < 1015) throw store.invalid('New badges start at 1015.');
        if (reservedBadges.includes(Number(person.badge))) throw conflict('The website has reserved this badge.');
    }
    checkUnique(rows, person, row);
    await save(conn, row, person, details);
    return { message: 'FiveM position saved.' };
}

const vacant = row => !text(row.icName) && !text(row.badge);
const matches = (row, person) => row.icName === person.icName && row.badge === person.badge;

async function applyEvent(conn, event) {
    const action = event?.action;
    if (action === 'strike' || action === 'overturn') return { message: 'Discipline is recorded on the website.' };
    if (!['appoint', 'link', 'correct', 'transfer', 'fire'].includes(action))
        throw store.invalid('Unsupported roster change.');
    const person = identity(event.icName, event.badge);
    const rows = await lockRoster(conn);
    const dst = position(rows, event);
    const done = { message: 'FiveM roster synchronized.' };
    if (action === 'appoint' || action === 'link') {
        checkUnique(rows, person, dst);
        if (matches(dst, person)) return done;
        if (!vacant(dst)) throw changed();
        if (event.badge < 1015 && event.rehire !== true)
            throw store.invalid('New badges start at 1015. Verify the existing badge before reinstatement.');
        await save(conn, dst, person, { status: 'Active', divisions: '[]' });
        return done;
    }
    const src = position(rows, event.previous);
    const before = identity(event.previous.icName, event.previous.badge);
    if (before.badge !== person.badge) throw changed();
    if (action === 'transfer' ? src.id === dst.id : src.id !== dst.id) throw changed();
    checkUnique(rows, person, dst, src);
    if (action === 'fire') {
        if (before.icName !== person.icName) throw changed();
        if (vacant(src)) return done;
        if (!matches(src, before)) throw changed();
        await save(conn, src);
    } else if (action === 'correct') {
        if (matches(src, person)) return done;
        if (!matches(src, before)) throw changed();
        await save(conn, src, person, src);
    } else {
        if (vacant(src) && matches(dst, person)) return done;
        if (!matches(src, before) || !vacant(dst)) throw changed();
        await save(conn, src);
        await save(conn, dst, person, src.department === dst.department ? src : { status: 'Active', divisions: '[]' });
    }
    return done;
}

module.exports = { editSlot, applyEvent };
