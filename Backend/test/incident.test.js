const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

test('Dec 13 DNS outage stays contained before startup, inside a staff request and on recovery', async t => {
    let offline = true;
    let migrations = 0;
    const stub = (modulePath, exports) => {
        const id = require.resolve(modulePath);
        require.cache[id] = { id, filename:id, loaded:true, exports };
    };
    stub('../db', {
        async query(sql) {
            if (offline) throw Object.assign(new Error('private network detail'), { code: 'ENOTFOUND' });
            if (typeof sql === 'string' && sql.startsWith('CREATE TABLE')) migrations++;
            return [[]];
        },
        end: async () => {}
    });
    const auth = require('../middleware/auth');
    t.mock.method(auth, 'isAuthenticated', (req,res,next) => {
        req.user = { id: '42', isStaff: true, inGuild: true };
        next();
    });
    const { app, initialize, stop } = require('../server');
    const server = app.listen(0, '127.0.0.1');
    await once(server,'listening');
    t.after(async () => { server.close(); server.closeAllConnections(); await stop(); });
    const get = path => fetch('http://127.0.0.1:' + server.address().port + path);
    await initialize();
    assert.equal((await get('/healthz')).status,200);
    assert.equal((await get('/readyz')).status,503);
    const path = '/api/management/settings';
    assert.equal((await get(path)).status,503);
    offline = false;
    await Promise.all([initialize(),initialize()]);
    const first = migrations;
    assert.ok(first > 0);
    assert.equal((await get(path)).status,200);
    offline = true;
    const err = await get(path);
    assert.equal(err.status,503);
    assert.doesNotMatch(await err.text(),/private network detail|ENOTFOUND/);
    assert.equal((await get('/api/auth/me')).status,401);
    assert.equal((await get('/healthz')).status,200);
    offline = false;
    await initialize();
    assert.equal(migrations,2*first);
    assert.equal((await get('/readyz')).status,200);
    assert.equal((await get(path)).status,200);
});

test('short answers abstain, overlap counts each word once and reports exclude raw answer text', () => {
    const { analyze, report } = require('../originality/analyze');
    assert.equal(analyze('My story starts here').aiStyle, null);
    assert.equal(analyze('My story starts here').overlap, null);
    const input = 'Respect is the foundation of this city. Hate speech, OOC toxicity, and bullying result in immediate expulsion.';
    const result = analyze(input);
    assert.equal(result.overlap,100);
    assert.equal(result.matches[0].name,'LSReborn rules');
    assert.equal(result.matches[0].matchedWords,result.words);
    assert.equal(analyze('This fictional mechanic never saw the letter inside the envelope before the deadline.').overlap,0);
    const writing = 'I arrived in the city just before the lights came on and found a place at the end of the road. I did not know why my old friend had left me there. ';
    const stats = JSON.parse(report({ story: writing.repeat(4) })).story;
    assert.ok(Number.isFinite(stats.aiStyle) && stats.aiStyle >= 0 && stats.aiStyle <= 100);
    assert.ok(!JSON.stringify(stats).includes('old friend'));
});
