'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

test('confirmed game changes only enqueue SALE updates for verified Discord ownership changes', async t => {
    Object.assign(process.env, { NODE_ENV: 'test', PD_WORKSPACE: 'live', PD_MDT_TRANSPORT: 'bridge',
        PD_NATIVE_ROSTER: 'true', PD_BACKUP_ENABLED: 'false', LSR_GOV_ENABLED: 'false' });
    const sql = new DatabaseSync(':memory:');
    t.after(() => sql.close());
    // Exercise real registry transactions without a network or application credentials.
    const db = {
        isPostgres: true, getConnection: async () => db, release() {},
        beginTransaction: () => sql.exec('BEGIN IMMEDIATE'), commit: () => sql.exec('COMMIT'),
        rollback: () => sql.exec('ROLLBACK'),
        async query(statement, values = []) {
            if (statement.includes('information_schema.columns')) return [[]];
            const stmt = sql.prepare(statement.replace(/ FOR UPDATE/g,''));
            if (/^SELECT/i.test(statement.trim())) return [stmt.all(...values)];
            return [{ affectedRows: stmt.run(...values).changes }];
        }
    };
    const dbPath = require.resolve('../db');
    require.cache[dbPath] = { id:dbPath, filename:dbPath, loaded:true, exports:db };
    const inbound = require('../pd/inbound');
    const storage = require('../pd/storage');
    const book = require('../pd/book');
    const { roster } = require('../pd/personnel');
    await storage.initialize();
    await require('../pd/operations').initialize();
    await require('../audit').initializeAudit(db);
    await inbound.initialize();
    const tabs = (await book.read()).tabs;
    const row = sign => tabs[1].rows.find(r => r.values.D === sign).values;
    Object.assign(row('272'), { F:'Legacy Officer', H:'1018', J:'Leave' });
    tabs[7].rows.push({ n:4, values:{ B:'Former Officer', C:'1017', D:'200000000000000000' } });
    await book.importOnce(tabs);
    const read = async sign => {
        const { rows, officers, pending } = await storage.nativeRecords();
        return roster(rows, officers, pending).find(s => s.callsign === sign);
    };
    const unit = { department:'LSPD', rank:'Officer', callsign:'270', icName:'New Officer',
        citizenId:'C1', badge:'1015', sex:'M' };
    const promote = { ...unit, callsign:'260', rank:'Senior Officer' };
    let time = Date.now();
    const apply = (positions, departures = [], stamp = ++time) => inbound.reconcile({
        jobSync:true, positions, departures, updatedAt:new Date(stamp).toISOString()
    });
    const stale = time;
    const missing = { ...unit, citizenId:'' };
    const former = { ...unit, citizenId:'C2', badge:'1017', callsign:'271', icName:'Other Officer' };
    const occupant = { ...unit, citizenId:'C3', badge:'1018', callsign:'272', icName:'Different Officer' };
    assert.deepEqual(await apply([missing]), { matched:0, conflicts:0, changed:0 });
    assert.deepEqual(await apply([unit,former,occupant]), { matched:1, conflicts:2, changed:1 });
    assert.equal((await read('272')).officer.icName,'Legacy Officer');
    const slot = await read('270');
    assert.equal(slot.linkable,true);
    assert.equal(slot.officer.discordId,null);
    assert.equal((await apply([unit])).changed,0);
    assert.equal((await apply([promote],[],stale)).changed,0);
    assert.equal((await apply([promote])).changed,1);
    assert.equal((await read('270')).state,'available');
    assert.equal((await read('260')).officer.badge,1015);
    assert.equal((await apply([])).changed,0);
    assert.equal((await apply([{...unit,citizenId:'C4'}])).conflicts,1);

    const discord = '200000000000000005';
    await storage.locked(async ({conn,b}) => {
        const position = b.tabs[1].rows.find(r => r.values.D==='260').values;
        Object.assign(position, { I:discord, J:'Suspended', K:'1' });
        await book.save(conn,b);
        await conn.query('INSERT INTO pd_officers(discord_id,citizen_id,badge,callsign,department,rank_name,ic_name,sex,strikes) VALUES(?,?,?,?,?,?,?,?,?)',
            [discord,unit.citizenId,1015,'260','LSPD','Senior Officer',unit.icName,'M',2]);
    });
    const pending = JSON.stringify({id:'delivery',callsign:'260',previous:{callsign:'270'},citizenId:unit.citizenId});
    await db.query('INSERT INTO pd_decisions(seq_no,event_id,payload) VALUES(1,?,?)',['delivery',pending]);
    await db.query('UPDATE pd_registry SET revision=1 WHERE id=1');
    await db.query("INSERT INTO pd_delivery(event_id,destination,state,attempts,due_ms) VALUES('delivery','native','pending',0,0)");
    assert.equal((await apply([unit])).changed,0);
    await db.query("UPDATE pd_delivery SET state='sent'");
    assert.equal((await apply([unit])).changed,1);
    assert.equal((await read('270')).officer.discordId,discord);
    assert.equal((await read('270')).status,'Suspended');
    assert.equal((await read('270')).officer.strikes,2);
    const fired = { ...unit, previousCallsign:'270', badge:1015 };
    assert.equal((await apply([], [{...fired,previousCallsign:'271'}])).conflicts,1);
    assert.equal((await apply([], [fired])).changed,1);
    assert.equal((await apply([], [fired])).changed,0);
    assert.equal((await read('270')).state,'available');
    assert.equal((await apply([promote])).changed,1);
    assert.equal((await read('260')).officer.strikes,2);
    assert.equal((await read('260')).officer.badge,1015);
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM pd_delivery').get().n,3);
    const roles=sql.prepare("SELECT payload FROM pd_delivery JOIN pd_decisions USING(event_id) WHERE destination='sale' ORDER BY seq_no").all();
    assert.deepEqual(roles.map(r=>{const e=JSON.parse(r.payload);return [e.discordId,e.roleChange];}),[[discord,'remove'],[discord,'grant']]);
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM pd_native_identity').get().n,0);
});
