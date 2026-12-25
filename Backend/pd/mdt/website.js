'use strict';

// An independent, shared PD management workspace. No player rows, credentials,
// FiveM jobs, Discord posts or outbox entries are read or written here.
const express = require('express');
const { catalog } = require('./catalog');
const { validate, missing, invalid, conflict, MdtError } = require('./store');
const {workspace,table} = require('../workspace');
const records=table('mdt_records'), revisions=table('mdt_revisions'), orderIndex=table('mdt_sort');
const size = 24;
const text = (key, label, maxLength, required = false) =>
    ({ key, label, maxLength, required, type: maxLength > 255 ? 'textarea' : 'text' });
const choice = (key, label, options) => ({ key, label, type: 'select', options, required: true });
const date = (key, label, required = false) => ({ key, label, required, type: 'date', maxLength: 10 });
const status = (...options) => choice('status', 'Status', options);
const notes = text('notes', 'Notes', 4000);
const citizen = text('citizenid', 'Citizen ID', 50, true);
const report = text('report_id', 'Report ID', 10, true);
const title = text('title', 'Title', 120, true);
const integer = (key, label) => ({ ...text(key, label, 9, true), type: 'number' });
const game = Object.fromEntries(catalog(['General', 'Patrol', 'Traffic', 'Investigation', 'Arrest', 'Evidence'])
    .map(module => [module.key, module]));

// Use the same form contract as the game adapter, including signed addenda.
// These extra web-only fields and actions never change game permissions.
const specs = {
    reports: {
        create: game.reports.createFields, edit: game.reports.editFields,
        summary: v => [v.title, v.type, v.tag]
    },
    cases: {
        create: [...game.cases.createFields, { ...report, required: false }, text('officer', 'Assigned officer', 100)],
        summary: v => [v.title, [v.priority, v.officer].filter(Boolean).join(' · '), v.status]
    },
    bolos: {
        create: game.bolos.createFields, edit: game.bolos.editFields, defaults: { status: 'active' },
        identity: v => v.status === 'active' ? [v.reportId, v.type, v.subject_id].join('/') : null,
        summary: v => [v.subject_name, v.type + ' · ' + v.subject_id, v.status]
    },
    warrants: {
        label: 'Warrants',
        create: [citizen, text('subject', 'IC name', 100, true), report, date('expires', 'Expires on (IST)', true),
            text('charges', 'Charges', 2000, true), status('active', 'served', 'withdrawn'), notes],
        summary: v => [v.subject, v.citizenid + ' · ' + v.expires,
            v.status === 'active' && v.expires < today() ? 'expired' : v.status]
    },
    citizens: {
        create: [citizen, text('fullname', 'IC name', 100, true), date('dob', 'Character date of birth'),
            text('phone', 'IC phone', 32), text('job', 'Occupation', 100), notes],
        identity: v => v.citizenid, summary: v => [v.fullname, v.citizenid, v.job]
    },
    vehicles: {
        create: [text('plate', 'Plate', 16, true), text('vehicle', 'Make and model', 100, true),
            text('owner', 'Owner citizen ID', 50), status('registered', 'stolen', 'impounded', 'recovered'),
            integer('points', 'Traffic points'), text('information', 'Vehicle notes', 2000)],
        identity: v => v.plate.replace(/\s+/g, ''), summary: v => [v.plate, v.vehicle, v.status]
    },
    weapons: {
        create: [text('serial', 'Serial number', 64, true), text('model', 'Weapon model', 100, true),
            text('class', 'Class', 60), text('owner', 'Owner citizen ID', 50),
            status('registered', 'stolen', 'scratched', 'seized'), notes],
        identity: v => v.serial, summary: v => [v.model, v.serial, v.status]
    },
    evidence: {
        create: [...game.evidence.createFields, status('collected', 'stored', 'checked out', 'returned', 'released'),
            text('holder', 'Current holder', 100)],
        summary: v => [v.title, v.type, v.status]
    },
    charges: {
        create: [text('code', 'Code', 40, true), text('label', 'Charge', 100, true),
            choice('class', 'Classification', ['infraction', 'misdemeanor', 'felony']),
            integer('months', 'Sentence in months'), integer('fine', 'Fine ($)'), text('description', 'Description', 3000)],
        identity: v => v.code, summary: v => [v.label, v.code, v.class]
    },
    bulletins: { create: game.bulletins.createFields, summary: v => [v.content.slice(0, 84)] },
    sop: {
        create: [title, text('category', 'Section', 100, true), text('content', 'Procedure', 12000, true)],
        summary: v => [v.title, v.category]
    }
};
const modules = Object.entries(specs).map(([key, s]) => ({
    key, label: s.label || game[key].label, createFields: s.create, editFields: s.edit || s.create
}));
const linkFields = { report_id: 'reports', reportId: 'reports', case_id: 'cases' };
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const stamp = ms => new Date(Number(ms)).toISOString();
const validId = id => typeof id === 'string' && /^[1-9]\d{0,9}$/.test(id) && Number(id) <= 2147483647;

function form(section, body, editing) {
    const spec = specs[section];
    const fields = editing && spec.edit || spec.create;
    const values = validate(fields, body.values);
    for (const field of fields) {
        if (editing && !Object.hasOwn(body.values, field.key)) throw invalid('Send all editable fields.');
        const value = values[field.key];
        if (!value) continue;
        if (field.type === 'number' && !/^(0|[1-9]\d{0,8})$/.test(value)) {
            throw invalid(field.label + ' must be a whole number from 0 to 999999999.');
        }
        if (field.type === 'date') {
            if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(value) || !Number.isFinite(Date.parse(value)) ||
                new Date(value).toISOString().slice(0, 10) !== value) throw invalid('Enter a valid ' + field.label + '.');
            if (field.key === 'dob' && value > today()) throw invalid('Birth date cannot be in the future.');
        }
        if (Object.hasOwn(linkFields, field.key) && !validId(value)) throw invalid('Check ' + field.label + '.');
    }
    if (!editing && values.expires && values.expires < today() && values.status === 'active') {
        throw invalid('The active warrant must expire today or later.');
    }
    return values;
}

async function initialize(db) {
    const engine = db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    const largeText = db.isPostgres ? 'TEXT' : 'MEDIUMTEXT';
    await db.query(`CREATE TABLE IF NOT EXISTS ${records} (
        id ${db.isPostgres ? 'SERIAL' : 'INT AUTO_INCREMENT'} PRIMARY KEY,
        section VARCHAR(16) NOT NULL, record_key VARCHAR(160), revision INT NOT NULL,
        archived SMALLINT NOT NULL, updated_ms BIGINT NOT NULL,
        payload ${largeText} NOT NULL, searchable ${largeText} NOT NULL,
        UNIQUE (section,record_key)
        ${db.isPostgres ? '' : ', INDEX '+orderIndex+' (section,archived,updated_ms,id)'}
    )${engine}`);
    if (db.isPostgres) await db.query(`CREATE INDEX IF NOT EXISTS ${orderIndex}
        ON ${records} (section,archived,updated_ms,id)`);
    await db.query(`CREATE TABLE IF NOT EXISTS ${revisions} (
        record_id INT NOT NULL, revision INT NOT NULL, actor_id VARCHAR(20) NOT NULL,
        actor_name VARCHAR(100) NOT NULL, changed_ms BIGINT NOT NULL, operation VARCHAR(16) NOT NULL,
        changes ${largeText} NOT NULL, PRIMARY KEY (record_id,revision),
        FOREIGN KEY (record_id) REFERENCES ${records}(id)
    )${engine}`);
}

function summary(row) {
    const [title, subtitle = '', status = ''] = specs[row.section].summary(JSON.parse(row.payload));
    return { id: String(row.id), title, subtitle, status, updatedAt: stamp(row.updated_ms), archived: !!row.archived };
}

function details(row) {
    const { create, edit = create } = specs[row.section];
    const data = JSON.parse(row.payload);
    const fields = new Map([...create, ...edit].map(f => [f.key, f.label]));
    return { ...summary(row), version: String(row.revision), workspace,
        values: Object.fromEntries(edit.map(f => [f.key, data[f.key] || ''])),
        details: [...fields].filter(([key]) => data[key]).map(([key, label]) => ({ label, value: data[key] })) };
}

async function one(conn, section, id, lock = false) {
    if (!validId(id)) throw missing();
    const [rows] = await conn.query('SELECT * FROM '+records+' WHERE id=? AND section=?' +
        (lock ? ' FOR UPDATE' : ''), [id, section]);
    if (!rows.length) throw missing();
    return rows[0];
}

function pageOf(query) {
    const page = query.page ?? '1';
    if (typeof page !== 'string' || !/^[1-9]\d{0,3}$/.test(page)) throw invalid('Enter a valid page number.');
    return Number(page);
}

async function list(db, section, query) {
    const page = pageOf(query);
    const q = query.q ?? '';
    if (typeof q !== 'string' || q.length > 120 || /[\x00-\x1f]/.test(q)) throw invalid('Enter a shorter, single-line search.');
    const args = [section, query.archived === '1' ? 1 : 0];
    let search = '';
    if (q.trim()) {
        // Match literal words and record numbers. SQL wildcards have no special meaning.
        const match = db.isPostgres ? 'STRPOS(LOWER(searchable),LOWER(?))' : 'LOCATE(LOWER(?),LOWER(searchable))';
        search = ' AND (' + match + '>0 OR id=?)';
        args.push(q.trim(), validId(q.trim().replace(/^#/, '')) ? Number(q.trim().replace(/^#/, '')) : 0);
    }
    const [rows] = await db.query('SELECT id,section,revision,archived,updated_ms,payload FROM '+records+' ' +
        'WHERE section=? AND archived=?' + search + ' ORDER BY updated_ms DESC,id DESC LIMIT ' +
        (size + 1) + ' OFFSET ' + (page - 1) * size, args);
    return { items: rows.slice(0, size).map(summary), page, hasMore: rows.length > size };
}

async function history(db, section, id, page) {
    await one(db, section, id);
    const labels = new Map([...specs[section].create, ...(specs[section].edit || [])].map(f => [f.key, f.label]));
    labels.set('addendum', 'Signed addendum');
    const [rows] = await db.query(`SELECT * FROM ${revisions} WHERE record_id=?
        ORDER BY revision DESC LIMIT 11 OFFSET ` + (page - 1) * 10, [id]);
    return { items: rows.slice(0, 10).map(r => ({
        revision: r.revision, operation: r.operation, actor: r.actor_name, actorId: r.actor_id,
        at: stamp(r.changed_ms), changes: Object.entries(JSON.parse(r.changes)).map(([k, value]) =>
            ({ label: labels.get(k) || k, value }))
    })), page, hasMore: rows.length > 10 };
}

async function save(conn, db, section, id, actor, body) {
    if (!body || body.workspace !== workspace) {
        throw new MdtError(409, 'workspace', 'Reload the terminal to confirm the current workspace before saving.');
    }
    const archive = Object.hasOwn(body, 'archived');
    const expected = ['workspace', archive ? 'archived' : 'values', ...(id ? ['version'] : [])];
    if (Object.keys(body).some(key => !expected.includes(key)) ||
        (archive && (!id || typeof body.archived !== 'boolean'))) throw invalid('Unexpected record fields.');
    const input = archive ? {} : form(section, body, !!id);
    const row = id && await one(conn, section, id, true);
    if (row && body.version !== String(row.revision)) throw conflict();
    if (row && (archive ? body.archived === !!row.archived : row.archived)) throw conflict();
    const before = row ? JSON.parse(row.payload) : specs[section].defaults || {};
    const changes = Object.fromEntries(Object.entries(input).filter(([k, v]) => (before[k] || '') !== v));
    if (!archive && !Object.keys(changes).length) throw invalid('Change at least one field before saving.');
    const data = { ...before, ...input };
    // The initial narrative is immutable. Every signed addendum lives in its own revision.
    delete data.addendum;
    for (const [field, target] of Object.entries(linkFields)) {
        if (changes[field]) {
            const [links] = await conn.query('SELECT id FROM '+records+' WHERE id=? AND section=? AND archived=0 FOR UPDATE',
                [changes[field], target]);
            if (!links.length) throw invalid('Choose an existing active ' + (target === 'reports' ? 'report' : 'case') + ' number.');
        }
    }
    const natural = specs[section].identity?.(data)?.toUpperCase() || null;
    if (natural?.length > 160) throw invalid('Shorten the record identifier.');
    const revision = row ? row.revision + 1 : 1;
    const now = Date.now();
    const operation = archive ? (body.archived ? 'archived' : 'restored') :
        row ? (changes.addendum ? 'addendum' : 'edited') : 'created';
    const searchable = Object.values(data).join(' ');
    const args = [body.archived ? null : natural, revision, body.archived ? 1 : 0, now, JSON.stringify(data), searchable];
    if (id) {
        await conn.query(`UPDATE ${records} SET record_key=?,revision=?,archived=?,updated_ms=?,
            payload=?,searchable=? WHERE id=?`, [...args, id]);
    } else {
        const [result] = await conn.query(`INSERT INTO ${records}
            (record_key,revision,archived,updated_ms,payload,searchable,section) VALUES (?,?,?,?,?,?,?)` +
            (db.isPostgres ? ' RETURNING id' : ''), [...args, section]);
        id = String(result.insertId);
    }
    await conn.query(`INSERT INTO ${revisions}
        (record_id,revision,actor_id,actor_name,changed_ms,operation,changes) VALUES (?,?,?,?,?,?,?)`,
    [id, revision, actor.id, String(actor.username || actor.id).slice(0, 100), now, operation, JSON.stringify(changes)]);
    return details({ id, section, revision, archived: !!body.archived, updated_ms: now, payload: JSON.stringify(data) });
}

function createWebsiteMdt() {
    const router = express.Router();
    const db = require('../../db');
    const { transaction } = require('../../operations');
    router.initialize = () => initialize(db);
    router.use((req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        if (!req.user?.inGuild || req.user.isPDManagement !== true || typeof req.user.id !== 'string' ||
            !/^\d{17,20}$/.test(req.user.id)) throw new MdtError(403, 'restricted', 'PD management role required.');
        next();
    });
    router.param('key', (req, res, next, key) => {
        if (!Object.hasOwn(specs, key)) throw missing();
        next();
    });
    router.get('/', (req, res) => res.json({ mode: 'website', configured: true, writable: true, modules }));
    router.get('/:key', async (req, res) => res.json(await list(db, req.params.key, req.query)));
    router.get('/:key/:id', async (req, res) => res.json(details(await one(db, req.params.key, req.params.id))));
    router.get('/:key/:id/history', async (req, res) =>
        res.json(await history(db, req.params.key, req.params.id, pageOf(req.query))));
    async function write(req, res) {
        if (!req.is('application/json')) throw invalid('Expected a JSON form.');
        const { key, id } = req.params;
        const record = await transaction(conn => save(conn, db, key, id, req.user, req.body));
        res.status(id ? 200 : 201).json(record);
    }
    router.post('/:key', write);
    router.patch('/:key/:id', write);
    router.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        if (['23505','ER_DUP_ENTRY'].includes(err.code)) err = new MdtError(409, 'duplicate',
            'An active record already uses that identifier. Check the existing record before proceeding.');
        if (!(err instanceof MdtError)) {
            console.warn('[PD website MDT] Request failed', err.code || 'database_error');
            err = new MdtError(503, 'unavailable', 'The website MDT is temporarily unavailable. Refresh before retrying.');
        }
        res.status(err.status).json({ code: err.code, message: err.message });
    });
    return router;
}

module.exports = { createWebsiteMdt };
