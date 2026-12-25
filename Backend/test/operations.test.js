const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');

// Replace all external services before loading the routers. Only the ephemeral
// loopback test server may receive real HTTP requests.
const db = {};
let service;
function stub(modulePath, exports) {
    const id = require.resolve(modulePath);
    require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('../db', db);
stub('node-fetch', (...args) => service(...args));
const users = {
    player: { id: '1', inGuild: true, isWhitelisted: true, roles: ['5'] },
    lead: { id: '2', inGuild: true, isPDLead: true, isPDManagement: true, canManagePD: true },
    admin: { id: '3', inGuild: true, isAdmin: true },
    hr: { id: '4', inGuild: true, isPDLead: true, isPDHR: true, canManagePD: true },
    ems: { id: '5', inGuild: true, isEMSLead: true }
};
stub('../middleware/auth', { isAuthenticated(req, res, next) {
    req.user = users[req.get('X-Test-User')];
    if (!req.user) return res.sendStatus(401);
    next();
} });
process.env.YOUTUBE_API_KEY = '';
process.env.SALE_ROLE_ID = '5';
process.env.POLICE_ROLE_ID = '';
process.env.FIVEM_SERVER_URL = 'https://example.test/players.json';
process.env.FIVEM_DYNAMIC_URL = 'https://example.test/dynamic.json';
const queue = require('../routes/queue');
const app = express();
app.use(express.json());
for (const name of ['management', 'queue', 'catalog', 'streams', 'status']) {
    app.use('/' + name, require('../routes/' + name));
}
app.use((error, req, res, next) => {
    res.status(error.code === 'ENOTFOUND' ? 503 : 500).json({ unavailable: true });
});

let server;
test.before(async () => {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
});
test.after(async () => {
    await queue.stop();
    server.close();
});
test.beforeEach(() => {
    db.query = async () => { throw new Error('Unexpected query'); };
    db.getConnection = async () => { throw new Error('Unexpected database connection'); };
    service = async () => { throw new Error('Unexpected external service call'); };
});

async function request(path, user = 'player', body, method = body ? 'POST' : 'GET') {
    return fetch('http://127.0.0.1:' + server.address().port + path, {
        method, headers: { 'X-Test-User': user, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body)
    });
}

function connection(query) {
    const steps = [];
    db.getConnection = async () => ({
        async beginTransaction() { steps.push('begin'); }, async commit() { steps.push('commit'); },
        async rollback() { steps.push('rollback'); }, release() { steps.push('release'); },
        async query(sql, values) { steps.push({ sql, values }); return query(sql, values); }
    });
    return steps;
}

test('staff settings DNS failure reaches error middleware, next request still succeeds', async () => {
    db.query = async () => { throw Object.assign(new Error('unavailable'), { code: 'ENOTFOUND' }); };
    assert.equal((await request('/management/settings', 'lead')).status, 503);
    db.query = async () => [[{ form_name: 'pd', is_open: 1 }]];
    const retry = await request('/management/settings', 'lead');
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), [{ form_name: 'pd', is_open: 1 }]);
});

test('management scopes leads, validates status, keeps motivation and records review atomically', async () => {
    assert.equal((await request('/management/audit', 'lead')).status, 403);
    assert.equal((await request('/management/settings/toggle', 'lead', { formName: 'ems', isOpen: 1 })).status, 403);
    assert.equal((await request('/management/settings/toggle', 'admin', { formName: 'pd', isOpen: 'open' })).status, 400);
    assert.equal((await request('/management/pd/9', 'lead', { status: 'other' }, 'PUT')).status, 400);
    const steps = connection(async () => [{ affectedRows: 1 }]);
    assert.equal((await request('/management/pd/9', 'lead', { status: 'approved' }, 'PUT')).status, 400);
    const date = '2099-12-24T00:40';
    const review = await request('/management/pd/9', 'lead', { status: 'approved', reason: 'reviewed', interviewAt: date }, 'PUT');
    assert.equal(review.status, 200);
    assert.match(steps[1].sql, /SET status='approved', review_reason=\?, interview_at=\?, interview_delivery='pending'/);
    assert.match(steps[1].sql, /AND discord_id<>\?/);
    assert.deepEqual(steps[1].values, ['reviewed', date, '9', '2']);
    assert.match(steps[2].sql, /staff_audit/);
    assert.deepEqual(steps.slice(-2), ['commit', 'release']);
    connection(async () => [{ affectedRows: 0 }]);
    assert.equal((await request('/management/pd/9', 'lead', { status: 'rejected' }, 'PUT')).status, 409);
});

test('PD HR reviews applications, only PD management controls the form, and site admins retain other departments', async () => {
    const decision = { status:'approved', interviewAt:'2099-12-24T00:40' };
    const toggle = { formName:'pd', isOpen:true };
    for (const user of ['player','admin','ems']) {
        assert.equal((await request('/management/pd',user)).status,403);
        assert.equal((await request('/management/pd/9',user,decision,'PUT')).status,403);
    }
    for (const user of ['admin','hr','ems']) {
        assert.equal((await request('/management/settings/toggle',user,toggle)).status,403);
    }
    db.query = async sql => {
        if (sql.includes('form_settings')) return [[{form_name:'pd'},{form_name:'ems'}]];
        if (sql.includes('pd_applications')) return [[{id:9,status:'approved'}]];
        if (sql.includes('decisions')) return [[{application_id:9,payload:'{"action":"appoint"}'}]];
        if (sql.includes('staff_audit')) return [[{action:'PD application #9 approved'},{action:'EMS application #3 approved'}]];
        return [[]];
    };
    for (const user of ['hr','lead']) {
        const response=await request('/management/pd',user);
        assert.equal(response.status,200);
        assert.equal((await response.json())[0].pdResult.outcome,'appoint');
    }
    for (const user of ['hr','lead','admin']) {
        const settings=await (await request('/management/settings',user)).json();
        assert.equal(settings.some(item=>item.form_name==='pd'),user==='lead');
    }
    const audit=await (await request('/management/audit','admin')).json();
    assert.deepEqual(audit,[{action:'EMS application #3 approved'}]);
    connection(async () => [{ affectedRows:1 }]);
    assert.equal((await request('/management/pd/9','hr',decision,'PUT')).status,200);
    assert.equal((await request('/management/pd/10','hr',{status:'rejected'},'PUT')).status,200);
    assert.equal((await request('/management/settings/toggle','lead',toggle)).status,200);
    assert.equal((await request('/management/settings/toggle','admin',{...toggle,formName:'staff'})).status,200);
    assert.equal((await request('/management/ems','ems')).status,200);
    assert.equal((await request('/management/ems','admin')).status,200);
    assert.equal((await request('/management/ems','hr')).status,403);
});

test('queue initialization is repeatable and grants roll back on DB failure', async () => {
    const queries = [];
    db.query = async sql => queries.push(sql);
    await queue.initialize();
    await queue.initialize();
    await queue.stop();
    assert.equal(queries.filter(sql => sql.includes('CREATE TABLE IF NOT EXISTS queue_waiting')).length, 2);
    const steps = connection(async sql => {
        if (sql.includes('queue_clock')) return [[{ next_grant: 0 }]];
        if (sql.startsWith('SELECT discord_id')) return [[{ discord_id: '1' }]];
        throw new Error('lease write failed');
    });
    await assert.rejects(queue.processQueue(), /lease write failed/);
    assert.deepEqual(steps.slice(-2), ['rollback', 'release']);
    assert.equal(steps.some(step => step.sql?.includes('DELETE')), false);
});

test('queue waits for a real lease, applies role eligibility, preserves position and serializes grants', async () => {
    db.query = async () => [[{ priority: 9, position: 1, total: 3, expiry_timestamp: null }]];
    const waiting = await (await request('/queue/status')).json();
    assert.equal(waiting.ready, false);
    assert.deepEqual(waiting.eligible, ['police', 'normal']);
    assert.equal((await request('/queue/join', 'player', { queueType: 'staff' })).status, 403);
    const join = connection(async () => [[]]);
    assert.equal((await request('/queue/join', 'player', { queueType: 'normal' })).status, 200);
    assert.match(join[4].sql, /joined_at = IF\(priority = \?, joined_at/);
    assert.deepEqual(join[4].values, ['1', 9, 9, 9]);
    const grants = connection(async sql => {
        if (sql.startsWith('SELECT next_grant')) return [[{ next_grant: 0 }]];
        if (sql.startsWith('SELECT discord_id')) return [[{ discord_id: '1' }]];
        return [{ affectedRows: 1 }];
    });
    await queue.processQueue();
    assert.match(grants[1].sql, /FOR UPDATE/);
    assert.match(grants[2].sql, /ORDER BY priority, joined_at, discord_id LIMIT 1 FOR UPDATE/);
    assert.match(grants[3].sql, /INSERT INTO priority_queue/);
    assert.match(grants[4].sql, /DELETE FROM queue_waiting/);
    assert.deepEqual(grants.slice(-2), ['commit', 'release']);
    db.query = async () => [[{ priority: null, position: 0, total: 2, expiry_timestamp: grants[3].values[1] }]];
    assert.equal((await (await request('/queue/status')).json()).ready, true);
    const next = connection(async () => [[{ next_grant: Date.now() + 20000 }]]);
    await queue.processQueue();
    assert.deepEqual(next.slice(2), ['commit', 'release']);
});

test('catalogue rejects invalid prices, image sources, files and non-admin edits', async () => {
    const item = { name: 'Vehicle slot', image_url: 'https://example.test/image.jpg', price_coins: 500 };
    assert.equal((await request('/catalog', 'lead', item)).status, 403);
    for (const price_coins of ['5.5', '500 coins', -1, null, [], 2147483648]) {
        assert.equal((await request('/catalog', 'admin', { ...item, price_coins })).status, 400);
    }
    assert.equal((await request('/catalog', 'admin', { ...item, image_url: 'http://example.test' })).status, 400);
    assert.equal((await request('/catalog/upload', 'admin', { image: 'data:image/png;base64,YWJj' })).status, 400);
    connection(async () => [{ insertId: 51, affectedRows: 1 }]);
    assert.equal((await request('/catalog', 'admin', item)).status, 201);
});

test('concurrent FiveM status requests share upstream work without returning player details', async () => {
    let calls = 0;
    service = async (url, options) => {
        calls++;
        assert.ok(options.signal && options.size);
        return Response.json(url.endsWith('players.json') ? [{ name: 'test' }] : { sv_maxclients: '64' });
    };
    const statuses = await Promise.all(Array.from({ length: 8 }, () => request('/status').then(res => res.json())));
    assert.equal(calls, 2);
    assert.deepEqual(statuses[0], { online: true, players: 1, maxPlayers: 64 });
});

test('discovery filters hashtag prefixes, separates pins from live videos and coalesces loads', async () => {
    const render = (videoId, title) => ({ videoRenderer: {
        videoId, title: { runs: [{ text: title }] },
        badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }]
    } });
    let calls = 0, queries = 0;
    service = async () => {
        calls++;
        const json = JSON.stringify({ data: [render('abcdefghijk', '#LSReborn live'), render('12345678901', '#lsrunrelated')] });
        return new Response('<script>var ytInitialData = ' + json + ';</script>');
    };
    db.query = async () => {
        queries++;
        return [[{ video_id: '22222222222', title: 'Featured', channel_title: 'Creator' }]];
    };
    const feeds = await Promise.all(Array.from({ length: 5 }, () => request('/streams').then(res => res.json())));
    assert.equal(calls, 2);
    assert.equal(queries, 1);
    assert.deepEqual(feeds[0].streams.map(row => [row.id, row.pinned, row.isLive]),
        [['22222222222', true, false], ['abcdefghijk', false, true]]);
    assert.equal((await request('/streams/pin', 'admin', { video_url: 'invalid' })).status, 400);
    assert.equal((await request('/streams/pin', 'lead', { video_url: 'abcdefghijk' })).status, 403);
});
