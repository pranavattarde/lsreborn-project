'use strict';

const { randomBytes, timingSafeEqual } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const express = require('../../Backend/node_modules/express');
const { createMdtRouter, settings } = require('../../Backend/pd/mdt');
const { modules } = require('../../Backend/pd/mdt/catalog');

const bridge = 'https://lsreborn-backend.onrender.com/api/pd/bridge/mdt/';
const loopback = '127.0.0.1';
const invalidConfig = () => new Error('Invalid local MDT database configuration.');
const fields = new Map([
    ['host', 'HOST'], ['server', 'HOST'], ['datasource', 'HOST'], ['port', 'PORT'],
    ['user', 'USER'], ['userid', 'USER'], ['uid', 'USER'], ['username', 'USER'],
    ['pwd', 'PASSWORD'], ['password', 'PASSWORD'], ['database', 'NAME'], ['initialcatalog', 'NAME'],
    ['db', 'NAME'], ['charset', 'CHARSET']
]);

// Read one value, never evaluate server.cfg or forward arbitrary mysql2 options.
function parseConnection(raw) {
    if (typeof raw !== 'string' || raw.length > 8192) throw invalidConfig();
    let line = raw.trim().replace(/^(?:set\s+)?mysql_connection_string(?:\s*=\s*|\s+)/i, '');
    if (/[\r\n\0]/.test(line)) throw invalidConfig();
    if (line.startsWith('"') || line.startsWith("'")) {
        if (line.at(-1) !== line[0]) throw invalidConfig();
        line = line.slice(1, -1);
    }
    const values = {};
    for (const part of line.replace(/;\s*$/, '').split(';')) {
        const at = part.indexOf('=');
        const key = fields.get(part.slice(0, at).replace(/\s/g, '').toLowerCase());
        const value = part.slice(at + 1).trim();
        if (at < 1 || !key || !value || Object.hasOwn(values, key)) throw invalidConfig();
        values[key] = value;
    }
    if (values.CHARSET && values.CHARSET.toLowerCase() !== 'utf8mb4') throw invalidConfig();
    delete values.CHARSET;
    return Object.fromEntries(Object.entries(values).map(([key, value]) => ['PD_MDT_DB_' + key, value]));
}

function localSettings(env, connectionString) {
    const useServer = env.LSR_USE_SERVER_DB === '1';
    const file = env.PD_MDT_CONNECTION_FILE;
    if (env.PD_MDT_DB_SOCKET || useServer !== (connectionString !== undefined) || (useServer && file)) {
        throw invalidConfig();
    }
    let db = env;
    if (useServer) db = parseConnection(connectionString);
    else if (file) {
        try { db = parseConnection(readFileSync(file, 'utf8')); }
        catch { throw invalidConfig(); }
    }
    // Bind localhost to a numeric address even if the host's DNS is misconfigured.
    const local = {
        PD_MDT_DB_LOCAL: 'true',
        PD_MDT_DB_HOST: db.PD_MDT_DB_HOST === 'localhost' ? loopback : db.PD_MDT_DB_HOST,
        PD_MDT_DB_PORT: db.PD_MDT_DB_PORT, PD_MDT_DB_NAME: db.PD_MDT_DB_NAME,
        PD_MDT_DB_USER: db.PD_MDT_DB_USER, PD_MDT_DB_PASSWORD: db.PD_MDT_DB_PASSWORD,
        PD_MDT_DB_SERVER_PUBLIC_KEY: env.PD_MDT_DB_SERVER_PUBLIC_KEY,
        PD_MDT_ACTORS_JSON: env.PD_MDT_ACTORS_JSON, PD_MDT_JOBS_JSON: env.PD_MDT_JOBS_JSON,
        PD_MDT_WRITES: env.PD_MDT_WRITES
    };
    const user = local.PD_MDT_DB_USER;
    if (typeof user !== 'string' || !user.trim() || user.includes('\0') || (!useServer && user.trim().toLowerCase() === 'root')) {
        throw invalidConfig();
    }
    if (!settings(local)) throw new Error('Check local MDT connection, actor and police job settings.');
    return local;
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const badJob = () => new Error('Invalid MDT job.');

// Construct a local path solely from the catalog and one encoded identifier.
function requestPath(item) {
    const { actorId, module: key, recordId, method, query, body, expiresAt } = item;
    if (!only(item, ['id','actorId','module','recordId','method','query','body','expiresAt']) ||
        !Number.isSafeInteger(expiresAt) || typeof actorId !== 'string' || !/^\d{17,20}$/.test(actorId) ||
        (key !== null && (typeof key !== 'string' || !Object.hasOwn(modules, key))) ||
        (recordId !== null && (!key || typeof recordId !== 'string' || !recordId || recordId.length > 128 ||
            /[\/\\\x00-\x1f\x7f]/.test(recordId) || recordId === '.' || recordId === '..')) ||
        !only(query, ['q','page']) ||
        (query.q !== undefined && (typeof query.q !== 'string' || query.q.length > 120)) ||
        (query.page !== undefined && ((typeof query.page !== 'string' && !Number.isInteger(query.page)) ||
            !/^[1-9]\d{0,3}$/.test(query.page)))) throw badJob();
    if (method === 'GET') {
        if (body != null) throw badJob();
    } else {
        if (!key || method !== (recordId ? 'PATCH' : 'POST') ||
            !only(body, recordId ? ['values','version'] : ['values']) || !object(body.values) ||
            (recordId && typeof body.version !== 'string')) throw badJob();
    }
    const params = new URLSearchParams(query).toString();
    return '/' + (key || '') + (recordId ? '/' + encodeURIComponent(recordId) : '') + (params ? '?' + params : '');
}

async function openRouter(env, makePool) {
    const authorization = 'Bearer ' + randomBytes(32).toString('hex');
    const expected = Buffer.from(authorization);
    const router = createMdtRouter({ env, getActor: req => req.get('X-MDT-Actor'), makePool });
    const app = express();
    app.use((req, res, next) => {
        const token = Buffer.from(req.get('Authorization') || '');
        if (token.length !== expected.length || !timingSafeEqual(token, expected)) return res.sendStatus(401);
        next();
    }, express.json({ limit: '256kb' }), router);
    const server = app.listen(0, loopback);
    await once(server, 'listening');
    const origin = 'http://' + loopback + ':' + server.address().port;
    return {
        origin,
        async execute(item, path) {
            const response = await fetch(origin + path, {
                method: item.method, redirect: 'error',
                headers: { Authorization: authorization, 'X-MDT-Actor': item.actorId, 'Content-Type': 'application/json' },
                body: item.method === 'GET' ? undefined : JSON.stringify(item.body)
            });
            const data = await response.json();
            if (!object(data)) throw badJob();
            return { status: response.status, data };
        },
        async close() {
            await new Promise(resolve => server.close(resolve));
            await router.stop();
        }
    };
}

async function createConnector(env, { connectionString, makePool, fetchBridge = fetch } = {}) {
    const secret = env.PD_BRIDGE_SECRET?.trim();
    if (!secret || !/^[\x21-\x7e]{32,}$/.test(secret)) throw new Error('Check the MDT bridge secret.');
    const local = await openRouter(localSettings(env, connectionString), makePool);
    const processed = new Set();
    async function post(endpoint, payload) {
        const response = await fetchBridge(bridge + endpoint, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
            headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (endpoint === 'pull' && response.status === 200) return response.json();
        await response.body?.cancel();
        if (endpoint === 'result' && [200, 410].includes(response.status)) return;
        throw new Error('MDT bridge unavailable.');
    }

    async function poll() {
        const { item } = await post('pull', {});
        if (item === null) return;
        if (!object(item) || typeof item.id !== 'string' || !/^[a-f0-9]{32}$/i.test(item.id)) throw badJob();
        const { id } = item;
        if (processed.has(id) || item.expiresAt <= Date.now()) return;
        let path;
        try { path = requestPath(item); }
        catch { return post('result', { id, status: 400, data: { code: 'invalid', message: 'Invalid MDT job.' } }); }

        // Never replay a claimed operation after a lost response, even if the bridge repeats its ID.
        processed.add(id);
        if (processed.size > 1024) processed.delete(processed.values().next().value);
        let result;
        try { result = await local.execute(item, path); }
        catch {
            result = { status: 503, data: { code: 'unavailable', message: 'Refresh the MDT before retrying a save.' } };
        }
        await post('result', { id, ...result });
    }
    return { poll, close: local.close, origin: local.origin };
}

async function startConnector(env, options) {
    const connector = await createConnector(env, options);
    let timer, active, stopped = false, failed = false;
    function run() {
        active = connector.poll().then(() => {
            failed = false;
        }).catch(() => {
            if (!failed) console.warn('[PD MDT] Bridge unavailable. Check the website and server settings.');
            failed = true;
        }).finally(() => {
            if (!stopped) timer = setTimeout(run, failed ? 5000 : 1000);
        });
    }
    run();
    return async () => {
        stopped = true;
        clearTimeout(timer);
        await active;
        await connector.close();
    };
}

module.exports = { startConnector, parseConnection, createConnector };

if (require.main === module && typeof global.GetConvar !== 'function') {
    startConnector(process.env).then(stop => {
        console.info('[PD MDT] Local connector started.');
        process.once('SIGTERM', stop);
        process.once('SIGINT', stop);
    }).catch(() => {
        console.error('[PD MDT] Cannot start. Check local configuration and loopback access.');
        process.exitCode = 1;
    });
}
