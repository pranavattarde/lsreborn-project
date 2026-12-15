const test = require('node:test');
const assert = require('node:assert/strict');
const { gzipSync } = require('node:zlib');
const fs = require('node:fs');

// The production bank and Discord credentials are never needed by this suite.
const dbId = require.resolve('../db');
require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: {} };
process.env.DISCORD_CLIENT_SECRET = 'local-test-fixture';
const types = ['whitelist', 'pd', 'ems', 'staff'];
const forms = {};
for (const type of [...types, 'quiz']) {
    const quiz = type === 'quiz';
    const form = forms[type] = { draw: {}, questions: [], passMark: quiz ? 12 : undefined };
    for (let i = 0; i < 5; i++) {
        const competency = 'skill' + i;
        form.draw[competency] = quiz ? 3 : 1;
        for (let j = 0; j < 8; j++) {
            const id = [type, competency, j].join('-');
            const q = { id, competency, prompt: 'Example for ' + id + ' — what happens?' };
            if (quiz) Object.assign(q, {
                topic: competency + Math.floor(j / 2), choices: ['A','B','C','D'], answer: 'B'
            });
            form.questions.push(q);
        }
    }
}
const data = JSON.stringify({ version: 1, forms });

function load(t, source) {
    process.env.LSR_BANK_GZIP = source === 'gzip' ? gzipSync(data).toString('base64') : '';
    const read = fs.readFileSync;
    const mock = t.mock.method(fs, 'readFileSync', (file, ...args) => {
        if (!String(file).endsWith('application-banks.json')) return read(file, ...args);
        if (String(file).replaceAll('\\', '/').includes('/' + source + '/')) return data;
        throw Object.assign(new Error(), { code: 'ENOENT' });
    });
    try {
        delete require.cache[require.resolve('../applicationBank')];
        return require('../applicationBank');
    } finally {
        mock.mock.restore();
    }
}

test('each deployment source yields the same five stable scenarios per applicant', t => {
    const { promptsFor, scenarioResponses } = load(t, 'gzip');
    const files = [load(t, 'private'), load(t, 'etc/secrets')];
    for (const type of types) {
        const assigned = promptsFor(type, '1');
        assert.equal(assigned.length, 5);
        assert.equal(new Set(assigned.map(q => q.id.split('-')[1])).size, 5);
        assert.deepEqual(promptsFor(type, '1'), assigned);
        for (const file of files) assert.deepEqual(file.promptsFor(type, '1'), assigned);
        const other = promptsFor(type, '2');
        assert.notDeepEqual(other, assigned);
        const answers = Object.fromEntries(assigned.map(q => [q.id, 'Response ' + q.id]));
        const stored = scenarioResponses(type, '1', answers);
        for (const {id, prompt} of assigned) assert.equal(stored[prompt], answers[id]);
        assert.throws(() => scenarioResponses(type, '2', answers), { status: 400 });
        for (const invalid of [undefined, [], { ...answers, extra: 'x' }, { ...answers, [assigned[0].id]: '  ' },
            { ...answers, [assigned[0].id]: 'x'.repeat(4001) }]) {
            assert.throws(() => scenarioResponses(type, '1', invalid), { status: 400 });
        }
    }
    assert.throws(() => promptsFor('quiz', '1'), { status: 400 });
});

test('the bank quiz draws distinct topics, exposes only prompts/options and grades on the server', t => {
    const quiz = load(t, 'gzip').createQuiz([]);
    const lookup = new Map(forms.quiz.questions.map(q => [q.prompt, q]));
    const questions = quiz.draw();
    assert.equal(questions.length, 15);
    assert.equal(new Set(questions.map(q => lookup.get(q.question).topic)).size, 15);
    for (const q of questions) {
        assert.deepEqual(Object.keys(q).sort(), ['options', 'question']);
        assert.deepEqual([...q.options].sort(), ['A','B','C','D']);
    }
    const answers = questions.map(({ question }, i) => ({ question, answer: i < 12 ? 'B' : 'C' }));
    assert.equal(quiz.score(questions, answers), 12);
    assert.throws(() => quiz.score(questions, Array(15).fill(answers[0])), { status: 400 });
});

test('a host without a private bank keeps the original application and quiz contracts', t => {
    const api = load(t, 'missing');
    assert.deepEqual(api.promptsFor('whitelist', '1'), []);
    assert.deepEqual(api.scenarioResponses('pd', '1'), {});
    const pool = Array.from({ length: 17 }, (_, i) => ({ q: String(i), a: 'A', wrong: ['B','C','D'] }));
    const quiz = api.createQuiz(pool);
    const questions = quiz.draw();
    assert.equal(quiz.score(questions, questions.map(({question}) => ({question,answer:'A'}))), 15);
});
