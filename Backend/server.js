const db = require('./db');
const roleWorker = require('./roleWorker');
const pdInterview = require('./pdInterview');
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { sessionUserId } = require('./middleware/auth');
const { getAllowedOrigins } = require('./origins');

const routers = {
    auth: require('./routes/auth'), forms: require('./routes/forms'),
    management: require('./routes/management'), queue: require('./routes/queue'),
    status: require('./routes/status'), applications: require('./routes/applications'),
    catalog: require('./routes/catalog'), streams: require('./routes/streams'),
    analysis: require('./routes/ApplicationAnalysisController'), pd: require('./routes/pd')
};
const app = express();
const origins = getAllowedOrigins();
app.set('trust proxy', process.env.RENDER === 'true' ? 1 : false);
const release = /^[0-9a-f]{40}$/i.test(process.env.RENDER_GIT_COMMIT || '')
    ? process.env.RENDER_GIT_COMMIT.slice(0, 10) : null;
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: origins, credentials: true }));
app.use(cookieParser());
// A community joining from one shared network must not share a signed-in quota.
// Unrecognized credentials stay in the IP bucket until OAuth has finished.
app.use('/api', rateLimit({ windowMs: 60_000,
    keyGenerator: req => {
        const userId = sessionUserId(req);
        return userId ? 'user:' + userId : 'ip:' + ipKeyGenerator(req.ip);
    },
    limit: req => sessionUserId(req) ? 300 : 3000,
    standardHeaders: 'draft-7',
    legacyHeaders: false, message: { message: 'Too many requests. Please wait a moment.' } }));
app.use('/api/catalog/upload', express.json({ limit: '7mb' }));
app.use('/api/pd/bridge/mdt/result',express.json({limit:'2mb'}));
app.use(express.json({ limit: '256kb' }));
app.use((req, res, next) => {
    if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
        if (req.body == null) req.body = {};
        if (Array.isArray(req.body)) return res.status(400).json({ message: 'Expected a JSON object.' });
    }
    next();
});

let initialized = false;
let stopped = false;
let timer, pending;
function scheduleCheck(delay) {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(() => { void initialize(); }, delay).unref();
}
function initialize() {
    if (pending) return pending;
    pending = (async () => {
        try {
            await db.query({ sql: 'SELECT 1', timeout: 4000 });
            if (!initialized) {
                for (const route of Object.values(routers)) await route.initialize?.();
                console.log('LSReborn database ready.');
                roleWorker.start();
                pdInterview.start();
            }
            initialized = true;
        } catch (err) {
            initialized = false;
            console.warn('Database unavailable, retrying automatically.', err.code || 'initialization failed');
        } finally {
            scheduleCheck(initialized ? 60000 : 15000);
        }
    })().finally(() => { pending = null; });
    return pending;
}
app.get(['/', '/healthz'], (req, res) => {
    res.set('Cache-Control','no-store');
    if (release) res.set('X-LSR-Version',release);
    res.json({ status:'running', database: initialized ? 'ready' : 'unavailable' });
});
app.get(['/readyz', '/db-test'], (req, res) => {
    res.set('Cache-Control','no-store').status(initialized ? 200 : 503).json({ ready: initialized });
});
function unavailable(res) {
    return res.set('Retry-After', '15').status(503).json({
        message: 'The city database is reconnecting. Please retry in a moment.'
    });
}
for (const [name, router] of Object.entries(routers)) {
    if (['forms', 'applications', 'management', 'queue', 'catalog', 'pd'].includes(name)) {
        app.use('/api/' + name, (req, res, next) => initialized ? next() : unavailable(res));
    }
    app.use('/api/' + name, router);
}
app.use((req, res) => res.status(404).json({ message: 'Route not found.' }));
// Express 5 forwards rejected async handlers here, including a failed staff settings lookup.
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.too.large') return res.status(413).json({ message: 'Request too large.' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ message: 'Invalid JSON.' });
    if (err.publicMessage) return res.status(err.status).json({ message: err.publicMessage });
    console.error('Request failed', req.method, req.baseUrl, err.code || 'internal error');
    // One broken socket or an exhausted checkout cannot establish that
    // every route is down. Probe the pool before taking the API offline.
    if (db.isPostgres && /^(08|57P0|25P03|EPIPE|ECONNRESET|ETIMEDOUT|ECONNREFUSED)/.test(err.code)) {
        if (!pending && !stopped) void initialize();
        return unavailable(res);
    }
    if ((db.isPostgres && /^(08|57P0|28P01|3D000|42P01)/.test(err.code)) ||
        ['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ECONNRESET','ETIMEDOUT','PROTOCOL_CONNECTION_LOST',
        'ER_BAD_DB_ERROR','ER_ACCESS_DENIED_ERROR','ER_NO_SUCH_TABLE','HANDSHAKE_SSL_ERROR'].includes(err.code)) {
        initialized = false;
        scheduleCheck(2000);
        return unavailable(res);
    }
    if (err.sqlState || err.message === 'Queue limit reached.' ||
        (db.isPostgres && ['53300','57014','40001','40P01','55P03'].includes(err.code))) return unavailable(res);
    res.status(500).json({ message: 'Unable to complete this request.' });
});

async function stop() {
    stopped = true;
    clearTimeout(timer);
    await pending;
    await roleWorker.stop();
    await pdInterview.stop();
    for (const router of Object.values(routers)) await router.stop?.();
    await db.end();
}
if (require.main === module) {
    const server = app.listen(Number(process.env.PORT || 3001), () => {
        console.log('LSReborn API listening');
        void initialize();
        if (process.env.RENDER === 'true') {
            require('./discordReadiness').checkBot()
                .then(result => console.info('[BOT] Read-only check:', result))
                .catch(() => console.warn('[BOT] Read-only check unavailable'));
        }
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
        server.close(() => stop().catch(() => { process.exitCode = 1; }));
        setTimeout(() => process.exit(1), 25000).unref();
    });
}
module.exports = { app, initialize, stop };
