'use strict';

const express = require('express');
const mysql = require('mysql2/promise');
const path = require('node:path');
const { modules, catalog } = require('./catalog');
const store = require('./store');

// Separate from the applications database. Never guess credentials, roles, jobs or players.
function settings(env) {
    const { PD_MDT_DB_HOST: host, PD_MDT_DB_SOCKET: socketPath, PD_MDT_DB_USER: user,
        PD_MDT_DB_PASSWORD: password, PD_MDT_DB_NAME: database } = env;
    const port = Number(env.PD_MDT_DB_PORT || 3306);
    if (!user || !password || !database || (!host === !socketPath) ||
        !Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (socketPath && (process.platform === 'win32' || !path.posix.isAbsolute(socketPath))) return null;
    const local = env.PD_MDT_DB_LOCAL === 'true';
    if (local && !['127.0.0.1','::1','localhost'].includes(host)) return null;
    let jobs, actors;
    try {
        jobs = JSON.parse(env.PD_MDT_JOBS_JSON);
        actors = JSON.parse(env.PD_MDT_ACTORS_JSON);
    } catch { return null; }
    if (!Array.isArray(jobs) || !jobs.length || !jobs.every(job => typeof job === 'string' && /^[\w-]{1,64}$/.test(job)) ||
        !actors || Array.isArray(actors) || typeof actors !== 'object' || !Object.keys(actors).length ||
        Object.entries(actors).some(([key, value]) => !/^\d{17,20}$/.test(key) ||
            typeof value !== 'string' || !/^[\w-]{1,64}$/.test(value)) ||
        new Set(Object.values(actors)).size !== Object.keys(actors).length) return null;
    const ssl = local || socketPath ? undefined : {
        ca: env.PD_MDT_DB_CA?.replace(/\\n/g, '\n'), rejectUnauthorized: true, verifyIdentity: true
    };
    const connection = {
        ...(socketPath ? { socketPath } : { host, port }), user, password, database, ssl,
        serverPublicKey: env.PD_MDT_DB_SERVER_PUBLIC_KEY?.replace(/\\n/g, '\n'),
        charset: 'utf8mb4', supportBigNumbers: true, bigNumberStrings: true,
        connectionLimit: 4, queueLimit: 12, connectTimeout: 5000, multipleStatements: false
    };
    return { jobs, actors, connection, writable: env.PD_MDT_WRITES === 'true' };
}

function createMdtRouter({ getActor, env = process.env, makePool = mysql.createPool }) {
    const config = settings(env);
    const router = express.Router();
    let pool;
    router.stop = async () => { if (pool) await pool.end(); };

    // This router is mounted after the website's fresh Discord management-role check.
    router.use((req, res, next) => {
        res.set('Cache-Control', 'private, no-store');
        next();
    });
    async function handle(req, res) {
        const { key, id } = req.params;
        const writing = ['POST', 'PATCH'].includes(req.method);
        const discordId = await getActor(req);
        if (typeof discordId !== 'string' || !/^\d{17,20}$/.test(discordId)) throw store.restricted();
        if (!config) {
            if (!key) return res.json({ configured: false, writable: false, modules: catalog() });
            throw new store.MdtError(503, 'not_configured', 'The game database is not connected.');
        }
        const citizenId = config.actors[discordId];
        if (!citizenId) throw store.restricted();
        if (key && !Object.hasOwn(modules, key)) throw store.missing();
        if (id && (id.length > 128 || /[\x00-\x1f]/.test(id))) throw store.missing();
        if (writing && !config.writable) throw store.noWrite();
        if (writing && (!req.is('application/json') || Object.keys(req.body || {}).some(k =>
            k !== 'values' && !(id && k === 'version')))) throw store.invalid('Expected a JSON form.');
        const q = req.query.q ?? '';
        const page = req.query.page ?? '1';
        if (typeof q !== 'string' || q.length > 120 || typeof page !== 'string' || !/^[1-9][0-9]{0,3}$/.test(page)) {
            throw store.invalid('Use a shorter query and a valid page.');
        }

        pool ??= makePool(config.connection);
        const conn = await pool.getConnection();
        let tx = false;
        try {
            if (writing) {
                await conn.beginTransaction();
                tx = true;
            }
            const actor = await store.actorFor(conn, citizenId, config.jobs, writing);
            actor.discordId = discordId;
            const m = modules[key];
            let data;
            if (!key) {
                const tags = config.writable ? await store.tagsFor(conn) : [];
                data = { configured: true, writable: config.writable, modules: catalog(tags) };
            } else if (writing) {
                const tags = key === 'reports' && !id ? await store.tagsFor(conn) : [];
                const fields = catalog(tags).find(module => module.key === key)[id ? 'editFields' : 'createFields'];
                data = await store.save(conn, key, actor, fields, req.body, id);
                await conn.commit();
                tx = false;
            } else if (id) {
                data = await store.detail(conn, m, await store.rowFor(conn, m, actor, id));
            } else {
                data = await store.list(conn, m, actor, q.trim(), Number(page));
            }
            res.status(writing && !id ? 201 : 200).json(data);
        } finally {
            if (tx) {
                try { await conn.rollback(); }
                catch { conn.destroy(); }
            }
            conn.release();
        }
    }

    router.get('/', handle);
    router.get('/:key', handle);
    router.get('/:key/:id', handle);
    router.post('/:key', handle);
    router.patch('/:key/:id', handle);
    router.use((err, req, res, next) => {
        if (res.headersSent) return next(err);
        // A game DB outage must not affect health or sessions on the applications DB.
        if (['ER_DUP_ENTRY','ER_LOCK_DEADLOCK','ER_LOCK_WAIT_TIMEOUT'].includes(err.code)) err = store.conflict();
        if (err.code === 'ER_DATA_TOO_LONG') err = store.invalid('One value exceeds the game database column limit.');
        if (!(err instanceof store.MdtError)) {
            console.warn('[PD MDT] Request failed', err.code || 'connection_error');
            err = new store.MdtError(503, 'unavailable', 'The game MDT is unavailable. Refresh before retrying a save.');
        }
        res.status(err.status).json({ code: err.code, error: err.message, message: err.message });
    });
    return router;
}
module.exports = { createMdtRouter, settings };
