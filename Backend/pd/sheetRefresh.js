'use strict';

const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const db = require('../db');
const { recordAudit } = require('../audit');
const { native } = require('./workspace');
const { requireThat, roster } = require('./personnel');
const storage = require('./storage');
const book = require('./book');

const digest = text => createHash('sha256').update(text).digest('hex');
const identity = value => String(value || '').normalize('NFKC').trim().toLowerCase()
    .replace(/^(\d+)\.0+$/, '$1').replace(/\s+/g, ' ');

async function initialize() {
    const text = db.isPostgres ? 'TEXT' : 'MEDIUMTEXT';
    await db.query(`CREATE TABLE IF NOT EXISTS pd_sheet_refresh (
        source_digest CHAR(64) PRIMARY KEY, previous_digest CHAR(64) NOT NULL, preimage_digest CHAR(64) NOT NULL,
        source_data ${text} NOT NULL, previous_data ${text} NOT NULL, preimage_data ${text} NOT NULL,
        preimage_version INT NOT NULL, applied_version INT NOT NULL, applied_ms BIGINT NOT NULL, stats TEXT NOT NULL
    )${db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'}`);
}

function validate(tabs, reference) {
    requireThat(Array.isArray(tabs) && tabs.length === reference.length && tabs.every((tab, i) =>
        tab?.name === reference[i].name && Array.isArray(tab.rows) &&
        tab.rows.every((row,j) => Number.isSafeInteger(row.n) && row.n > (tab.rows[j-1]?.n || 0) &&
            row.values && Object.entries(row.values).every(([k,v]) => /^[A-Z]{1,2}$/.test(k) && typeof v === 'string'))),
    'Unexpected roster workbook format.', 400);
}

function merge(ctx, source, baseline, decisions) {
    const { b, officers, pending, rows } = ctx;
    const incoming = book.layout(source);
    roster(incoming, [], []);
    const held = new Set();
    const protectedPeople = [...officers];
    const protect = item => {
        if (!item) return;
        if (item.callsign) held.add(item.callsign);
        if (item.previous?.callsign) held.add(item.previous.callsign);
    };
    for (const item of [...officers, ...pending, ...decisions]) protect(item);
    // A fired or transferred slot may now look just like the initial empty row.
    // Preserve it even if a three-way comparison alone cannot see the change.
    for (const item of [...pending, ...decisions]) {
        if (item.action !== 'decline') protectedPeople.push(item);
    }
    const find = (tabs, slot) => tabs.find(t => t.name === slot.department).rows.find(r => r.n === slot.row);
    for (const slot of rows) {
        if (!isDeepStrictEqual(find(b.tabs, slot), find(baseline, slot))) held.add(slot.callsign);
        if (held.has(slot.callsign)) protectedPeople.push(slot);
    }
    const reserved = new Set(rows.historyBadges);
    const collides = slot => (slot.badge && reserved.has(slot.badge)) || protectedPeople.some(p =>
        (slot.badge && Number(p.badge) === slot.badge) ||
        (slot.discordId && identity(slot.discordId) === identity(p.discordId)) ||
        (slot.icName && identity(slot.icName) === identity(p.icName)));
    const stats = { changed:0, preserved:0, conflicts:0 };
    const result = structuredClone(source);
    let recount = false;
    for (let i=0; i<result.length; i++) {
        const tab = result[i];
        const index = t => new Map(t.rows.map(r => [r.n, r]));
        const old = index(baseline[i]), web = index(b.tabs[i]), sheet = index(tab);
        const numbers = new Set([...old.keys(), ...web.keys(), ...sheet.keys()]);
        for (const n of numbers) {
            const before = old.get(n), current = web.get(n), next = sheet.get(n);
            if (isDeepStrictEqual(current, next)) continue;
            const slot = incoming.find(s => s.department === tab.name && s.row === n);
            const blocked = slot && (held.has(slot.callsign) || collides(slot));
            // Keep a changed website row whole. Combining fragments of two
            // training, dismissal or assignment records can mix identities.
            if (blocked || !isDeepStrictEqual(current, before)) {
                if (current) sheet.set(n, current);
                else sheet.delete(n);
                if (slot?.department === 'LSPD') recount = true;
                stats.preserved++;
                if (!isDeepStrictEqual(before, next)) stats.conflicts++;
            } else stats.changed++;
        }
        tab.rows = [...sheet.values()].sort((a,b) => a.n-b.n);
    }
    const final = book.layout(result, officers);
    roster(final, officers, pending);
    const assigned = final.filter(s => s.department === 'LSPD' && s.icName);
    const count = result[1].rows.find(r => r.n === 66);
    if (count && recount) count.values.G = String(assigned.length);
    return { result, stats: { ...stats, tabs:result.length, rows:result.reduce((n,t)=>n+t.rows.length,0),
        lspd:assigned.length, missingBadges:assigned.filter(s=>!s.badge).length } };
}

// The authenticated bridge pins both JSON digests before calling this function.
// This import only changes the website workbook, never a player's job or Discord roles.
async function apply(tabs, previous) {
    requireThat(native, 'The production roster is required.', 403);
    const raw = JSON.stringify(tabs), original = JSON.stringify(previous);
    const hash = digest(raw);
    await initialize();
    return storage.locked(async ctx => {
        const { conn,b } = ctx;
        requireThat(b.imported, 'Initialize the website roster first.');
        const [[seen]] = await conn.query('SELECT stats FROM pd_sheet_refresh WHERE source_digest=?', [hash]);
        if (seen) return { ...JSON.parse(seen.stats), applied:0, changed:0, version:b.version };
        validate(tabs,b.tabs);
        validate(previous,b.tabs);
        // Production cleared LSPD on the original import. Compare against
        // that exact baseline rather than the uncleared historical roster.
        const baseline = book.withOpenLspd(previous);
        const [history] = await conn.query('SELECT payload FROM pd_decisions ORDER BY seq_no');
        const { result,stats } = merge(ctx,tabs,baseline,history.map(r=>JSON.parse(r.payload)));
        const preimage = JSON.stringify(b.tabs), version = b.version;
        if (!isDeepStrictEqual(result,b.tabs)) {
            b.tabs = result;
            await book.save(conn,b);
        }
        const report = { ...stats, applied:1, version:b.version };
        await conn.query(`INSERT INTO pd_sheet_refresh(source_digest,previous_digest,preimage_digest,
            source_data,previous_data,preimage_data,preimage_version,applied_version,applied_ms,stats)
            VALUES(?,?,?,?,?,?,?,?,?,?)`,
        [hash,digest(original),digest(preimage),raw,original,preimage,version,b.version,Date.now(),JSON.stringify(report)]);
        await recordAudit(conn,'system','PD sheet refresh · '+stats.changed+' changed, '+stats.conflicts+' conflicts');
        return report;
    });
}

module.exports = { apply };
