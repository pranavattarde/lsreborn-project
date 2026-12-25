'use strict';

const { createHash } = require('node:crypto');
const { modules, charName } = require('./catalog');
const PAGE_SIZE = 24;
class MdtError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
const invalid = message => new MdtError(400, 'invalid', message);
const missing = () => new MdtError(404, 'not_found', 'Record unavailable or outside your MDT access.');
const conflict = () => new MdtError(409, 'conflict', 'This record changed. Refresh it before saving again.');
const noWrite = () => new MdtError(403, 'read_only', 'This operation is read-only in the web MDT.');
const restricted = () => new MdtError(403, 'actor_unavailable', 'This account requires a linked, active police character.');
const query = async (conn, sql, values = []) => (await conn.execute({ sql, timeout: 7000 }, values))[0];

async function actorFor(conn, citizenId, jobs, lock) {
    const [r] = await query(conn, 'SELECT citizenid,' + charName('players') + ' AS fullname,' +
        "JSON_UNQUOTE(JSON_EXTRACT(job,'$.name')) AS job,JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.callsign')) AS callsign" +
        ' FROM players WHERE citizenid=?' + (lock ? ' FOR UPDATE' : ''), [citizenId]);
    if (!r || !jobs.includes(r.job) || r.citizenid !== citizenId || !r.fullname) throw restricted();
    return { citizenId, job: r.job, name: [r.callsign, r.fullname].filter(Boolean).join(' ') };
}

async function tagsFor(conn) {
    const rows = await query(conn, "SELECT name FROM mdt_tags WHERE type='report' AND job_type IN ('leo','all') ORDER BY name");
    return rows.map(r => r.name).filter(Boolean);
}

function validate(fields, raw) {
    if (!fields) throw noWrite();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
        Object.keys(raw).some(k => !fields.some(f => f.key === k))) throw invalid('Unexpected input fields.');
    const values = {};
    for (const f of fields) {
        const value = raw[f.key] ?? '';
        if (typeof value !== 'string' || (f.required && !value.trim()) ||
            (f.maxLength && value.length > f.maxLength) ||
            (f.options && !f.options.includes(value)) ||
            /[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) ||
            (f.type !== 'textarea' && /[\r\n]/.test(value)) ||
            (value && ['case_id', 'report_id', 'reportId'].includes(f.key) && !/^[1-9][0-9]{0,14}$/.test(value))) {
            throw invalid('Check ' + f.label + '. Use plain text and the listed options.');
        }
        values[f.key] = value.trim();
    }
    return values;
}

function summarize(m, r) {
    const [title, subtitle, status] = m.summary(r);
    return {
        id: String(r.id), title: String(title || r.id), subtitle: String(subtitle || ''),
        status: String(status || ''), updatedAt: r.changed ? new Date(r.changed).toISOString() : null
    };
}

async function list(conn, m, actor, q, page) {
    const predicate = q ? " AND LOCATE(LOWER(?), LOWER(CONCAT_WS(' '," + m.search + '))) > 0' : '';
    const rows = await query(conn, 'SELECT ' + m.columns + ' FROM ' + m.from + ' WHERE ' +
        (m.scope || '1=1') + predicate + ' ORDER BY ' + m.order +
        ' LIMIT ' + (PAGE_SIZE + 1) + ' OFFSET ' + (page - 1) * PAGE_SIZE,
    [...(m.bind?.(actor) || []), ...(q ? [q] : [])]);
    return { page, hasMore: rows.length > PAGE_SIZE, items: rows.slice(0, PAGE_SIZE).map(r => summarize(m, r)) };
}

function version(row) {
    return createHash('sha256').update(JSON.stringify(row)).digest('hex');
}

async function rowFor(conn, m, actor, id, lock = false) {
    if (!m.id && !/^[1-9][0-9]{0,14}$/.test(id)) throw missing();
    const rows = await query(conn, 'SELECT ' + m.columns + (m.extra ? ',' + m.extra : '') +
        ' FROM ' + m.from + ' WHERE ' + (m.id || 'd.id') + '=? AND ' + (m.scope || '1=1') +
        ' LIMIT 2' + (lock ? ' FOR UPDATE' : ''), [id, ...(m.bind?.(actor) || [])]);
    if (rows.length !== 1 || String(rows[0].id) !== String(id)) throw missing();
    return rows[0];
}

const asText = value => value instanceof Date ? value.toISOString() : String(value ?? '');
const plain = value => asText(value).replace(/<\/p>|<br\s*\/?>/gi, '\n').replace(/<[^<>]{1,1024}>/g, '')
    .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&nbsp;', ' ').replaceAll('&amp;', '&').trim();
const html = text => '<p>' + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replace(/\r?\n/g, '<br>') + '</p>';

async function detail(conn, m, row) {
    const details = Object.entries(m.details).map(([key, label]) => ({
        label, value: key === 'contentplaintext' || m === modules.sop ? plain(row[key]) : asText(row[key])
    })).filter(item => item.value);
    const related = async (label, sql) => {
        const rows = await query(conn, sql + ' LIMIT 100', [row.id]);
        if (rows.length) details.push({ label, value: rows.map(r => Object.values(r).map(asText).filter(Boolean).join(' · ')).join('\n') });
    };
    if (m === modules.reports) {
        await related('Tags', 'SELECT tag FROM mdt_reports_tags WHERE reportid=?');
        await related('People', 'SELECT type,citizenid,notes FROM mdt_reports_involved WHERE reportid=?');
        await related('Charges', 'SELECT citizenid,charge,count FROM mdt_reports_charges WHERE reportid=?');
        await related('Vehicles', 'SELECT plate,vehicle_label,owner_name FROM mdt_report_vehicles WHERE reportid=?');
        await related('Evidence', 'SELECT title,type,note FROM mdt_reports_evidence WHERE reportid=?');
    }
    if (m === modules.cases) {
        await related('Officers', 'SELECT role,citizenid FROM mdt_case_officers WHERE case_id=?');
        await related('Case notes', 'SELECT author_name,content FROM mdt_case_notes WHERE case_id=? ORDER BY id DESC');
    }
    if (m === modules.evidence) {
        await related('Chain of custody', 'SELECT action,from_citizenid,to_citizenid,notes FROM mdt_evidence_custody WHERE evidence_id=? ORDER BY id DESC');
    }
    const values = Object.fromEntries((m.editFields || []).map(f => [f.key, asText(row[f.key])]));
    return { ...summarize(m, row), version: version(row), details, values };
}

async function assertUniqueBolo(conn, actor, values, exclude) {
    if (!values.reportId) return;
    await rowFor(conn, modules.reports, actor, values.reportId, true);
    const matches = await query(conn, 'SELECT id FROM mdt_bolos WHERE reportId=? AND type=?' +
        " AND subject_id=? AND status='active' AND id<>? LIMIT 1 FOR UPDATE",
    [values.reportId, values.type, values.subject_id, exclude || 0]);
    if (matches.length) throw new MdtError(409, 'duplicate', 'An active BOLO already exists for this subject and report.');
}

async function create(conn, m, a, v, authorId) {
    const insert = async (sql, values) => (await query(conn, sql, values)).insertId;
    if (m === modules.reports) {
        const content = html(v.content);
        const id = await insert('INSERT INTO mdt_reports (title,type,contentyjs,contentplaintext,author,authorplaintext) VALUES (?,?,?,?,?,?)',
            [v.title, v.type, JSON.stringify(content), content, authorId, a.name]);
        await query(conn, "INSERT INTO mdt_reports_restrictions (reportid,type,identifier) VALUES (?,'jobtype','leo')", [id]);
        await query(conn, 'INSERT INTO mdt_reports_tags (reportid,tag) VALUES (?,?)', [id, v.tag]);
        return id;
    }
    if (m === modules.cases) {
        const id = await insert('INSERT INTO mdt_cases (case_number,title,summary,status,priority,assigned_department,created_by,created_by_name)' +
            " VALUES ('',?,?,?,?,?,?,?)", [v.title,v.summary,v.status,v.priority,a.job,authorId,a.name]);
        await query(conn, "UPDATE mdt_cases SET case_number=CONCAT('CASE-',YEAR(NOW()),'-',?) WHERE id=?", [String(id).padStart(5,'0'), id]);
        return id;
    }
    if (m === modules.bolos) {
        await assertUniqueBolo(conn, a, v);
        return insert("INSERT INTO mdt_bolos (type,subject_id,subject_name,reportId,notes,status) VALUES (?,?,?,?,?,'active')",
            [v.type,v.subject_id,v.subject_name,v.reportId,v.notes]);
    }
    if (m === modules.evidence) {
        if (v.case_id) await rowFor(conn, modules.cases, a, v.case_id, true);
        if (v.report_id) await rowFor(conn, modules.reports, a, v.report_id, true);
        const id = await insert('INSERT INTO mdt_evidence_items (case_id,report_id,title,type,serial,notes,location,stash_id,`stored`,last_holder,created_by)' +
            " VALUES (?,?,?,?,?,?,?,'',0,?,?)", [v.case_id || null,v.report_id || null,v.title,v.type,v.serial,v.notes,v.location,authorId,authorId]);
        await query(conn, 'INSERT INTO mdt_evidence_custody (evidence_id,from_citizenid,to_citizenid,action,notes)' +
            " VALUES (?,NULL,?,'collected',?)", [id, authorId, v.notes]);
        return id;
    }
    if (m === modules.bulletins) return insert('INSERT INTO mdt_bulletins (content) VALUES (?)', [v.content]);
    throw noWrite();
}

async function edit(conn, m, a, row, v) {
    const id = row.id;
    if (m === modules.reports) {
        if (!v.addendum) {
            await query(conn, 'UPDATE mdt_reports SET title=?,dateupdated=CURRENT_TIMESTAMP WHERE id=?', [v.title, id]);
            return;
        }
        // ps-mdt also stores JSON-encoded HTML in a LONGBLOB. Decode strictly:
        // replacing invalid bytes could corrupt a native collaborative document.
        const rawText = typeof row.contentyjs === 'string' && row.contentyjs === row.contentplaintext;
        let original;
        try {
            const encoded = Buffer.isBuffer(row.contentyjs)
                ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(row.contentyjs)
                : row.contentyjs;
            if (typeof encoded === 'string') original = rawText ? encoded : JSON.parse(encoded);
        } catch { /* Unsupported native formats stay in the game editor. */ }
        if (typeof original !== 'string' || original !== row.contentplaintext) {
            throw new MdtError(409, 'native_editor', 'Open this report in-game to preserve its native editor data.');
        }
        const content = original + html('Addendum · ' + a.name + ' · ' + new Date().toISOString() + '\n' + v.addendum);
        await query(conn, 'UPDATE mdt_reports SET title=?,contentyjs=?,contentplaintext=?,dateupdated=CURRENT_TIMESTAMP WHERE id=?',
            [v.title, rawText ? content : JSON.stringify(content), content, id]);
    } else if (m === modules.cases) {
        await query(conn, 'UPDATE mdt_cases SET title=?,summary=?,priority=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',
            [v.title,v.summary,v.priority,v.status,id]);
    } else if (m === modules.bolos) {
        if (v.status === 'active') await assertUniqueBolo(conn, a, row, id);
        await query(conn, 'UPDATE mdt_bolos SET status=?,notes=? WHERE id=?', [v.status,v.notes,id]);
    } else if (m === modules.evidence) {
        await query(conn, 'UPDATE mdt_evidence_items SET title=?,type=?,serial=?,notes=?,location=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',
            [v.title,v.type,v.serial,v.notes,v.location,id]);
    } else if (m === modules.bulletins) {
        await query(conn, 'UPDATE mdt_bulletins SET content=? WHERE id=?', [v.content,id]);
    } else if (m === modules.citizens) {
        if (row.profile_id) await query(conn, 'UPDATE mdt_profiles SET notes=? WHERE id=? AND citizenid=?', [v.notes,row.profile_id,id]);
        else {
            const fullname = row.fullname || id;
            if (Array.from(fullname).length > 50) throw invalid('The character name exceeds the MDT profile limit.');
            await query(conn, 'INSERT INTO mdt_profiles (citizenid,fullname,notes) VALUES (?,?,?)', [id,fullname,v.notes]);
        }
    } else if (m === modules.vehicles) {
        await query(conn, 'UPDATE player_vehicles SET mdt_vehicle_information=? WHERE id=?', [v.information,id]);
    } else throw noWrite();
}

async function save(conn, key, actor, fields, body, id) {
    const m = modules[key];
    // A department writer has a web attribution, never a character for ACL checks.
    const authorId = actor.authorId ?? actor.citizenId;
    const values = validate(fields, body?.values);
    if (id) {
        if (!fields.every(f => Object.hasOwn(body.values, f.key))) throw invalid('Send all editable fields.');
        const row = await rowFor(conn, m, actor, id, true);
        if (version(row) !== body.version) throw conflict();
        await edit(conn, m, actor, row, values);
    } else {
        id = await create(conn, m, actor, values, authorId);
    }
    await query(conn, 'INSERT INTO mdt_audit_logs (actor_citizenid,actor_name,action,entity_type,entity_id,details) VALUES (?,?,?,?,?,?)',
        [authorId, actor.name, body.version ? 'web_update' : 'web_create', key, String(id),
            JSON.stringify({ source: 'lsreborn', discordId: actor.discordId, fields: Object.keys(values) })]);
    return detail(conn, m, await rowFor(conn, m, actor, id));
}

module.exports = { MdtError, query, actorFor, tagsFor, save, list, rowFor, detail, validate,
    missing, invalid, noWrite, conflict, restricted };
