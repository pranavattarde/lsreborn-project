'use strict';

const { randomBytes } = require('node:crypto');
const db = require('../db');
const { recordAudit } = require('../audit');
const { native } = require('./workspace');
const book = require('./book');
const { requireThat, roster } = require('./personnel');

// The website registry requires a verified Discord ID. Keep the game's
// permanent badge owner separately until a manager links the Discord account.
async function initialize() {
    if (!native) return;
    const suffix = db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
    await db.query(`CREATE TABLE IF NOT EXISTS pd_native_identity (
        citizen_id VARCHAR(50) PRIMARY KEY, badge INT UNIQUE NOT NULL,
        callsign VARCHAR(12) UNIQUE, ic_name VARCHAR(100) NOT NULL
    )${suffix}`);
    await db.query('CREATE TABLE IF NOT EXISTS pd_native_cursor (id INT PRIMARY KEY, captured_ms BIGINT NOT NULL)' + suffix);
    await db.query('INSERT INTO pd_native_cursor(id,captured_ms) VALUES (1,0) ' +
        (db.isPostgres ? 'ON CONFLICT DO NOTHING' : 'ON DUPLICATE KEY UPDATE id=id'));
}

const stats = () => ({ matched: 0, conflicts: 0, changed: 0 });
const key = value => String(value || '').toUpperCase();
const name = value => String(value || '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,50}$/.test(id) && !/^WEB_\d+$/i.test(id);
const validBadge = badge => /^[1-9]\d{0,7}$/.test(String(badge));

function duplicates(items, read) {
    const seen = new Set(), repeated = new Set();
    for (const item of items) {
        const value = read(item);
        if (seen.has(value)) repeated.add(value);
        seen.add(value);
    }
    return repeated;
}

async function saveOwner(conn, owner, event) {
    const fired = event.action === 'fire';
    const callsign = fired ? null : event.callsign;
    const { citizenId, icName, badge } = event;
    if (owner?.discordId) {
        const [result] = await conn.query(`UPDATE pd_officers SET callsign=?, department=?, rank_name=?, ic_name=?, sex=?
            WHERE citizen_id=? AND badge=? AND discord_id=?`,
            [callsign, fired ? null : event.department, fired ? null : event.rank,
                icName, event.sex, citizenId, badge, owner.discordId]);
        requireThat(result.affectedRows === 1, 'The linked officer changed during reconciliation.');
        if (fired) await require('./operations').personnelEvent(conn, event);
    } else if (owner) {
        await conn.query('UPDATE pd_native_identity SET callsign=?, ic_name=? WHERE citizen_id=? AND badge=?',
            [callsign, icName, citizenId, badge]);
    } else {
        await conn.query('INSERT INTO pd_native_identity(citizen_id,badge,callsign,ic_name) VALUES (?,?,?,?)',
            [citizenId, badge, callsign, icName]);
    }
}

async function reconcile(data) {
    const result = stats();
    if (!native || data?.jobSync !== true || !Array.isArray(data.positions)) return result;
    const active = data.positions.filter(p => p?.citizenId);
    const departed = (data.departures || []).filter(p => p?.citizenId);
    const all = active.concat(departed);
    const duplicateCitizens = duplicates(all, p => key(p.citizenId));
    const duplicateBadges = duplicates(all, p => Number(p.badge));
    const duplicateSigns = duplicates(data.positions, p => p?.callsign);
    const duplicateNames = duplicates(active, p => name(p.icName));
    const timestamp = Date.parse(data.updatedAt);
    return require('./storage').locked(async ctx => {
        const { conn, b, officers, pending, gate } = ctx;
        if (!b.imported) return result;
        if (Number.isFinite(timestamp)) {
            // Different workers may finish their HTTP requests out of order.
            const [[cursor]] = await conn.query('SELECT captured_ms FROM pd_native_cursor WHERE id=1 FOR UPDATE');
            if (timestamp < Number(cursor.captured_ms)) return result;
            await conn.query('UPDATE pd_native_cursor SET captured_ms=? WHERE id=1', [timestamp]);
        }
        const [unlinked] = await conn.query('SELECT citizen_id, badge, callsign, ic_name FROM pd_native_identity');
        const owners = officers.slice();
        for (const entry of unlinked) {
            const linked = officers.find(o => o.citizenId === entry.citizen_id && o.badge === entry.badge);
            if (linked) {
                // The permanent identity now lives in pd_officers, even after dismissal.
                await conn.query('DELETE FROM pd_native_identity WHERE citizen_id=? AND badge=?', [entry.citizen_id,entry.badge]);
            } else {
                owners.push({ citizenId: entry.citizen_id, badge: entry.badge, callsign: entry.callsign,
                    icName: entry.ic_name, discordId: '' });
            }
        }
        const held = new Set(pending.flatMap(e => [e.callsign, e.previous?.callsign]).filter(Boolean));
        let rows = ctx.rows;
        async function apply(p, fired) {
            const cid = p.citizenId, badge = Number(p.badge), sign = fired ? p.previousCallsign : p.callsign;
            const owner = owners.find(o => o.citizenId === cid);
            const source = owner?.callsign && rows.find(r => r.callsign === owner.callsign);
            const target = rows.find(r => r.callsign === sign);
            if (held.has(sign) || held.has(owner?.callsign) || pending.some(e =>
                e.citizenId === cid || e.badge === badge || (owner?.discordId && e.discordId === owner.discordId))) return;
            if (!validId(cid) || !validBadge(p.badge) || typeof p.icName !== 'string' ||
                !p.icName.trim() || p.icName.length > 100 || /[\p{C}]/u.test(p.icName) ||
                duplicateCitizens.has(key(cid)) || duplicateBadges.has(badge) ||
                !target || (owner && owner.badge !== badge) ||
                owners.some(o => o !== owner && (key(o.citizenId) === key(cid) || o.badge === badge))) return false;
            // A confirmed departure must still refer to exactly the same assignment.
            // Absence from a poll, a partial snapshot or a different grade never fires anyone.
            if (fired && !owner?.callsign) return;
            if (fired && (target !== source || owner.icName !== p.icName)) return false;
            if (!fired && (target.department !== p.department || target.rank !== p.rank ||
                duplicateSigns.has(sign) || duplicateNames.has(name(p.icName)))) return false;
            if (owner?.callsign && (!source || source.badge !== badge || source.icName !== owner.icName ||
                source.discordId !== owner.discordId || (owner.discordId &&
                (source.department !== owner.department || source.rank !== owner.rank)))) return false;
            if (!owner && rows.historyBadges.includes(badge)) return false;
            if (owners.some(o => o !== owner && o.callsign === sign) ||
                rows.some(r => r !== source && r !== target &&
                    (r.badge === badge || (!fired && name(r.icName) === name(p.icName))))) return false;
            if (source !== target && (target.reserved || target.icName || target.rawBadge ||
                target.discordId || target.units.length)) return false;

            const sex = !fired && ['M','F'].includes(p.sex) ? p.sex : source?.sex || owner?.sex || '';
            if (!fired && source === target && source.icName === p.icName && source.sex === sex) return true;
            const action = fired ? 'fire' : source === target ? 'correct' : source ? 'transfer' : 'link';
            const event = {
                id: randomBytes(12).toString('hex'), action, actorId: 'system', createdAt: new Date().toISOString(),
                reason: 'Confirmed FiveM job change', discordId: owner?.discordId || '', citizenId: cid, badge,
                icName: p.icName, sex, strikes: owner?.strikes || 0, previous: source || null,
                department: target.department, rank: target.rank, callsign: sign, row: target.row
            };
            await saveOwner(conn, owner, event);
            // A confirmed game-side departure or return may affect an
            // already-linked account. Never infer a Discord ID from a name.
            if (owner?.discordId && (fired || action==='link')) {
                event.roleChange=fired?'remove':'grant';
                gate.revision++;
                await conn.query('UPDATE pd_registry SET revision=? WHERE id=1',[gate.revision]);
                await conn.query('INSERT INTO pd_decisions(seq_no,event_id,payload) VALUES(?,?,?)',
                    [gate.revision,event.id,JSON.stringify(event)]);
                await conn.query("INSERT INTO pd_delivery(event_id,destination,state,attempts,due_ms) VALUES(?,'sale','pending',0,0)",
                    [event.id]);
            }
            book.updateAssignment(b.tabs, event);
            const updated = owner || { citizenId: cid, badge, discordId: '' };
            Object.assign(updated, { icName: p.icName, callsign: fired ? null : sign,
                department: event.department, rank: event.rank, sex });
            if (!owner) owners.push(updated);
            rows = book.layout(b.tabs, officers);
            result.changed++;
            return true;
        }
        // Process explicit releases before filling a newly vacant position. Never
        // create outgoing jobs, re-run an interview or announce a historical import.
        for (const group of [departed, active]) {
            for (const p of group) {
                const matched = await apply(p, group === departed);
                if (matched === false) result.conflicts++;
                else if (matched) result.matched++;
            }
        }
        if (result.changed) {
            roster(rows, officers, pending);
            await book.save(conn,b);
            await recordAudit(conn,'system','FiveM job reconciliation · '+result.changed+' changes');
        }
        return result;
    });
}

module.exports = { initialize, reconcile };
