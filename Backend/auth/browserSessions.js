'use strict';

const { randomBytes, createHash, createCipheriv, createDecipheriv, hkdfSync } = require('node:crypto');
const jws = require('jws');
const { loadUser, renewGrant } = require('./discord');

const lifetime = 8 * 24 * 60 * 60 * 1000;
const accessSeconds = 15 * 60;
const key = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
const valid = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);
const audience = 'lsreborn-api';

function createBrowserSessions({ store, secret, issuer, clock = Date.now, membership = loadUser, renew = renewGrant }) {
    const derive = purpose => Buffer.from(hkdfSync('sha256', secret, 'lsreborn-auth-v1', purpose, 32));
    const signingKey = derive('jwt-access');
    const encryptionKey = derive('discord-grant');
    const cache = new Map();
    const pending = new Map();
    function seal(sid, value) {
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', encryptionKey, nonce);
        cipher.setAAD(Buffer.from(sid));
        const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
        return Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64url');
    }
    function open(sid, sealed) {
        const data = Buffer.from(sealed, 'base64url');
        const cipher = createDecipheriv('aes-256-gcm', encryptionKey, data.subarray(0, 12));
        cipher.setAAD(Buffer.from(sid));
        cipher.setAuthTag(data.subarray(12, 28));
        return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8'));
    }
    function access(sid, sub, refresh) {
        const iat = Math.floor(clock() / 1000);
        const exp = iat + accessSeconds;
        const payload = { iss: issuer, aud: audience, sub, sid, iat, exp, jti: key() };
        const token = jws.sign({ header: { alg: 'HS256', typ: 'JWT' }, payload, secret: signingKey });
        return { token, expiresAt: exp * 1000, sid, refresh };
    }
    function verify(token) {
        if (typeof token !== 'string' || !/^[\w-]{1,128}\.[\w-]{1,1024}\.[\w-]{43}$/.test(token)) return null;
        try {
            if (!jws.verify(token, 'HS256', signingKey)) return null;
            const { header, payload: p } = jws.decode(token);
            const now = Math.floor(clock() / 1000);
            if (header.alg !== 'HS256' || header.typ !== 'JWT' || p.iss !== issuer || p.aud !== audience ||
                typeof p.sub !== 'string' || !/^\d{1,20}$/.test(p.sub) || !valid(p.sid) || !valid(p.jti) ||
                !Number.isSafeInteger(p.iat) || p.iat > now || p.exp !== p.iat + accessSeconds || p.exp <= now) return null;
            return p;
        } catch { return null; }
    }
    async function start(identity, origin) {
        const sid = key(), refresh = key(), now = clock();
        const sealed = seal(sid, { ...identity, origin });
        await store.insert({ sid, refresh_hash: digest(refresh), rotated_ms: now, expires_ms: now + lifetime, sealed });
        return access(sid, identity.profile.id, refresh);
    }
    // A callback can land on a different Render worker than the subsequent
    // exchange. Reserve a short-lived session, with no usable refresh secret,
    // until the originating tab proves possession of its verifier.
    const ticketId = ticket => createHash('sha256').update('login:' + ticket).digest('base64url');
    const binding = (origin, ticket, challenge) => digest(JSON.stringify(['login', origin, ticket, challenge]));
    async function issueLogin(identity, origin, challenge) {
        if (!valid(challenge) || !origin) throw new Error('Invalid login flow');
        const ticket = key(), sid = ticketId(ticket), now = clock();
        await store.insert({ sid, refresh_hash: binding(origin, ticket, challenge),
            rotated_ms: now, expires_ms: now + 90_000, sealed: seal(sid, { ...identity, origin }) });
        return ticket;
    }
    async function redeemLogin(ticket, verifier, origin) {
        if (!valid(ticket) || !valid(verifier) || !origin) return null;
        const sid = ticketId(ticket);
        const proof = binding(origin, ticket, createHash('sha256').update(verifier).digest('base64url'));
        const row = await store.find(sid);
        if (!row || row.refresh_hash !== proof || row.expires_ms <= clock()) return null;
        const identity = open(sid, row.sealed);
        if (identity.origin !== origin) return null;
        const next = key(), now = clock();
        // A failed read never spends the ticket. The conditional UPDATE
        // admits at most one exchange across processes and tabs.
        if (!await store.rotate(sid, proof, digest(next), now, now + lifetime)) return null;
        return access(sid, identity.profile.id, next);
    }
    async function revoke(sid) {
        await store.remove(sid);
        cache.delete(sid);
    }
    async function fetchMember(row) {
        const { sid } = row;
        let identity = open(sid, row.sealed);
        try {
            if (identity.expiresAt > clock() + 30_000) {
                try { return await membership(identity); }
                catch (err) { if (!err.expired) throw err; }
            }
            const renewed = await store.renew(sid, row.sealed, async () => seal(sid, await renew(identity)));
            if (!renewed) return null;
            identity = open(sid, renewed);
            return await membership(identity);
        } catch (err) {
            if (!err.expired) throw err;
            await revoke(sid);
            return null;
        }
    }
    async function member(row, force) {
        const { sid } = row;
        if (pending.has(sid)) return pending.get(sid);
        const previous = cache.get(sid);
        if (force || !previous || previous.until <= clock()) {
            cache.delete(sid);
            pending.set(sid, fetchMember(row).then(async user => {
                // A logout on another worker may have raced the Discord request.
                if (!user || !((await store.find(sid))?.expires_ms > clock())) return null;
                cache.set(sid, { user, until: clock() + (user.inGuild ? 30_000 : 3_000) });
                return user;
            }).finally(() => pending.delete(sid)));
            return pending.get(sid);
        }
        return previous.user;
    }
    async function userFor(token, { refreshRoles = false } = {}) {
        const claims = verify(token);
        if (!claims) return null;
        const row = await store.find(claims.sid);
        if (!row || row.expires_ms <= clock()) return null;
        const user = await member(row, refreshRoles);
        if (!user || user.id !== claims.sub || claims.exp * 1000 <= clock()) return null;
        return { ...user, roles: [...user.roles] };
    }
    async function refresh(sid, value, origin) {
        if (!valid(sid) || !valid(value)) return null;
        const row = await store.find(sid);
        if (!row || row.expires_ms <= clock()) return null;
        const identity = open(sid, row.sealed);
        if (identity.origin !== origin) return null;
        const hash = digest(value);
        if (row.refresh_hash !== hash) {
            return row.previous_hash === hash && clock() - row.rotated_ms < 30_000 ? { stale: true } : null;
        }
        // A refresh rotates a website credential. Every protected request
        // still goes through userFor, and sensitive writes force new roles.
        // Do not require two Discord calls to restore a valid browser session.
        if (identity.expiresAt <= clock() + 30_000 && !await member(row, true)) return null;
        const next = key(), now = clock();
        if (!await store.rotate(sid, hash, digest(next), now, now + lifetime)) return { stale: true };
        return access(sid, identity.profile.id, next);
    }
    async function logout(sid, value, token, origin) {
        if (!valid(sid)) return false;
        const row = await store.find(sid);
        if (!row) return true;
        if (open(sid, row.sealed).origin !== origin) return false;
        if (verify(token)?.sid !== sid && !(valid(value) && row.refresh_hash === digest(value))) return false;
        await revoke(sid);
        return true;
    }
    async function sweep() {
        const now = clock();
        for (const [sid, entry] of cache) if (entry.until <= now) cache.delete(sid);
        await store.sweep(now);
    }
    return { start, issueLogin, redeemLogin, verify, userFor, refresh, logout, sweep };
}

module.exports = { createBrowserSessions, lifetime };
