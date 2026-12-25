const { sessions } = require('../auth/sessions');

function bearer(req) {
    return /^Bearer ([\w-]{43}|[\w-]{1,128}\.[\w-]{1,1024}\.[\w-]{43})$/i.exec(req.get('Authorization') || '')?.[1];
}

// The rate limiter only needs a verified account key, never a Discord lookup.
function sessionUserId(req) {
    return sessions.userId(bearer(req));
}

async function identifySession(req, res, next, options = {}) {
    res.set('Cache-Control', 'private, no-store');
    try {
        req.user = await sessions.userFor(bearer(req), options);
    } catch {
        return res.status(503).json({ message: 'Discord verification is temporarily unavailable. Please retry.' });
    }
    if (!req.user) return res.status(401).json({ message: 'Please sign in with Discord again.' });
    next();
}

function isAuthenticated(req, res, next, options = {}) {
    return identifySession(req, res, () => {
        if (!req.user.inGuild) return res.status(403).json({ message: 'Join the LSReborn Discord server first.' });
        next();
    }, options);
}

module.exports = { isAuthenticated, identifySession, bearer, sessionUserId };
