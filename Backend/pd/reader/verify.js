'use strict';
// Run locally on the application server with the reader environment. Prints
// only counts and outcome codes, never player names, report text or credentials.
const mysql = require('mysql2/promise');
const { connection, read, mdt, roster } = require('./index');
const { modules } = require('../mdt/catalog');
const grants = require('./columns.json');

async function verify(pool) {
    await read(pool, async conn => {
        const [permissions] = await conn.query('SHOW GRANTS');
        const scopes = permissions.map(p => String(Object.values(p)[0]));
        if (scopes.some(p => !/^GRANT (SELECT \(|USAGE ON )/i.test(p) || /WITH GRANT OPTION/i.test(p)))
            throw new Error('Unexpected account permissions');
        const [fields] = await conn.query('SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema=DATABASE()');
        const allowed = new Set(Object.entries(grants).flatMap(([t,columns]) =>
            columns.split(' ').map(c => (t+'.'+c).toLowerCase())));
        const actual = new Set(fields.map(f => (f.t+'.'+f.c).toLowerCase()));
        if (allowed.size !== actual.size || fields.some(f => !allowed.has((f.t+'.'+f.c).toLowerCase())))
            throw new Error('Column permissions mismatch');
        console.log('Verified read-only access to',actual.size,'fields across',Object.keys(grants).length,'tables');
        const data = await roster(conn);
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
