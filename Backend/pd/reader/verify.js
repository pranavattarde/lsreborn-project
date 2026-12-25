'use strict';
// Run locally on the application server with the reader environment. Prints
// only counts and outcome codes, never player names, report text or credentials.
const mysql = require('mysql2/promise');
const { connection, read, mdt, roster } = require('./index');
const { modules } = require('../mdt/catalog');
const writable = process.env.PD_SITE_WRITES === 'true';
const jobs = require('./jobSync').enabled();
const grants = require('./permissions')(writable,jobs);

async function verify(pool) {
    await read(pool, async conn => {
        const [permissions] = await conn.query('SHOW GRANTS');
        const scopes = permissions.map(p => String(Object.values(p)[0]));
        if (scopes.some(p => (!/^GRANT ((SELECT|INSERT|UPDATE) \(|USAGE ON )/i.test(p) &&
            !(jobs && /^GRANT EXECUTE ON PROCEDURE .*lsr_pd_set_job. TO /i.test(p))) || /WITH GRANT OPTION/i.test(p)))
            throw new Error('Unexpected account permissions');
        const [fields] = await conn.query('SELECT table_name AS t, column_name AS c, privilege_type AS v FROM information_schema.column_privileges WHERE table_schema=DATABASE()');
        const allowed = new Set(Object.entries(grants).flatMap(([t,verbs]) =>
            Object.entries(verbs).flatMap(([v,cols]) => cols.split(' ').map(c => [t,c,v].join('.').toLowerCase()))));
        const actual = new Set(fields.map(f => [f.t,f.c,f.v].join('.').toLowerCase()));
        if (allowed.size !== actual.size || [...actual].some(f => !allowed.has(f)))
            throw new Error('Column permissions mismatch');
        console.log('Verified',actual.size,'column permissions across',Object.keys(grants).length,'tables');
        if (writable) {
            await require('./mdtWriter').writeCatalog(conn);
            await require('./writeService').history(conn);
        }
        const data = await roster(conn,writable);
        if (writable && data.positions.some(p=>!p.rank || !Number.isInteger(p.revision))) throw Error('Invalid roster mapping');
        console.log('Positions', data.positions.length, 'filled', data.positions.filter(s => s.icName).length,
            'police characters', data.characters.length);
        for (const key of Object.keys(modules)) {
            try {
                const list = await mdt(conn, key, undefined, {});
                await mdt(conn, key, undefined, {q:'LSR', page:'1'});
                if (list.items.length) {
                    const record = await mdt(conn, key, list.items[0].id, {});
                    if (!Array.isArray(record.details)) throw new Error('Missing details');
                }
                console.log(key, 'OK', list.items.length, list.hasMore ? 'more' : '');
            } catch (e) {
                console.error(key, 'failed', e.code || 'failure');
                process.exitCode = 1;
            }
        }
    });
}
if (require.main === module) {
    const pool = mysql.createPool(connection(process.env));
    verify(pool).catch(e => {
        console.error('Reader check failed', e.code || 'check grants');
        process.exitCode = 1;
    }).finally(() => pool.end());
}
