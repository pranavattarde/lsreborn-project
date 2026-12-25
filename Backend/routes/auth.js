const router = require('express').Router();
const { getAllowedOrigins, parseOrigin } = require('../origins');
const { identify } = require('../auth/discord');
const { sessions, browser, randomKey, isKey } = require('../auth/sessions');
const { lifetime } = require('../auth/browserSessions');
const { identifySession, bearer, unavailable } = require('../middleware/auth');

router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' });
    next();
});

function config() {
    const backend = parseOrigin(process.env.BACKEND_URL ||
        (process.env.NODE_ENV === 'production' ? '' : `http://localhost:${process.env.PORT || 3001}`));
    const origins = getAllowedOrigins();
    if (!backend || !origins.length || !process.env.DISCORD_CLIENT_ID?.trim() || !process.env.DISCORD_CLIENT_SECRET?.trim()) {
        return null;
    }
    return {
        origins, redirectUri: backend + '/api/auth/discord/callback',
        cookie: { path: '/api/auth/discord/callback', httpOnly: true, sameSite: 'lax', secure: backend.startsWith('https:') },
    };
}

router.get('/discord', (req, res) => {
    const settings = config();
    if (!settings) return res.status(503).send('Discord sign-in is not configured.');
    const { challenge, origin } = req.query;
    if (!isKey(challenge) || !settings.origins.includes(origin)) {
        return res.status(400).send('Please start sign-in from the LSReborn website.');
    }
    // Independent cookies prevent two tabs starting sign-in from overwriting each other.
    const state = randomKey();
    res.cookie('lsr_oauth_' + state, { challenge, origin }, { ...settings.cookie, maxAge: 600_000 });
    const params = new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID.trim(),
        redirect_uri: settings.redirectUri,
        response_type: 'code', scope: 'identify guilds.members.read', state,
    });
    res.redirect('https://discord.com/oauth2/authorize?' + params);
});

router.get('/discord/callback', async (req, res) => {
    const settings = config();
    if (!settings) return res.status(503).send('Discord sign-in is not configured.');
    const { code, state } = req.query;
    const cookieName = isKey(state) ? 'lsr_oauth_' + state : null;
    const flow = cookieName && req.cookies?.[cookieName];
    if (cookieName) res.clearCookie(cookieName, settings.cookie);
    if (!isKey(flow?.challenge) || !settings.origins.includes(flow.origin)) {
        return res.redirect(settings.origins[0] + '/?login=expired');
    }
    if (typeof code !== 'string' || !code) return res.redirect(flow.origin + '/?login=cancelled');
    try {
        const identity = await identify(code, settings.redirectUri);
        const ticket = identity.refreshToken
            ? await browser().issueLogin(identity, flow.origin, flow.challenge)
            : sessions.issue({ ...identity, origin: flow.origin }, flow.challenge);
        // Only a short-lived, single-use browser-bound code crosses the redirect.
        res.redirect(flow.origin + '/#ticket=' + ticket);
    } catch (error) {
        console.warn('[AUTH] Sign-in failed', error.dependency === 'discord' ? 'discord' : 'session', error.status || 'unavailable');
        res.redirect(flow.origin + '/?login=unavailable');
    }
});

function cookie(origin) {
    return { httpOnly: true, sameSite: 'lax', secure: origin.startsWith('https:'), path: '/api/auth' };
}
function deliver(res, origin, { sid, refresh, token, expiresAt }) {
    res.cookie('lsr_refresh_' + sid, refresh, { ...cookie(origin), maxAge: lifetime });
    res.json({ token, sessionId: sid, expiresAt });
}

router.post('/exchange', async (req, res) => {
    try {
        const origin = req.get('Origin');
        const { ticket, verifier } = req.body || {};
        const identity = sessions.consume(ticket, verifier, origin);
        if (identity) return res.json({ token: sessions.temporary(identity) });
        if (isKey(ticket) && isKey(verifier) && getAllowedOrigins().includes(origin)) {
            const result = await browser().redeemLogin(ticket, verifier, origin);
            if (result) return deliver(res, origin, result);
        }
        return res.status(401).json({ message:'Sign-in expired. Please try again.' });
    } catch (error) {
        return unavailable(res,error,'exchange');
    }
});

router.get('/me', (req,res,next) => identifySession(req,res,next,{refreshRoles:req.query.refresh==='1'}),
    (req, res) => res.json(req.user));

router.post('/refresh', async (req, res) => {
    const origin = req.get('Origin');
    const sid = req.body?.sessionId;
    if (!getAllowedOrigins().includes(origin) || !req.is('application/json')) return res.sendStatus(403);
    if (!isKey(sid) || !isKey(req.cookies?.['lsr_refresh_' + sid])) return res.sendStatus(401);
    try {
        const next = await browser().refresh(sid, req.cookies['lsr_refresh_' + sid], origin);
        if (!next) return res.sendStatus(401);
        if (next.stale) return res.sendStatus(409);
        deliver(res, origin, next);
    } catch (error) { return unavailable(res,error,'refresh'); }
});

router.post('/logout', async (req, res) => {
    const token = bearer(req);
    const sid = req.body?.sessionId;
    const origin = req.get('Origin');
    if (isKey(sid) || token?.includes('.')) {
        if (!getAllowedOrigins().includes(origin)) return res.sendStatus(403);
        try {
            const id = sid || browser().verify(token)?.sid;
            if (!isKey(id)) return res.sendStatus(401);
            const name = 'lsr_refresh_' + id;
            if (!await browser().logout(id, req.cookies?.[name], token, origin)) return res.sendStatus(401);
            res.clearCookie(name, cookie(origin));
        } catch (error) { return unavailable(res,error,'logout'); }
    }
    sessions.revoke(token);
    res.status(204).end();
});

module.exports = router;
