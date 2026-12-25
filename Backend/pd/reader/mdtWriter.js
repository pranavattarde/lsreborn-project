'use strict';

const { catalog, modules } = require('../mdt/catalog');
const store = require('../mdt/store');

// Additional column grants over reader/columns.json. No character, job, roster,
// inventory or access-control editing privileges are needed.
const permissions = {
    mdt_tags: { select: 'name type job_type' },
    mdt_reports: {
        insert: 'title type contentyjs contentplaintext author authorplaintext',
        update: 'title contentyjs contentplaintext dateupdated'
    },
    mdt_reports_restrictions: { insert: 'reportid type identifier' },
    mdt_reports_tags: { insert: 'reportid tag' },
    mdt_cases: {
        insert: 'case_number title summary status priority assigned_department created_by created_by_name',
        update: 'case_number title summary priority status updated_at'
    },
    mdt_bolos: { insert: 'type subject_id subject_name reportId notes status', update: 'status notes' },
    mdt_evidence_items: {
        insert: 'case_id report_id title type serial notes location stash_id stored last_holder created_by',
        update: 'title type serial notes location updated_at'
    },
    mdt_evidence_custody: { insert: 'evidence_id from_citizenid to_citizenid action notes' },
    mdt_bulletins: { insert: 'content', update: 'content' },
    mdt_profiles: { insert: 'citizenid fullname notes', update: 'notes' },
    player_vehicles: { update: 'mdt_vehicle_information' },
    mdt_audit_logs: { insert: 'actor_citizenid actor_name action entity_type entity_id details' }
};

async function writeCatalog(conn) {
    return catalog(await store.tagsFor(conn));
}

// The caller authenticates the Discord manager and owns the transaction.
// A failed validation, scoped lookup, edit, audit or readback must roll it back.
async function writeMdt(conn, { key, id = null, actorId, body }, verifiedActor) {
    if (typeof actorId !== 'string' || !/^\d{17,20}$/.test(actorId)) {
        throw new store.MdtError(403, 'denied', 'PD management role required.');
    }
    if (typeof key !== 'string' || !Object.hasOwn(modules, key)) throw store.missing();
    const editing = id !== null;
    if (editing && (typeof id !== 'string' || !id || id.length > 128 || /[\/\\\x00-\x1f\x7f]/.test(id))) {
        throw store.missing();
    }
    const operation = editing ? 'editFields' : 'createFields';
    if (!modules[key][operation]) throw store.noWrite();
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(k => k !== 'values' && !(editing && k === 'version')) ||
        !body.values || typeof body.values !== 'object' || Array.isArray(body.values) ||
        Object.values(body.values).some(v => typeof v !== 'string' || !v.isWellFormed())) {
        throw store.invalid('Expected a plain-text MDT form.');
    }
    if (editing && (typeof body.version !== 'string' || !/^[a-f0-9]{64}$/.test(body.version))) {
        throw store.conflict();
    }
    // Recheck tag options on submission. The browser's earlier catalog may be stale.
    const fields = key === 'reports' && !editing
        ? (await writeCatalog(conn)).find(m => m.key === key).createFields
        : modules[key][operation];
    // Never bind the attribution marker as a citizen ID in a visibility query.
    // Only the private audit entry receives the verified Discord ID.
    const actor = verifiedActor || { job: 'police', citizenId: null, authorId: 'WEB_PD',
        name: 'PD Management (Web)', discordId: actorId };
    return store.save(conn, key, actor, fields, body, id);
}

module.exports = { writeMdt, writeCatalog, permissions };
