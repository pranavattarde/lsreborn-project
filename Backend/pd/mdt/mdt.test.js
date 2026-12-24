'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const mysql = require('mysql2/promise');
const express = require('express');
const { createMdtRouter, settings } = require('./index');
const { validate } = require('./store');
const { catalog, modules } = require('./catalog');
const discordId = '111111111111111111';
const config = {
    PD_MDT_DB_HOST: '127.0.0.1', PD_MDT_DB_USER: 'mdtcheck', PD_MDT_DB_NAME: 'lsr_mdt_scratch',
    PD_MDT_DB_PASSWORD: 'unused', PD_MDT_JOBS_JSON: '["testjob"]',
    PD_MDT_ACTORS_JSON: JSON.stringify({[discordId]: 'PLAYER1'})
};

async function fixture(t, env) {
    const app = express();
    const router = createMdtRouter({ env, getActor: req => req.headers['x-test-actor'] || discordId });
    app.use(express.json(), router);
    const server = app.listen(0, '127.0.0.1');
    await once(server,'listening');
    t.after(async () => { server.close(); await router.stop(); });
    return async (url, status, data, actor) => {
        const res = await fetch('http://127.0.0.1:' + server.address().port + url, {
            method: !data ? 'GET' : data.version ? 'PATCH' : 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Test-Actor': actor || discordId },
            body: data ? JSON.stringify(data) : undefined
        });
        const result = await res.json();
        assert([status].flat().includes(res.status), url + ' returned ' + res.status + ' ' + result.code);
        assert.match(res.headers.get('Cache-Control'), /no-store/);
        return result;
    };
}

test('Missing configuration stays offline. No implicit actor, database, local plaintext or write grant.', async t => {
    const request = await fixture(t, {});
    const offline = await request('/', 200);
    assert.equal(offline.configured, false);
    assert.equal(offline.writable, false);
    assert.equal(offline.modules.length, 11);
    await request('/reports', 503);
    await request('/', 403, null, 'invalid');
    assert.equal(settings({...config,PD_MDT_DB_HOST:'db.example',PD_MDT_DB_LOCAL:'true'}),null);
    assert.equal(settings({...config,PD_MDT_ACTORS_JSON:'[]'}),null);
    assert.equal(settings(config).writable, false);
    assert.equal(settings(config).connection.ssl.verifyIdentity,true);
    const readOnly = await fixture(t, config);
    await readOnly('/reports',403,{values:{}});
    await readOnly('/cases',403,null,'222222222222222222');
});

test('Forms allow only the fields and choices in the active MDT instance', () => {
    const fields = catalog(['Traffic'])[0].createFields;
    const values = {title:'Test',type:'Traffic Report',content:'Notes',tag:'Traffic'};
    assert.deepEqual(validate(fields, values), values);
    for (const extra of [{tag:'Fake'}, {author:'Other'}, {content:'<img>'}, {title:[]}, {type:'Fake'}]) {
        assert.throws(() => validate(fields, {...values, ...extra}), {code:'invalid'});
    }
    assert.equal(catalog([])[0].createFields, undefined);
    assert.throws(() => validate(modules.warrants.editFields,{}), {code:'read_only'});
});

// Optional real database exercise. Requires an isolated, empty local database.
// Never accepts the webapp's database or game credentials.
test('MySQL adapter against ps-mdt projections and real Express requests', {
    skip: !process.env.LSR_MDT_TEST_PORT || !process.env.LSR_MDT_TEST_PASSWORD
}, async t => {
    const port = Number(process.env.LSR_MDT_TEST_PORT);
    assert(port > 1024 && port <= 65535 && port !== 3306);
    const serverPublicKey=process.env.LSR_MDT_TEST_PUBLIC_KEY;
    const conn = await mysql.createConnection({host:'127.0.0.1', port, database:'lsr_mdt_scratch',serverPublicKey,
        user:'mdtcheck', password:process.env.LSR_MDT_TEST_PASSWORD, charset:'utf8mb4'});
    t.after(() => conn.end());
    const tables = {
        players:'citizenid VARCHAR(32) PRIMARY KEY,charinfo JSON,job JSON,metadata JSON',
        mdt_profiles:'citizenid VARCHAR(32),fullname TEXT,notes TEXT',
        mdt_tags:'name TEXT,type TEXT,job_type TEXT',
        mdt_reports:'title TEXT,type TEXT,author TEXT,authorplaintext TEXT,contentplaintext TEXT,contentyjs TEXT,datecreated TIMESTAMP DEFAULT CURRENT_TIMESTAMP,dateupdated DATETIME',
        mdt_reports_restrictions:'reportid INT,type TEXT,identifier TEXT',
        mdt_reports_tags:'reportid INT,tag TEXT',
        mdt_reports_involved:'reportid INT,citizenid TEXT,type TEXT,notes TEXT',
        mdt_reports_charges:'reportid INT,citizenid TEXT,charge TEXT,count INT',
        mdt_reports_evidence:'reportid INT,title TEXT,type TEXT,note TEXT',
        mdt_report_vehicles:'reportid INT,plate TEXT,vehicle_label TEXT,owner_name TEXT',
        mdt_cases:'title TEXT,summary TEXT,status TEXT,case_number TEXT,priority TEXT,assigned_department TEXT,created_by TEXT,created_by_name TEXT,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP',
        mdt_case_officers:'case_id INT,role TEXT,citizenid TEXT',
        mdt_case_notes:'case_id INT,content TEXT,author_name TEXT',
        mdt_bolos:'reportId INT,type TEXT,subject_id TEXT,subject_name TEXT,status TEXT,notes TEXT',
        mdt_reports_warrants:'reportid INT,citizenid VARCHAR(32),expirydate DATETIME,felonies INT,misdemeanors INT,infractions INT',
        player_vehicles:'plate TEXT,vehicle TEXT,citizenid TEXT,mdt_vehicle_information TEXT,mdt_vehicle_points INT,mdt_vehicle_status TEXT,mdt_vehicle_stolen TINYINT',
        mdt_weapons:'serial TEXT,owner TEXT,weaponClass TEXT,weaponModel TEXT,scratched TINYINT,information TEXT',
        mdt_evidence_items:'case_id INT,report_id INT,title TEXT,type TEXT,serial TEXT,notes TEXT,location TEXT,stash_id TEXT,`stored` TINYINT,last_holder TEXT,created_by TEXT,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP',
        mdt_evidence_custody:'evidence_id INT,from_citizenid TEXT,to_citizenid TEXT,action TEXT,notes TEXT',
        mdt_penal_codes:'code TEXT,label TEXT,description TEXT,charge_class TEXT,months INT,fine INT',
        mdt_bulletins:'content TEXT',
        mdt_sop_sections:'category_id INT,title TEXT,content TEXT,sort_order INT',
        mdt_sop_categories:'job TEXT,sort_order INT,title TEXT',
        mdt_audit_logs:'actor_citizenid TEXT,actor_name TEXT,action TEXT,entity_type TEXT,entity_id TEXT,details TEXT'
    };
    // Use regular InnoDB tables in an empty scratch database. MySQL temporary
    // tables cannot be referenced twice by correlated report restrictions.
    const [existing] = await conn.query('SHOW TABLES');
    assert.equal(existing.length,0);
    const created = [];
    t.after(async () => {
        const cleanup = await mysql.createConnection({host:'127.0.0.1',port,database:'lsr_mdt_scratch',
            user:'mdtcheck',password:process.env.LSR_MDT_TEST_PASSWORD,serverPublicKey});
        try { for (const table of created) await cleanup.query('DROP TABLE ' + table); }
        finally { await cleanup.end(); }
    });
    for (const [table, columns] of Object.entries(tables)) {
        const pk = table === 'players' ? '' : 'id INT AUTO_INCREMENT PRIMARY KEY,';
        await conn.query('CREATE TABLE ' + table + ' (' + pk + columns + ') ENGINE=InnoDB');
        created.push(table);
    }
    await conn.execute('INSERT INTO players VALUES (?,?,?,?)', ['PLAYER1','{"firstname":"Alex","lastname":"Test"}','{"name":"testjob","label":"Staff"}','{"callsign":"123"}']);
    await conn.query("INSERT INTO mdt_tags(name,type,job_type) VALUES ('Test','report','leo'),('Restricted','report','ems')");
    const request = await fixture(t, {...config,PD_MDT_DB_LOCAL:'true',PD_MDT_WRITES:'true',PD_MDT_DB_PORT:String(port),
        PD_MDT_DB_PASSWORD:process.env.LSR_MDT_TEST_PASSWORD,PD_MDT_DB_SERVER_PUBLIC_KEY:serverPublicKey});
    const status = await request('/',200);
    assert.equal(status.writable,true);
    assert.deepEqual(status.modules[0].createFields.at(-1).options,['Test']);
    const report = await request('/reports',201,{values:{title:'Patrol',type:'Incident Report',tag:'Test',content:'Field notes & observations'}});
    const edit = {values:{title:'Patrol 2',addendum:'Follow up'},version:report.version};
    const attempts = await Promise.all([request('/reports/1',[200,409],edit),request('/reports/1',[200,409],edit)]);
    assert.equal(attempts.filter(a => a.code === 'conflict').length, 1);
    assert(attempts.find(a => a.version).details.some(pair=>pair.value.includes('Follow up')));
    await conn.query("INSERT INTO mdt_reports(title) VALUES ('Private')");
    await conn.query("INSERT INTO mdt_reports_restrictions(reportid,type,identifier) VALUES (2,'jobtype','ems')");
    await request('/reports/2',404);
    assert.equal((await request('/reports?q=Private',200)).items.length,0);
    const bolo = {values:{type:'vehicle',subject_name:'Truck',subject_id:'ABC',reportId:'1',notes:'Notice'}};
    await request('/bolos',201,bolo);
    await request('/bolos',409,bolo);
    await request('/bolos',404,{values:{...bolo.values,reportId:'2'}});
    await request('/cases',201,{values:{title:'Case',priority:'high',status:'open'}});
    await request('/evidence',201,{values:{title:'Print',type:'Physical',case_id:'1',report_id:'1'}});
    await request('/bulletins',201,{values:{content:'Briefing'}});
    await conn.query("INSERT INTO mdt_reports_warrants(reportid,citizenid,expirydate) VALUES (1,'PLAYER1',NOW()+INTERVAL 1 DAY)");
    await conn.query("INSERT INTO player_vehicles(plate,vehicle) VALUES ('ABC','Truck')");
    await conn.query("INSERT INTO mdt_weapons(serial,weaponModel) VALUES ('S01','Item')");
    await conn.query("INSERT INTO mdt_penal_codes(code,label) VALUES ('T12','Code')");
    await conn.query("INSERT INTO mdt_sop_categories(job,title) VALUES ('testjob','Manual')");
    await conn.query("INSERT INTO mdt_sop_sections(category_id,title,content) VALUES (1,'Title','Content')");
    for (const [key,m] of Object.entries(modules)) {
        const list = await request('/'+key+'?q=a',200);
        assert.equal(list.page,1);
        const all = await request('/'+key,200);
        assert.equal(all.items.length,1,key);
        const url = '/' + key + '/' + encodeURIComponent(all.items[0].id);
        const full = await request(url,200);
        if (!m.editFields) {
            await request(url,403,{version:full.version,values:{}});
        } else {
            const values={...full.values};
            if ('notes' in values) values.notes='Additional note';
            if ('information' in values) values.information='Vehicle note';
            await request(url,200,{values,version:full.version});
        }
    }
    await conn.query('RENAME TABLE mdt_audit_logs TO mdt_audit_logs_missing');
    try {
        await request('/bulletins',503,{values:{content:'Should roll back'}});
        assert.equal((await request('/bulletins',200)).items.length,1);
    } finally { await conn.query('RENAME TABLE mdt_audit_logs_missing TO mdt_audit_logs'); }
    await conn.query("UPDATE players SET job=JSON_OBJECT('name','other')");
    await request('/reports',403);
});
