'use strict';

// Only the website VPS runs this process. It has no application DB, bot token,
// game admin credentials or direct browser mutation routes.
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const mysql = require('mysql2/promise');
const { modules, catalog, charName } = require('../mdt/catalog');
const store = require('../mdt/store');

// Department-level read access cannot satisfy a citizen-specific restriction.
// All restrictions on linked reports, cases and SOPs stay in the MDT catalog.
const department = Object.freeze({ job: 'police', citizenId: null });
const error = (status, code, message) => new store.MdtError(status, code, message);
const unavailable = () => error(503, 'unavailable', 'FiveM records are unavailable. Please try again.');
const str = value => String(value ?? '').trim();

function connection(env) {
    const { PD_READER_HOST: host, PD_READER_SCHEMA: database, PD_READER_USER: user,
        PD_READER_PASSWORD: password } = env;
    const port = Number(env.PD_READER_PORT || 3306);
    const writer = env.PD_SITE_WRITES==='true';
    if (!host || !database || user !== (writer?'lsr_pd_site':'lsr_pd_reader') || !password || !Number.isInteger(port) ||
        port < 1 || port > 65535) throw new Error('Invalid game reader configuration');
    const ca = env.PD_READER_CA?.replace(/\\n/g, '\n');
    const plaintext = env.PD_READER_ALLOW_PLAINTEXT_READS === 'yes';
    if (writer && plaintext && env.PD_SITE_ALLOW_PLAINTEXT_WRITES!=='yes') throw new Error('Database TLS required for editing');
    if (plaintext && ca) throw new Error('Remove the plaintext option before setting a CA');
    return { host, port, database, user, password, charset: 'utf8mb4', flags: '-LOCAL_FILES',
        ssl: plaintext ? false : { rejectUnauthorized: true, verifyIdentity: true, ca },
        multipleStatements: false, supportBigNumbers: true, bigNumberStrings: true,
        connectionLimit: 4, queueLimit: 12, connectTimeout: 6000, idleTimeout: 30000 };
}

async function authorize(authorization, request = fetch) {
    const login = () => error(401, 'signed_out', 'Sign in with Discord again.');
    if (!/^Bearer (?:[\w-]{43}|[\w-]{1,128}\.[\w-]{1,1024}\.[\w-]{43})$/.test(authorization || '')) throw login();
    const response = await request('https://lsreborn-backend.onrender.com/api/auth/me', {
        headers: { Authorization: authorization }, redirect: 'error', signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) throw login();
        throw error(503, 'verification', 'Discord verification is unavailable. Please retry.');
    }
    const user = await response.json();
    if (!/^\d{17,20}$/.test(user?.id || '') || user.inGuild !== true || user.isPDManagement !== true)
        throw error(403, 'denied', 'PD management role required.');
}

function units(value) {
    try {
        const items = JSON.parse(value);
        return Array.isArray(items) ? items.filter(v => typeof v === 'string' && v.trim()).map(str) : [];
    } catch { return []; }
}
async function roster(conn, writable=false) {
    // Roster slots and saved police jobs are separate in this installation.
    // Neither a matching display name nor a callsign proves character identity.
    const positions = await store.query(conn,
        'SELECT o.id,'+(writable?'o.revision,':'')+'d.name AS department,o.callsign,o.rank_name AS rankName,o.officer_name AS icName,' +
        'o.badge,o.status,o.divisions FROM lsr_pd_roster_officers o JOIN lsr_pd_roster_departments d ' +
        "ON d.id=o.department_id WHERE d.name IN ('LSPD','BCSO','SASP') ORDER BY d.id,o.id");
    const characters = await store.query(conn,
        'SELECT ' + charName('p') + ' AS icName,m.callsign,m.badge_number AS badge,' +
        "JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name')) AS job,JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.grade.name')) AS rankName " +
        'FROM players p LEFT JOIN mdt_profiles m ON BINARY p.citizenid=BINARY m.citizenid ' +
        "WHERE JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name'))=? ORDER BY icName,p.citizenid", [department.job]);
    return {
        updatedAt: new Date().toISOString(), writable,
        positions: positions.map(p => ({ id: Number(p.id), department: str(p.department), callsign: str(p.callsign),
            revision: p.revision, rank: str(p.rankName) || require('../structure.json').find(s=>s.department===p.department && s.callsign===p.callsign)?.rank || '',
            icName: str(p.icName), badge: str(p.badge), status: str(p.status), units: units(p.divisions) })),
        characters: characters.map(p => ({ icName: str(p.icName), callsign: str(p.callsign),
            rank: str(p.rankName), job: str(p.job), badge: str(p.badge) }))
    };
}

async function read(pool, operation) {
    const conn = await pool.getConnection();
    let reusable = false;
    try {
        await conn.query({ sql: 'START TRANSACTION READ ONLY', timeout: 7000 });
        try { return await operation(conn); }
        finally {
            await conn.query({ sql: 'ROLLBACK', timeout: 7000 });
            reusable = true;
        }
    } finally {
        if (reusable) conn.release();
        else conn.destroy();
    }
}

async function mdt(conn, key, id, query, actor=department) {
    if (!Object.hasOwn(modules, key)) throw store.missing();
    const m = modules[key];
    if (id !== undefined) {
        if (!id || id.length > 128 || /[\/\x00-\x1f\x7f]/.test(id)) throw store.missing();
        const row = await store.rowFor(conn, m, actor, id);
        return store.detail(conn,m,row);
    }
    const { q = '', page = '1' } = query;
    if (typeof q !== 'string' || q.length > 120 || typeof page !== 'string' || !/^[1-9]\d{0,3}$/.test(page))
        throw store.invalid('Use a shorter query and a valid page.');
    return store.list(conn, m, actor, q.trim(), Number(page));
}

function appFor(pool, request = fetch, key=null) {
    const app = express();
    app.set('trust proxy', 'loopback');
    app.disable('x-powered-by');
    app.disable('etag');
    app.use((req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        if (req.method !== 'GET' && !(key && req.method==='POST' && req.path==='/internal'))
            return res.set('Allow','GET').status(405).json({ message: 'Use the website API to edit records.' });
        next();
    });
    app.use(rateLimit({ windowMs: 60000, limit: 180, legacyHeaders: false, standardHeaders: true,
        message: { message: 'Please wait before retrying.' } }));
    if(key)app.post('/internal',express.raw({type:'application/json',limit:'128kb',inflate:false}),
        require('./writeService').handler({pool,key,read,roster,mdt}));
    app.use(async (req, res, next) => { await authorize(req.get('authorization'), request); next(); });
    app.get('/game-roster', async (req, res) => res.json(await read(pool, roster)));
    app.get('/mdt', async (req, res) => {
        if(key) return res.json({configured:true,writable:true,mode:'department-edit',
            modules:await read(pool,require('./mdtWriter').writeCatalog)});
        await read(pool, conn => store.query(conn, 'SELECT id FROM mdt_reports LIMIT 0'));
        res.json({ configured: true, writable: false, mode: 'department-read',
            modules: catalog().map(({ key, label }) => ({ key, label })) });
    });
    app.get(['/mdt/:key','/mdt/:key/:id'], async (req, res) => {
        res.json(await read(pool, conn => mdt(conn, req.params.key, req.params.id, req.query)));
    });
    app.use((req, res) => res.status(404).json({ message: 'Unknown department request.' }));
    app.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        if (['ER_DUP_ENTRY','ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(err.code))err=store.conflict();
        if (!(err instanceof store.MdtError)) {
            console.warn('[PD reader]', /^[A-Z_0-9]{1,64}$/.test(err.code) ? err.code : 'unavailable');
            err = unavailable();
        }
        res.status(err.status).json({ code: err.code, message: err.message });
    });
    return app;
}

if (require.main === module) {
    const pool = mysql.createPool(connection(process.env));
    const key=process.env.PD_SITE_WRITES==='true'?Buffer.from(process.env.PD_SITE_KEY||'','hex'):null;
    if (key && key.length!==32) throw new Error('Missing site signing key');
    const server = appFor(pool,fetch,key).listen(38721, '127.0.0.1');
    process.on('SIGTERM', () => server.close(() => pool.end()));
}
module.exports = { appFor, connection, roster, mdt, read, authorize };
