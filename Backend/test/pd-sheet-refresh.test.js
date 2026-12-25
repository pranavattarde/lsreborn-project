'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');

test('one-time full sheet refresh preserves changes, locks and immutable preimages', async t => {
    Object.assign(process.env, { NODE_ENV:'test', PD_WORKSPACE:'live', PD_MDT_TRANSPORT:'bridge',
        PD_NATIVE_ROSTER:'true', PD_BACKUP_ENABLED:'false', LSR_GOV_ENABLED:'false' });
    const sql = new DatabaseSync(':memory:');
    t.after(() => sql.close());
    const db = {
        isPostgres:true, getConnection:async()=>db, release() {},
        beginTransaction:()=>sql.exec('BEGIN IMMEDIATE'),commit:()=>sql.exec('COMMIT'),rollback:()=>sql.exec('ROLLBACK'),
        async query(statement, values=[]) {
            if (statement.includes('information_schema.columns')) return [[]];
            const stmt = sql.prepare(statement.replace(/ FOR UPDATE/g,''));
            if (/^SELECT/i.test(statement.trim())) return [stmt.all(...values)];
            return [{affectedRows:stmt.run(...values).changes}];
        }
    };
    const dbPath = require.resolve('../db');
    require.cache[dbPath] = { id:dbPath,filename:dbPath,loaded:true,exports:db };
    const storage = require('../pd/storage');
    const book = require('../pd/book');
    const { apply } = require('../pd/sheetRefresh');
    await storage.initialize();
    await require('../audit').initializeAudit(db);
    const previous = (await book.read()).tabs;
    const slot = (tabs,sign) => tabs[1].rows.find(r => Number(r.values.D)===sign).values;
    for (const row of previous[1].rows) for (const k of 'KLMNO') row.values[k]='0';
    slot(previous,270).D = '270.0';
    previous[0].rows[0].values.I='1015.0';
    Object.assign(slot(previous,270), { F:'Historical name', H:'1015.0' });
    previous[1].rows.push({n:66,values:{G:'1'}});
    previous[3].rows.push({n:6,values:{P:'0'}});
    previous[7].rows.push({n:4,values:{F:'Prior'}});
    const base = book.withOpenLspd(previous);
    await book.importOnce(base);
    const fresh = structuredClone(previous);
    Object.assign(slot(fresh,270), {F:'New name',I:'legacy handle'});
    delete slot(fresh,270).H;
    fresh[3].rows[0].values.P='1';
    fresh[7].rows[0].values.F='Revised';
    const report=await apply(fresh,previous);
    assert.ok(Object.values(report).every(Number.isInteger));
    assert.equal(report.applied,1);
    assert.equal(report.lspd,1);
    assert.equal(report.missingBadges,1);
    assert.equal(report.conflicts,0);
    assert.deepEqual((await book.read()).tabs,fresh);
    const backup=sql.prepare('SELECT * FROM pd_sheet_refresh').get();
    assert.deepEqual(JSON.parse(backup.preimage_data),base);
    assert.deepEqual(JSON.parse(backup.previous_data),previous);
    assert.deepEqual(JSON.parse(backup.source_data),fresh);
    for (const k of ['source','previous','preimage']) {
        assert.equal(backup[k+'_digest'],createHash('sha256').update(backup[k+'_data']).digest('hex'));
    }
    const latest=structuredClone(fresh);
    await storage.locked(async ({conn,b}) => {
        const web=slot(b.tabs,271);
        Object.assign(web,{F:'Website edit',H:'1016',I:'100000000000000000'});
        b.tabs[3].rows[0].values.P='Manual';
        await book.save(conn,b);
        await conn.query(`INSERT INTO pd_officers(discord_id,badge,callsign,department,rank_name,ic_name,sex,strikes)
            VALUES(?,1016,'271','LSPD','Officer','Website edit','F',0)`, [web.I]);
        await conn.query("INSERT INTO pd_decisions(seq_no,event_id,payload) VALUES (1,'test',?)",
            [JSON.stringify({callsign:'272',previous:{callsign:'273'}})]);
        await conn.query("INSERT INTO pd_delivery(event_id,destination,state,attempts,due_ms) VALUES('test','native','pending',0,0)");
    });
    const current = await book.read();
    assert.equal((await apply(fresh,previous)).applied,0);
    assert.deepEqual(await book.read(),current);
    for (const sign of [271,272,273,274,275]) slot(latest,sign).F = 'New '+sign;
    slot(latest,274).H = '1016.0';
    latest[7].rows.push({n:5,values:{B:'Another row'}});
    const second = await apply(latest,previous);
    assert.ok(second.conflicts>=5);
    const {tabs} = await book.read();
    assert.equal(slot(tabs,271).F,'Website edit');
    for (const sign of [272,273,274]) assert.equal(slot(tabs,sign).F,undefined);
    assert.equal(slot(tabs,275).F,'New 275');
    assert.equal(tabs[1].rows.at(-1).values.G,'3');
    assert.equal(tabs[3].rows[0].values.P,'Manual');
    assert.equal(tabs[7].rows.at(-1).values.B,'Another row');
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM pd_sheet_refresh').get().n,2);
    const invalid=structuredClone(latest);
    slot(invalid,270).D='271';
    await assert.rejects(apply(invalid,previous),/layout changed/);
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM pd_sheet_refresh').get().n,2);
});
