const { createHash, randomBytes } = require('node:crypto');
const { loadUser } = require('./discord');

const randomKey = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const isKey = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value);

// One Render instance. Nothing here depends on the availability of the application DB.
// Never evict an active user to admit another. A restart requires a fresh Discord login.
function createSessions({ clock = Date.now, refresh = loadUser, limit = 5000, onConcurrent } = {}) {
    const tickets = new Map();
    const sessions = new Map();
    let nextReport = 0;

    // A private operational signal, never a list of visitors. Count successful
    // member requests, ignoring duplicate tabs, expired grants and signed-out users.
    function observe(session) {
        if (!onConcurrent || !session.user.inGuild) return;
        const now = clock();
        session.lastSeen = now;
        if (now < nextReport || sessions.size < 2) return;
        for (const other of sessions.values()) {
            if (other.user?.inGuild && other.user.id !== session.user.id &&
                other.expiresAt > now && other.lastSeen > now - 60000) {
                nextReport = now + 60000;
                onConcurrent();
                break;
            }
        }
    }

    function sweep() {
        const now = clock();
        for (const store of [tickets, sessions]) {
            for (const [key, value] of store) {
                if (value.expiresAt <= now) store.delete(key);
            }
        }
    }

    function issue(identity, challenge) {
        if (tickets.size >= 1000) sweep();
        if (tickets.size >= 1000) throw new Error('Login queue full');
        const ticket = randomKey();
        tickets.set(digest(ticket), { identity, challenge, expiresAt: clock() + 90_000 });
        return ticket;
    }

    // Check and consume synchronously before the first await, even for parallel requests.
    function consume(ticket, verifier, origin) {
        if (!isKey(ticket) || !isKey(verifier)) return null;
        const key = digest(ticket);
        const entry = tickets.get(key);
        if (!entry || entry.expiresAt <= clock() || entry.challenge !== digest(verifier)) return null;
        if (origin && entry.identity.origin && origin !== entry.identity.origin) return null;
        tickets.delete(key);
        return entry.identity;
    }
    function exchange(ticket, verifier) {
        const identity = consume(ticket, verifier);
        return identity ? temporary(identity) : null;
    }
    function temporary(identity) {
        if (sessions.size >= limit) sweep();
        if (sessions.size >= limit) throw new Error('Session capacity reached');
        const token = randomKey();
        sessions.set(digest(token), identity);
        return token;
    }

    function lookup(token) {
        if (!isKey(token)) return null;
        const key = digest(token);
        const session = sessions.get(key);
        if (!session || session.expiresAt <= clock()) {
            sessions.delete(key);
            return null;
        }
        return session;
    }

    function userId(token) {
        return lookup(token)?.profile?.id;
    }

    async function userFor(token, { refreshRoles = false } = {}) {
        const session = lookup(token);
        if (!session) return null;
        const key = digest(token);
        if (refreshRoles || !session.user || session.refreshAt <= clock()) {
            // Coalesce simultaneous page requests for one session only.
            session.loading ??= refresh(session).then(user => {
                session.user = user;
                session.refreshAt = clock() + (user.inGuild === false ? 3_000 : 30_000);
            }).finally(() => { delete session.loading; });
            try {
                await session.loading;
            } catch (error) {
                if (!error.expired) throw error;
                sessions.delete(key);
                return null;
            }
        }
        if (!sessions.has(key) || session.expiresAt <= clock()) return null;
        observe(session);
        return { ...session.user, roles: [...session.user.roles] };
    }

    function revoke(token) {
        if (isKey(token)) sessions.delete(digest(token));
    }

    return { issue, consume, temporary, exchange, userFor, userId, revoke, sweep };
}

const sessions = createSessions({
    onConcurrent: () => console.info('[AUTH] Distinct active member sessions verified within 60s')
});
setInterval(sessions.sweep, 60_000).unref();
let durable;
function browser() {
    if (durable) return durable;
    const secret = (process.env.AUTH_SESSION_SECRET || process.env.DISCORD_CLIENT_SECRET || '').trim();
    if (secret.length < 24) throw new Error('Missing session key');
    const store = require('./browserStore').browserStore(require('../db'));
    durable = require('./browserSessions').createBrowserSessions({
        store, secret, issuer: process.env.BACKEND_URL?.trim() || 'lsreborn'
    });
    setInterval(() => durable.sweep().catch(() => console.warn('[AUTH] Session cleanup deferred')), 300000).unref();
    return durable;
}
const legacy = { ...sessions };
sessions.userFor = (token, opts) => token?.includes('.') ? browser().userFor(token, opts) : legacy.userFor(token, opts);
sessions.userId = token => {
    try { return token?.includes('.') ? browser().verify(token)?.sub : legacy.userId(token); }
    catch { return undefined; }
};
module.exports = { sessions, browser, createSessions, isKey, randomKey };
