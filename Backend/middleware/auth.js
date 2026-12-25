const { sessions } = require('../auth/sessions');
const { randomBytes } = require('node:crypto');

function bearer(req) {
    return /^Bearer ([\w-]{43}|[\w-]{1,128}\.[\w-]{1,1024}\.[\w-]{43})$/i.exec(req.get('Authorization') || '')?.[1];
}

// The rate limiter only needs a verified account key, never a Discord lookup.
function sessionUserId(req) {
    return sessions.userId(bearer(req));
}

function unavailable(res, err, phase) {
    const discord = err?.dependency === 'discord';
    const code = discord ? 'discord_unavailable' : 'session_store_unavailable';
    const retry = Math.max(1, Math.ceil(err?.retryAfter || 3));
    const incident = randomBytes(6).toString('hex');
    // Never log credentials, session IDs, account IDs, URLs or raw provider errors.
    const detail = discord ? err.status || 'network' :
        (/^[A-Z0-9_]{1,36}$/.test(err?.code || '') ? err.code : 'unavailable');
    console.warn('[AUTH]', incident, phase, code, detail);
    const message = discord
        ? 'Discord verification is temporarily unavailable. Please retry shortly.'
        : 'Session storage is temporarily unavailable. Please retry shortly.';
    return res.set('Retry-After', String(retry)).status(503).json({ code, message, incident, retryAfter:retry });
}
function expired(res) {
    return res.status(401).json({ code:'session_expired', message:'Please sign in with Discord again.' });
}

async function identifySession(req, res, next, options = {}) {
    res.set('Cache-Control', 'private, no-store');
    try {
        req.user = await sessions.userFor(bearer(req), options);
    } catch (error) {
        return unavailable(res, error, 'verify');
    }
    if (!req.user) return expired(res);
    next();
}

function isAuthenticated(req, res, next, options = {}) {
    return identifySession(req, res, () => {
        if (!req.user.inGuild) return res.status(403).json({ message: 'Join the LSReborn Discord server first.' });
        next();
    }, options);
}

module.exports = { isAuthenticated, identifySession, bearer, sessionUserId, unavailable, expired };
