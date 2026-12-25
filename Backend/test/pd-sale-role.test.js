'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

// Exercise the delivery SQL entirely in memory. Every Discord request is intercepted.
const sql = new DatabaseSync(':memory:');
// SQLite JSON_EXTRACT returns an unquoted string already.
sql.function('JSON_UNQUOTE',value=>value);
sql.exec(`CREATE TABLE pd_officers(discord_id TEXT PRIMARY KEY,citizen_id TEXT,badge INT,callsign TEXT);
    CREATE TABLE pd_decisions(event_id TEXT PRIMARY KEY,seq_no INT,payload TEXT);
    CREATE TABLE pd_delivery(event_id TEXT,destination TEXT,state TEXT,issue TEXT,due_ms INT,attempts INT,
        PRIMARY KEY(event_id,destination));`);
const db = {
    getConnection:async()=>db, release(){},
    beginTransaction:()=>sql.exec('BEGIN IMMEDIATE'),commit:()=>sql.exec('COMMIT'),rollback:()=>sql.exec('ROLLBACK'),
    async query(statement, values = []) {
        const stmt=sql.prepare(statement.replace(/ FOR UPDATE/g,''));
        return /^SELECT/i.test(statement.trim()) ? [stmt.all(...values)] : [{affectedRows:stmt.run(...values).changes}];
    }
};
const dbPath=require.resolve('../db');
require.cache[dbPath]={id:dbPath,filename:dbPath,loaded:true,exports:db};
const guild='1322660458888695818', target='1409962915091578920', officer='200000000000000009';
Object.assign(process.env,{NODE_ENV:'test',PD_WORKSPACE:'live',PD_NATIVE_ROSTER:'true',PD_MDT_TRANSPORT:'bridge',
    ACTIVE_BOT_TOKEN:'fake-token',ACTIVE_GUILD_ID:guild});
const sale=require('../pd/saleRole');
const delivery=require('../pd/delivery');
let requests, respond;
test.beforeEach(t=>{
    sql.exec('DELETE FROM pd_decisions; DELETE FROM pd_delivery; DELETE FROM pd_officers;');
    requests=[];
    respond=()=>new Response(null,{status:204});
    t.mock.method(global,'fetch',async(url,opts)=>{
        requests.push({url,method:opts.method,body:opts.body});
        return respond(url,opts);
    });
});
test.after(()=>sql.close());

function enqueue(seq, roleChange, state='sent') {
    const id=String(seq).padStart(24,'0');
    const fired=roleChange==='remove';
    const action=fired?'fire':state?'appoint':'link';
    const event={id,roleChange,action,discordId:officer,citizenId:'A01',badge:1015,
        actorId:state?'200000000000000001':'system'};
    sql.prepare('INSERT OR REPLACE INTO pd_officers VALUES(?,?,?,?)').run(officer,'A01',1015,fired?null:'270');
    sql.prepare('INSERT INTO pd_decisions VALUES(?,?,?)').run(id,seq,JSON.stringify(event));
    const add=sql.prepare('INSERT INTO pd_delivery VALUES(?,?,?,NULL,0,0)');
    if(state)add.run(id,'native',state);
    add.run(id,'sale','pending');
    return event;
}
test('SALE follows a confirmed native save and only changes the single base PD role', async()=>{
    const hire=enqueue(1,'grant','pending');
    assert.deepEqual(await delivery.claim('sale',1),[]);
    await assert.rejects(sale.sync(hire),{code:'sale_unavailable'});
    assert.equal(requests.length,0);
    sql.exec("UPDATE pd_delivery SET state='sent' WHERE destination='native'");
    const [job]=await delivery.claim('sale',1);
    await sale.sync(job.event);
    await delivery.finish(hire.id,'sale',job.attempt);
    await sale.sync(hire);
    await sale.sync(enqueue(2,'remove'));
    const url='https://discord.com/api/v10/guilds/'+guild+'/members/'+officer+'/roles/'+target;
    assert.deepEqual(requests,[{url,method:'PUT',body:undefined},{url,method:'DELETE',body:undefined}]);
});
test('delayed delivery cannot reverse a later dismissal or rehire, including inbound changes',async()=>{
    const first=enqueue(1,'grant');
    const fire=enqueue(2,'remove',null);
    await sale.sync(first);
    await sale.sync(fire);
    const rehire=enqueue(3,'grant',null);
    await sale.sync(rehire);
    await sale.sync(fire);
    await sale.sync(first);
    assert.deepEqual(requests.map(r=>r.method),['DELETE','PUT']);
});
test('a waiting or blocked rehire cannot prevent a confirmed dismissal from removing SALE',async()=>{
    const fired=enqueue(1,'remove');
    const rehire=enqueue(2,'grant','pending');
    await sale.sync(fired);
    await assert.rejects(sale.sync(rehire),{code:'sale_unavailable'});
    sql.prepare("UPDATE pd_delivery SET state='blocked' WHERE event_id=? AND destination='native'").run(rehire.id);
    await sale.sync(fired);
    assert.deepEqual(requests.map(r=>r.method),['DELETE','DELETE']);
    sql.prepare("UPDATE pd_delivery SET state='sent' WHERE event_id=? AND destination='native'").run(rehire.id);
    await sale.sync(rehire);
    await sale.sync(fired);
    assert.deepEqual(requests.map(r=>r.method),['DELETE','DELETE','PUT']);
});
test('do not grant unflagged links, stale identities, changed badges or malformed role events',async()=>{
    const hire=enqueue(1,'grant');
    await sale.sync({...hire,action:'link',roleChange:undefined});
    for (const values of [{citizenId:'B02'},{badge:1016},{action:'decline'},{discordId:'abc'},{roleChange:'remove'}])
        await assert.rejects(sale.sync({...hire,...values}),{code:'sale_conflict'});
    assert.equal(requests.length,0);
});
test('role hierarchy and Manage Roles checks only issue read requests',async()=>{
    const bot='100000000000000001',botRole='100000000000000002';
    const roles=[{id:guild,permissions:'0',position:0},{id:botRole,permissions:'0',position:1},
        {id:target,permissions:'0',position:2}];
    respond=url=>Response.json(url.endsWith('/@me')?{id:bot}:url.endsWith('/roles')?roles:{roles:[botRole]});
    assert.equal(await sale.readiness(),'missing Manage Roles');
    roles[1].permissions='268435456';
    assert.equal(await sale.readiness(),'bot role too low');
    roles[1].position=3;
    assert.equal(await sale.readiness(),'ready');
    roles[2].managed=true;
    assert.equal(await sale.readiness(),'role managed');
    roles.pop();
    assert.equal(await sale.readiness(),'missing role');
    assert.ok(requests.every(r=>!r.method||r.method==='GET'));
});
test('a departed member has no role to remove, and forbidden requests stay blocked for review',async()=>{
    const fired=enqueue(1,'remove');
    respond=()=>Response.json({code:10007},{status:404});
    await sale.sync(fired);
    const hire=enqueue(2,'grant');
    await assert.rejects(sale.sync(hire),{code:'sale_404'});
    respond=()=>Response.json({code:50013},{status:403});
    await assert.rejects(sale.sync(hire),{code:'sale_403'});
    const jobs=await delivery.claim('sale',5);
    await delivery.finish(hire.id,'sale',jobs.at(-1).attempt,'sale_403');
    assert.equal(sql.prepare("SELECT state FROM pd_delivery WHERE event_id=? AND destination='sale'").get(hire.id).state,'blocked');
});
test('429s persist the longer Discord delay and prevent further attempts during cooldown',async()=>{
    const hire=enqueue(1,'grant');
    const [job]=await delivery.claim('sale',1);
    respond=()=>Response.json({retry_after:70.125},{status:429,headers:{'retry-after':'60'}});
    const start=Date.now();
    await assert.rejects(sale.sync(hire),{code:'sale_429',retryAfterMs:70125});
    await delivery.finish(hire.id,'sale',job.attempt,'sale_429',70125);
    const row=sql.prepare("SELECT state,due_ms FROM pd_delivery WHERE destination='sale'").get();
    assert.equal(row.state,'pending');
    assert.ok(row.due_ms>=start+70125);
    assert.deepEqual(await delivery.claim('sale',1),[]);
    await assert.rejects(sale.sync(hire),{code:'sale_429'});
    assert.equal(requests.length,1);
});
