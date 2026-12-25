'use strict';

// This table lives on the website database. No Discord credentials, refresh
// cookies or profile data appear in plaintext. The session ID is public.
function browserStore(db) {
    const temporary = new Map();
    let initialized;
    async function initialize() {
        if (!db) return;
        initialized ??= db.query('CREATE TABLE IF NOT EXISTS auth_browser_sessions (' +
            'sid VARCHAR(43) PRIMARY KEY, refresh_hash CHAR(64) NOT NULL, previous_hash CHAR(64),' +
            'rotated_ms BIGINT NOT NULL, expires_ms BIGINT NOT NULL, sealed TEXT NOT NULL)' +
            (db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin'))
            .catch(err => { initialized = null; throw err; });
        await initialized;
    }
    async function insert(row) {
        if (db) {
            try {
                await initialize();
                await db.query('INSERT INTO auth_browser_sessions (sid,refresh_hash,rotated_ms,expires_ms,sealed) VALUES (?,?,?,?,?)',
                    [row.sid, row.refresh_hash, row.rotated_ms, row.expires_ms, row.sealed]);
                return;
            } catch (err) {
                // Preserve the existing ability to log in during a database outage.
                // Never substitute a local copy for an existing durable session.
                if (!['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET', '57P03'].includes(err.code)) throw err;
                console.warn('[AUTH] Database unavailable. New sign-in is temporarily process-local.');
            }
        }
        if (temporary.size >= 5000) throw new Error('Temporary sign-in capacity reached');
        temporary.set(row.sid, row);
    }
    async function find(sid) {
        if (!db || temporary.has(sid)) return temporary.get(sid);
        await initialize();
        const [[row]] = await db.query('SELECT * FROM auth_browser_sessions WHERE sid=?', [sid]);
        return row;
    }
    async function rotate(sid, previous, next, now, expires) {
        if (!db || temporary.has(sid)) {
            const row = temporary.get(sid);
            if (!row || row.refresh_hash !== previous || row.expires_ms <= now) return false;
            temporary.set(sid, { ...row, refresh_hash: next, previous_hash: previous, rotated_ms: now, expires_ms: expires });
            return true;
        }
        // Exactly one concurrent refresh can spend a given token.
        const [result] = await db.query('UPDATE auth_browser_sessions SET previous_hash=refresh_hash,refresh_hash=?,' +
            'rotated_ms=?,expires_ms=? WHERE sid=? AND refresh_hash=? AND expires_ms>?',
        [next, now, expires, sid, previous, now]);
        return result.affectedRows === 1;
    }
    async function renew(sid, original, operation) {
        if (!db || temporary.has(sid)) {
            const row = temporary.get(sid);
            if (!row || row.sealed !== original) return row?.sealed;
            const sealed = await operation();
            const current = temporary.get(sid);
            if (!current) return null;
            temporary.set(sid, { ...current, sealed });
            return sealed;
        }
        // Discord can replace its refresh token on use. Lock this one session
        // across the bounded grant call, even during overlapping deployments.
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            const [[row]] = await conn.query('SELECT sealed FROM auth_browser_sessions WHERE sid=? FOR UPDATE', [sid]);
            let sealed = row?.sealed;
            if (sealed === original) {
                sealed = await operation();
                await conn.query('UPDATE auth_browser_sessions SET sealed=? WHERE sid=?', [sealed, sid]);
            }
            await conn.commit();
            return sealed;
        } catch (err) {
            try { await conn.rollback(); } catch { conn.destroy(); }
            throw err;
        } finally { conn.release(); }
    }
    async function remove(sid) {
        if (temporary.delete(sid) || !db) return;
        await initialize();
        await db.query('DELETE FROM auth_browser_sessions WHERE sid=?', [sid]);
    }
    async function sweep(now) {
        for (const [sid, row] of temporary) if (row.expires_ms <= now) temporary.delete(sid);
        if (db && initialized) {
            await initialized;
            await db.query('DELETE FROM auth_browser_sessions WHERE expires_ms<=?', [now]);
        }
    }
    return { initialize, insert, find, rotate, renew, remove, sweep };
}

module.exports = { browserStore };
