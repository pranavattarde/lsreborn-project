const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');

// One isolated test process per database engine. Both suites use the same HTTP assertions.
function registerIntegration(engine) {
    assert.ok(['postgres', 'mysql'].includes(engine));
    const postgres = engine === 'postgres';
    const env = postgres ? 'LSR_PG_TEST' : 'LSR_MYSQL_TEST';
    const name = postgres ? 'PostgreSQL' : 'MySQL 8';
    test('HTTP workflows against a dedicated local ' + name + ' lsr_test database', {
        skip: process.env[env] !== 'true' && 'Set ' + env + '=true and the dedicated local test credentials'
    }, t => exerciseRoutes(t, engine, env));
}

module.exports = registerIntegration;
if (require.main === module) registerIntegration('mysql');

const placeholders = values => values.map(() => '?').join(',');

async function exerciseRoutes(t, engine, env) {
    const postgres = engine === 'postgres';
    const port = Number(process.env[env + '_PORT']);
    const dbUser = process.env[env + '_USER'];
    const dbPassword = process.env[env + '_PASSWORD'];
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Set ' + env + '_PORT');
    assert.ok(dbUser && dbPassword, 'Set ' + env + '_USER and ' + env + '_PASSWORD');
    Object.assign(process.env, {
        NODE_ENV: 'test', DB_ENGINE: engine, DB_HOST: '127.0.0.1', DB_PORT: String(port),
        DB_NAME: 'lsr_test', DB_LOCAL_PLAINTEXT: 'true', DB_USER: dbUser, DB_PASSWORD: dbPassword,
        DB_SSL_CA: '', DB_SSL_CA_PATH: '', DATABASE_URL: '', POSTGRES_URL: '', YOUTUBE_API_KEY: '',
        PGHOST: '127.0.0.1', PGPORT: String(port), PGDATABASE: 'lsr_test', PGUSER: dbUser, PGPASSWORD: dbPassword,
        ACTIVE_BOT_TOKEN: '', DISCORD_BOT_TOKEN: '', DISCORD_CLIENT_SECRET: 'local-fixture-only', RENDER: 'false',
        POLICE_ROLE_ID: '100', EMS_ROLE_ID: '101', PREMIUM_ROLE_ID: '102', PREMIUM_APPLICANT_ROLE_ID: '103'
    });
    const client = global.fetch.bind(global);
    const noExternalCalls = async () => { throw new Error('External HTTP disabled in integration tests'); };
    t.mock.method(global, 'fetch', noExternalCalls);
    const fetchId = require.resolve('node-fetch');
    async function mockYouTube(url) {
        if (url.startsWith('https://www.youtube.com/oembed?')) {
            return Response.json({ title: 'Fixture video', author_name: 'Test creator' });
        }
        if (url.startsWith('https://www.youtube.com/results?')) {
            return new Response('<script>var ytInitialData = {"contents":[]};</script>');
        }
        return noExternalCalls();
    }
    require.cache[fetchId] = { id: fetchId, filename: fetchId, loaded: true, exports: mockYouTube };

    const prefix = String(Date.now()) + String(crypto.randomInt(100, 999));
    const itemName = 'Fixture ' + prefix;
    const videoId = crypto.randomBytes(8).toString('base64url');
    const account = (suffix, flags = {}) => ({
        id: prefix + suffix, username: 'Fixture ' + suffix, inGuild: true, roles: [], ...flags
    });
    const users = {
        admin: account('1', { isAdmin: true }), reviewer: account('2', { isStaff: true }),
        citizen: account('3', { isWhitelisted: true, isAllowlisted: false }),
        lead: account('4', { isPDLead: true, isPDManagement: true, canManagePD: true }),
        applicant: account('5', { isWhitelisted: false, isAllowlisted: false }), quiz: account('6'), retry: account('7'),
        premium: account('8', { isWhitelisted: true, roles: ['102'] }),
        allowlisted: account('9', { isAllowlisted: true, isWhitelisted: false }),
        outsideGuild: account('10', { inGuild: false, isAllowlisted: true, isWhitelisted: false })
    };
    const applicants = Array.from({ length: 30 }, (_, i) => 'applicant' + i);
    const citizens = Array.from({ length: 30 }, (_, i) => 'citizen' + i);
    for (const [i, name] of applicants.entries()) users[name] = account('00' + i);
    for (const [i, name] of citizens.entries()) users[name] = account('01' + i, { isWhitelisted: true });
    const ids = Object.values(users).map(user => user.id);
    const auth = require('../middleware/auth');
    const lookup = req => users[req.get('X-Fixture')];
    auth.sessionUserId = req => lookup(req)?.id;
    auth.isAuthenticated = (req, res, next) => {
        req.user = lookup(req);
        if (!req.user) return res.status(401).json({ message: 'Sign in.' });
        next();
    };

    // Make the question shuffle deterministic only in this isolated test process.
    const shuffle = t.mock.method(crypto, 'randomInt', max => max - 1);
    const { app, initialize, stop } = require('../server');
    shuffle.mock.restore();
    const queue = require('../routes/queue');
    const db = require('../db');
    const { initializeForms } = require('../schema');
    const { promptsFor } = require('../applicationBank');
    const server = app.listen(0, '127.0.0.1');
    let originalSettings, originalMode, clock;
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        try {
            if (originalSettings) {
                if (originalMode) await db.query('UPDATE server_settings SET server_mode=? WHERE id=1', [originalMode]);
                for (const setting of originalSettings) {
                    await db.query('UPDATE form_settings SET is_open=?, type=? WHERE form_name=?',
                        [setting.is_open, setting.type, setting.form_name]);
                }
                const matches = ' IN (' + placeholders(ids) + ')';
                await db.query('DELETE FROM applications WHERE discordId' + matches, ids);
                await db.query('DELETE FROM staff_audit WHERE actor_id' + matches, ids);
                await db.query('DELETE FROM catalog_items WHERE name=?', [itemName]);
                await db.query('DELETE FROM active_streams WHERE video_id=?', [videoId]);
                for (const table of ['queue_waiting', 'priority_queue', 'quiz_attempts', 'staff_applications',
                    'pd_applications', 'ems_applications', 'discord_users']) {
                    await db.query('DELETE FROM ' + table + ' WHERE discord_id' + matches, ids);
                }
                if (clock) await db.query('UPDATE queue_clock SET next_grant=? WHERE id=1', [clock.next_grant]);
            }
        } finally {
            await stop();
        }
    });
    await once(server, 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    async function request(path, user, body, method = body === undefined ? 'GET' : 'POST') {
        const res = await client(base + '/api/' + path, {
            method, headers: { 'X-Fixture': user, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000)
        });
        return { status: res.status, data: await res.json() };
    }
    async function expect(status, ...args) {
        const result = await request(...args);
        assert.equal(result.status, status, args[0] + ' as ' + args[1] + ' returned ' + result.status + ' ' + (result.data.message || ''));
        return result.data;
    }
    async function scenarios(type, user) {
        const { questions } = await expect(200, 'forms/prompts/' + type, user);
        assert.ok([0, 5].includes(questions.length));
        for (const item of questions) assert.deepEqual(Object.keys(item).sort(), ['id','prompt']);
        const answers = Object.fromEntries(questions.map(({id}) => [id, 'Fixture answer to ' + id]));
        return { answers, stored: Object.fromEntries(questions.map(({id,prompt}) => [prompt,answers[id]])) };
    }
    function quizPayload(attempt, index) {
        return {
            attemptId: attempt.attemptId,
            answers: attempt.questions.map(({ question, options }) => ({ question, answer: options[index] }))
        };
    }
    function writtenPayload(scenarioAnswers) {
        return {
            scenarioAnswers,
            characterName: 'Sample Character', irlName: 'Test Player', characterAge: '22', irlAge: '23',
            backstory: 'The new library needed readers and our local community had many stories left to share. '.repeat(15),
            questions: { foundUs: 'Discord', experience: 'I have acted in community theatre.' },
            originality: {backstory:{words:1,aiStyle:0,overlap:100}}
        };
    }
    const toggle = (formName, isOpen) => expect(200, 'management/settings/toggle', formName === 'pd' ? 'lead' : 'admin', { formName, isOpen });
    const setWhitelistType = type => expect(200, 'management/settings/whitelist/switch', 'admin', { type });
    const modePath = 'management/settings/server-mode';
    const setServerMode = serverMode => expect(200, modePath, 'admin', { serverMode });
    async function checkSettings(serverMode, { configuredOpen = true, type = 'quiz', pd = true } = {}) {
        const whitelist = serverMode === 'whitelisted' && configuredOpen;
        assert.deepEqual(await expect(200, 'forms/availability', 'signedOut'), {
            serverMode, whitelist, pd, ems: true, staff: true
        });
        const settings = await expect(200, 'forms/all-status', 'applicant');
        const management = await expect(200, 'management/settings', 'admin');
        assert.equal(management.some(row => row.form_name === 'pd'), false);
        const police = await expect(200, 'management/settings', 'lead');
        for (const [name, value] of Object.entries({ whitelist, pd, ems: true, staff: true })) {
            const controls = name === 'pd' ? police : management;
            for (const row of [settings[name], controls.find(item => item.form_name === name)]) {
                assert.equal(row.is_open, Number(value), name + ' availability');
                assert.equal(row.type, name === 'whitelist' ? type : 'form', name + ' type');
                if (name === 'whitelist') {
                    assert.equal(row.serverMode, serverMode);
                    assert.equal(row.configuredOpen, configuredOpen);
                }
            }
        }
        const [stored] = await db.query("SELECT is_open, type FROM form_settings WHERE form_name='whitelist'");
        assert.deepEqual(stored, [{ is_open: Number(configuredOpen), type }]);
        const [modes] = await db.query('SELECT id, server_mode FROM server_settings');
        assert.deepEqual(modes, [{ id: 1, server_mode: serverMode }]);
    }

    assert.equal(Boolean(db.isPostgres), postgres, 'Database adapter must match the requested engine');
    const [[target]] = await db.query(postgres
        ? 'SELECT current_database() AS dbname, host(inet_server_addr()) AS dbhost'
        : 'SELECT DATABASE() AS dbname');
    assert.equal(target.dbname, 'lsr_test');
    if (postgres) assert.ok(['127.0.0.1', '::ffff:127.0.0.1'].includes(target.dbhost), 'PostgreSQL must be local');
    const [existing] = await db.query("SELECT 1 FROM information_schema.tables WHERE table_name='form_settings' AND table_schema=" +
        (postgres ? 'current_schema()' : 'DATABASE()'));
    await initialize();
    await queue.stop(); // Explicit ticks below avoid timers making tests nondeterministic.
    assert.equal((await client(base + '/readyz')).status, 200);
    const [[active]] = await db.query('SELECT COUNT(*) AS n FROM queue_waiting');
    assert.equal(active.n, 0, 'Use a dedicated test database with no other players waiting.');
    [originalSettings] = await db.query('SELECT form_name,is_open,type FROM form_settings');
    const [[savedMode]] = await db.query('SELECT server_mode FROM server_settings WHERE id=1');
    originalMode = savedMode.server_mode;
    [[clock]] = await db.query('SELECT next_grant FROM queue_clock WHERE id=1');

    await t.test('Allowlisted is the default without overwriting existing form settings on upgrade', async () => {
        if (existing.length === 0) await checkSettings('allowlisted');
        // Simulate existing staff choices from before the server mode was introduced.
        await db.query("UPDATE form_settings SET is_open=CASE WHEN form_name IN ('whitelist','pd') THEN 0 ELSE 1 END, type='form'");
        await db.query('DELETE FROM server_settings WHERE id=1');
        await initializeForms();
        await checkSettings('allowlisted', { configuredOpen: false, type: 'form', pd: false });
    });

    await t.test('only admins can switch server mode, preserving whitelist and independent department settings', async () => {
        const change = { serverMode: 'whitelisted' };
        await expect(401, modePath, 'signedOut', change);
        for (const user of ['reviewer', 'lead', 'citizen', 'allowlisted', 'applicant']) {
            await expect(403, modePath, user, { ...change, isAdmin: true });
        }
        for (const invalid of [{}, { serverMode: 'other' }, { serverMode: ['whitelisted'] }]) {
            await expect(400, modePath, 'admin', invalid);
        }
        await expect(409, 'management/settings/toggle', 'admin', { formName: 'whitelist', isOpen: true });
        await expect(409, 'management/settings/whitelist/switch', 'admin', { type: 'quiz' });
        await checkSettings('allowlisted', { configuredOpen: false, type: 'form', pd: false });
        await toggle('pd', true);
        await checkSettings('allowlisted', { configuredOpen: false, type: 'form' });
        await setServerMode('whitelisted');
        await initializeForms();
        await checkSettings('whitelisted', { configuredOpen: false, type: 'form' });
        await toggle('whitelist', true);
        await toggle('pd', false);
        await setServerMode('allowlisted');
        await initializeForms();
        await checkSettings('allowlisted', { type: 'form', pd: false });
        await setServerMode('whitelisted');
        await checkSettings('whitelisted', { type: 'form', pd: false });
        await toggle('pd', true);
        await setWhitelistType('quiz');
        await checkSettings('whitelisted');
    });

    await t.test('Allowlisted blocks all citizenship routes even for admins with valid attempts in either form type', async () => {
        const people = ['applicant', 'admin'];
        const entries = [];
        for (const user of people) {
            const attempt = await expect(200, 'forms/quiz', user);
            const assignment = await scenarios('whitelist', user);
            entries.push({ user, quiz: quizPayload(attempt, 0), written: writtenPayload(assignment.answers) });
        }
        for (const type of ['quiz', 'form']) {
            if (type === 'form') await setWhitelistType(type);
            await setServerMode('allowlisted');
            await checkSettings('allowlisted', { type });
            for (const { user, quiz, written } of entries) {
                await expect(403, 'forms/quiz', user);
                await expect(403, 'forms/prompts/whitelist', user);
                await expect(403, 'forms/submit/whitelist', user, quiz);
                await expect(403, 'applications', user, written);
            }
            await setServerMode('whitelisted');
            await checkSettings('whitelisted', { type });
        }
        const userIds = people.map(user => users[user].id);
        const [attempts] = await db.query('SELECT attempt_id, score FROM quiz_attempts WHERE discord_id IN (?,?)', userIds);
        assert.deepEqual(attempts.map(row => row.attempt_id).sort(), entries.map(entry => entry.quiz.attemptId).sort());
        assert.ok(attempts.every(row => row.score === null));
        const [applications] = await db.query('SELECT id FROM applications WHERE discordId IN (?,?)', userIds);
        assert.equal(applications.length, 0);
        await expect(403, 'forms/quiz', 'applicant');
        await expect(403, 'forms/submit/whitelist', 'applicant', entries[0].quiz);
        await scenarios('whitelist', 'applicant');
        await setWhitelistType('quiz');
        await checkSettings('whitelisted');
        for (const { user, quiz } of entries) {
            assert.equal((await expect(200, 'forms/quiz', user)).attemptId, quiz.attemptId);
        }
    });

    await t.test('Whitelisted allows admin practice while citizenship applications are manually closed', async () => {
        await toggle('whitelist', false);
        try {
            await checkSettings('whitelisted', { configuredOpen: false });
            await expect(403, 'forms/quiz', 'applicant');
            await expect(403, 'forms/prompts/whitelist', 'applicant');
            const attempt = await expect(200, 'forms/quiz', 'admin');
            const practice = await expect(200, 'forms/submit/whitelist', 'admin', quizPayload(attempt, 0));
            assert.equal(practice.passed, true);
            const [rows] = await db.query('SELECT id FROM applications WHERE discordId=?', [users.admin.id]);
            assert.equal(rows.length, 0);
        } finally {
            await toggle('whitelist', true);
        }
    });

    await db.query("UPDATE server_settings SET server_mode='whitelisted' WHERE id=1");
    await db.query("UPDATE form_settings SET is_open=?, type=CASE WHEN form_name='whitelist' THEN 'quiz' ELSE 'form' END", [1]);

    await t.test('different players start quizzes concurrently and each retry gets its own saved attempt', async () => {
        const starts = await Promise.all(applicants.map(name => request('forms/quiz', name)));
        for (const result of starts) assert.equal(result.status, 200);
        const attempts = starts.map(result => result.data.attemptId);
        assert.equal(new Set(attempts).size, applicants.length);
        const retries = await Promise.all(applicants.map(name => request('forms/quiz', name)));
        for (const result of retries) assert.equal(result.status, 200);
        assert.deepEqual(retries.map(result => result.data.attemptId), attempts);
    });

    await t.test('different players can submit to the same department at once', async () => {
        const assignments = await Promise.all(citizens.map(name => scenarios('pd', name)));
        const submissions = await Promise.all(citizens.map((name, i) => request('forms/submit/pd', name, {
            scenarioAnswers: assignments[i].answers,
            irlAge: '25', irlName: 'Test Player', icName: name, backstory: 'Character ' + name,
            whyJoinPD: 'Community', matchOfForce: 'Proportionate', ruleBreakers: 'Report', unprofessional: 'Review'
        })));
        for (const result of submissions) assert.equal(result.status, 201);
        const [rows] = await db.query("SELECT discord_id, character_name FROM pd_applications WHERE status='pending' AND discord_id IN (" +
            placeholders(citizens) + ")", citizens.map(name => users[name].id));
        assert.equal(rows.length, citizens.length);
        const names = new Map(rows.map(row => [row.discord_id, row.character_name]));
        for (const name of citizens) assert.equal(names.get(users[name].id), name);
    });

    await t.test('100 simultaneous status reads stay scoped to the correct applicant', async () => {
        const accounts = Array.from({length: 100}, (_, i) => 'read' + i);
        for (const [i, name] of accounts.entries()) users[name] = account('9' + i);
        const ids = accounts.map(name => users[name].id);
        try {
            const data = ids.map((id, i) => [id, i % 2 ? 'rejected' : 'pending']);
            await db.query('INSERT INTO staff_applications (discord_id, status) VALUES ' +
                data.map(() => '(?, ?)').join(','), data.flat());
            const results = await Promise.all(accounts.map(name => expect(200, 'forms/status/staff', name)));
            assert.deepEqual(results.map(row => row.status), data.map(row => row[1]));
        } finally {
            await db.query('DELETE FROM staff_applications WHERE discord_id IN (' + placeholders(ids) + ')', ids);
        }
    });

    await t.test('malformed input and live analysis use the actual middleware stack', async () => {
        await expect(401, 'forms/prompts/whitelist', 'signedOut');
        await expect(400, 'forms/prompts/quiz', 'applicant');
        await expect(401, 'analysis', 'signedOut', { text: 'hi' });
        await expect(400, 'analysis', 'applicant', []);
        await expect(400, 'analysis', 'applicant', { text: ['invalid'] });
        await expect(400, 'analysis', 'applicant', { text: 'a'.repeat(12001) });
        await setWhitelistType('form');
        try {
            await expect(400, 'applications', 'applicant', { characterName: {} });
        } finally {
            await setWhitelistType('quiz');
        }
        await expect(400, 'forms/submit/pd', 'citizen', {});
        const short = await expect(200, 'analysis', 'applicant', { text: 'Short sample' });
        assert.equal(short.aiStyle, null);
        assert.equal(short.overlap, null);
        const result = await expect(200, 'analysis', 'applicant', { text: 'A resident wants to host a community book exchange this afternoon.' });
        assert.ok(result.sourceCount > 0 && Number.isFinite(result.overlap));
    });

    const fields = {
        pd: ['backstory', 'whyJoinPD', 'matchOfForce', 'ruleBreakers', 'unprofessional'],
        ems: ['emsIntro', 'emsRole', 'emsResp', 'emsScene', 'emsPriority', 'emsCPR'],
        staff: ['experience', 'responsibilities', 'whyStaff', 'definitions', 'scenarios', 'accusation', 'abuse']
    };
    function departmentForm(name, scenarioAnswers) {
        const answers = Object.fromEntries(fields[name].map(key => [key, 'Synthetic response for ' + key]));
        const basics = name === 'staff' ? { age: '23', hours: '12' } :
            { irlAge: '23', irlName: 'Test Player', icName: 'Test Character' };
        return { answers, payload: { ...basics, ...answers, scenarioAnswers } };
    }

    await t.test('allowlisted members lose department access immediately in Whitelisted mode and never gain staff permissions', async () => {
        await setServerMode('allowlisted');
        try {
            await checkSettings('allowlisted');
            const pendingForms = {};
            for (const name of Object.keys(fields)) {
                const prompts = 'forms/prompts/' + name;
                const submit = 'forms/submit/' + name;
                await expect(403, prompts + '?isAllowlisted=true&isWhitelisted=true', 'applicant');
                for (const user of ['applicant', 'outsideGuild']) {
                    await expect(403, prompts, user);
                    // Valid answers for this identity prevent a validation failure from masking an authorization bug.
                    const assigned = promptsFor(name, users[user].id);
                    const answers = Object.fromEntries(assigned.map(({id}) => [id, 'Fixture answer to ' + id]));
                    await expect(403, submit, user, {
                        ...departmentForm(name, answers).payload, discordId: users.allowlisted.id,
                        inGuild: true, isAllowlisted: true, isWhitelisted: true, isStaff: true, isAdmin: true
                    });
                }
                assert.equal((await expect(200, 'forms/status/' + name, 'applicant')).status, null);
                const assignment = await scenarios(name, 'allowlisted');
                pendingForms[name] = departmentForm(name, assignment.answers).payload;
            }
            await setServerMode('whitelisted');
            await checkSettings('whitelisted');
            for (const [name, payload] of Object.entries(pendingForms)) {
                await expect(403, 'forms/prompts/' + name, 'allowlisted');
                await expect(403, 'forms/submit/' + name, 'allowlisted', {
                    ...payload, serverMode: 'allowlisted', isWhitelisted: true
                });
                assert.equal((await expect(200, 'forms/status/' + name, 'allowlisted')).status, null);
            }
            await setServerMode('allowlisted');
            await toggle('pd', false);
            await checkSettings('allowlisted', { pd: false });
            await expect(403, 'forms/prompts/pd', 'allowlisted');
            await expect(403, 'forms/submit/pd', 'allowlisted', pendingForms.pd);
            await scenarios('ems', 'allowlisted');
            await toggle('pd', true);
            for (const [name, payload] of Object.entries(pendingForms)) {
                await expect(201, 'forms/submit/' + name, 'allowlisted', payload);
                assert.equal((await expect(200, 'forms/status/' + name, 'allowlisted')).status, 'pending');
                await expect(403, 'management/' + name, 'allowlisted');
            }
            for (const path of ['applications', 'management/settings', 'management/audit']) {
                await expect(403, path, 'allowlisted');
            }
            await expect(403, 'management/settings/toggle', 'allowlisted', { formName: 'whitelist', isOpen: true });
            await checkSettings('allowlisted');
        } finally {
            await setServerMode('whitelisted');
        }
    });

    await t.test('whitelisted members can apply to each department and reviewers can record exactly one decision', async () => {
        for (const name of Object.keys(fields)) {
            const assignment = await scenarios(name, 'citizen');
            const { payload, answers } = departmentForm(name, assignment.answers);
            const endpoint = 'forms/submit/' + name;
            await expect(400, endpoint, 'citizen', { ...payload, scenarioAnswers: { unexpected: 'No' } });
            const responses = await Promise.all([request(endpoint, 'citizen', payload), request(endpoint, 'citizen', payload)]);
            assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
            const path = 'management/' + name;
            const manager = name === 'pd' ? 'lead' : 'admin';
            if (name !== 'pd') await expect(403, path, 'lead');
            const rows = await expect(200, path, manager);
            const saved = rows.find(row => row.discord_id === users.citizen.id);
            const stored = { ...answers, ...assignment.stored };
            assert.deepEqual(JSON.parse(saved.responses), stored);
            assert.deepEqual(Object.keys(JSON.parse(saved.originality)).sort(), Object.keys(stored).sort());
            const review = path + '/' + saved.id;
            await expect(403, review, 'allowlisted', { status: 'approved' }, 'PUT');
            await expect(200, review, manager, { status: 'rejected', reason: 'test feedback' }, 'PUT');
            await expect(409, review, manager, { status: 'approved', ...(name === 'pd' ? { interviewAt: '2099-12-24T00:40' } : {}) }, 'PUT');
            const after = (await expect(200, path, manager)).find(row => row.id === saved.id);
            assert.equal(after.review_reason, 'test feedback');
            if (name === 'pd') assert.equal(after.reason, answers.whyJoinPD);
            assert.equal((await expect(200, 'forms/status/' + name, 'citizen')).status, 'rejected');
        }
    });

    await t.test('quiz binds questions to a person, validates answers, prevents replay and applies cooldown', async () => {
        const submit = 'forms/submit/whitelist';
        const first = await expect(200, 'forms/quiz', 'quiz');
        const again = await expect(200, 'forms/quiz', 'quiz');
        assert.deepEqual(first, again);
        assert.equal(first.questions.length, 15);
        const correct = quizPayload(first, 0);
        await expect(409, submit, 'retry', correct);
        await expect(400, submit, 'quiz', { ...correct, answers: Array(15).fill(correct.answers[0]) });
        const passed = await expect(200, submit, 'quiz', correct);
        assert.equal(passed.score, 15);
        assert.equal(passed.passed, true);
        assert.equal(passed.granted, false);
        await expect(409, submit, 'quiz', correct);
        await expect(409, 'forms/quiz', 'quiz');
        const failed = await expect(200, submit, 'retry', quizPayload(await expect(200, 'forms/quiz', 'retry'), 1));
        assert.equal(failed.score, 0);
        assert.equal(failed.passed, false);
        await expect(403, 'forms/quiz', 'retry');
    });

    await t.test('written whitelist persists originality and atomically records one audited decision', async () => {
        const assignment = await scenarios('whitelist', 'applicant');
        const payload = writtenPayload(assignment.answers);
        await expect(403, 'applications', 'applicant', payload);
        await setWhitelistType('form');
        await expect(201, 'applications', 'applicant', payload);
        await expect(409, 'applications', 'applicant', payload);
        const rows = await expect(200, 'applications', 'reviewer');
        const saved = rows.find(row => row.discordId === users.applicant.id);
        const report = JSON.parse(saved.originality);
        assert.deepEqual(JSON.parse(saved.questions), { ...payload.questions, ...assignment.stored });
        for (const prompt of Object.keys(assignment.stored)) assert.ok(report[prompt].words > 0);
        assert.ok(report.backstory.words >= 200 && report.experience.words > 0);
        const path = 'applications/' + saved.id;
        const review = await expect(200, path, 'reviewer', { status: 'approved' }, 'PUT');
        assert.equal(review.discordUpdated, false);
        await expect(409, path, 'reviewer', { status: 'rejected', reason: 'duplicate' }, 'PUT');
        const logs = await expect(200, 'management/audit', 'admin');
        assert.ok(logs.some(log => log.user === users.reviewer.id && log.action.includes('#' + saved.id)));
        const [[state]] = await db.query('SELECT status,notified FROM applications WHERE id=?', [saved.id]);
        assert.equal(state.status, 'approved');
        assert.equal(Number(state.notified), 0);
    });

    await t.test('catalogue uses real generated IDs and records audited changes', async () => {
        const item = {
            name: itemName, description: 'Test listing', category: 'General', price_coins: 200,
            currency: 'LSR_COINS', image_url: 'https://example.test/fixture.png'
        };
        await expect(403, 'catalog', 'citizen', item);
        const added = await expect(201, 'catalog', 'admin', item);
        const id = added.item.id;
        assert.ok(Number.isInteger(id) && id > 0);
        const path = 'catalog/' + id;
        await expect(200, path, 'admin', { ...item, currency: 'INR', price_coins: 1000 }, 'PUT');
        const saved = (await expect(200, 'catalog', 'signedOut')).find(row => row.id === id);
        assert.equal(saved.name, itemName);
        assert.equal(saved.currency, 'INR');
        assert.equal(saved.price_coins, 1000);
        await expect(200, path, 'admin', undefined, 'DELETE');
        await expect(404, path, 'admin', undefined, 'DELETE');
        const logs = await expect(200, 'management/audit', 'admin');
        assert.equal(logs.filter(log => log.user === users.admin.id && log.action.endsWith('catalogue item #' + id)).length, 3);
    });

    await t.test('stream pin upsert, live discovery separation and unpin exercise real storage', async () => {
        const pin = { video_url: 'https://youtu.be/' + videoId };
        await expect(403, 'streams/pin', 'citizen', pin);
        await expect(200, 'streams/pin', 'admin', pin);
        await expect(200, 'streams/pin', 'admin', { video_url: videoId });
        const feed = await expect(200, 'streams', 'signedOut');
        assert.equal(feed.pinsUnavailable, false);
        assert.equal(feed.discoveryUnavailable, false);
        const rows = feed.streams.filter(row => row.id === videoId);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].pinned, true);
        assert.equal(rows[0].isLive, false);
        assert.equal(rows[0].channelTitle, 'Test creator');
        await expect(200, 'streams/pin/' + videoId, 'admin', undefined, 'DELETE');
        const current = await expect(200, 'streams', 'signedOut');
        assert.equal(current.streams.some(row => row.id === videoId), false);
        const logs = await expect(200, 'management/audit', 'admin');
        assert.ok(logs.some(log => log.user === users.admin.id && log.action === 'Unpinned YouTube video ' + videoId));
    });

    await t.test('priority queue persists order, admits one at a time, and exposes only committed leases', async () => {
        await db.query('UPDATE queue_clock SET next_grant=0 WHERE id=1');
        await expect(403, 'queue/join', 'applicant', { queueType: 'normal' });
        await expect(200, 'queue/join', 'citizen', { queueType: 'normal' });
        await expect(200, 'queue/join', 'citizen', { queueType: 'normal' });
        await expect(200, 'queue/join', 'premium', { queueType: 'normal' });
        await expect(200, 'queue/join', 'premium', { queueType: 'premium' });
        const waiting = await expect(200, 'queue/status', 'citizen');
        assert.equal(waiting.position, 2);
        assert.equal(waiting.ready, false);
        const first = await expect(200, 'queue/status', 'premium');
        assert.equal(first.position, 1);
        assert.equal(first.ready, false);
        await Promise.all([queue.processQueue(), queue.processQueue()]);
        const granted = await expect(200, 'queue/status', 'premium');
        assert.equal(granted.inQueue, false);
        assert.ok(granted.ready && granted.expiresAt > Date.now());
        const next = await expect(200, 'queue/status', 'citizen');
        assert.equal(next.position, 1);
        assert.equal(next.ready, false);
        await expect(200, 'queue/leave', 'citizen', {});
        assert.equal((await expect(200, 'queue/status', 'citizen')).inQueue, false);
    });
}
