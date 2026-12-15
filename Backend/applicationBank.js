const { readFileSync } = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { createHmac, randomInt } = require('node:crypto');
const { fail, field } = require('./applicationTools');

const writtenTypes = ['whitelist', 'pd', 'ems', 'staff'];

function shuffle(values) {
    const result = [...values];
    for (let i = result.length - 1; i > 0; i--) {
        const j = randomInt(i + 1);
        [result[i],result[j]] = [result[j],result[i]];
    }
    return result;
}

// Only deployment configuration can select a bank. No path or bank data comes from HTTP.
function readBank() {
    const compressed = process.env.LSR_BANK_GZIP?.trim();
    if (compressed) {
        return gunzipSync(Buffer.from(compressed, 'base64'), { maxOutputLength: 1_000_000 }).toString('utf8');
    }
    try {
        return readFileSync(path.join(__dirname, 'private', 'application-banks.json'), 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        return readFileSync('/etc/secrets/application-banks.json', 'utf8');
    }
}

// An absent private file is supported on hosts using the original quiz.
// A broken file must never silently turn required written questions off.
function loadBank() {
    try {
        const bank = JSON.parse(readBank().replace(/^\uFEFF/, ''));
        const ids = new Set(), prompts = new Set();
        for (const type of [...writtenTypes, 'quiz']) {
            const form = bank.forms[type];
            const quiz = type === 'quiz';
            let total = 0;
            for (const [skill, count] of Object.entries(form.draw)) {
                const choices = form.questions.filter(q => q.competency === skill);
                const capacity = quiz ? new Set(choices.map(q => q.topic)).size : choices.length;
                if (!Number.isInteger(count) || count < 1 || count > capacity) throw new Error();
                total += count;
            }
            if (total !== (quiz ? 15 : 5) || (quiz && form.passMark !== 12)) throw new Error();
            for (const q of form.questions) {
                if (typeof q.id !== 'string' || !q.id.startsWith(type + '-') || ids.has(q.id) ||
                    !Object.hasOwn(form.draw, q.competency) || typeof q.prompt !== 'string' ||
                    !q.prompt.trim() || prompts.has(q.prompt)) throw new Error();
                if (quiz && (!q.topic || !Array.isArray(q.choices) || q.choices.length !== 4 ||
                    !q.choices.every(choice => typeof choice === 'string' && choice.trim()) ||
                    new Set(q.choices).size !== 4 || !q.choices.includes(q.answer))) throw new Error();
                ids.add(q.id);
                prompts.add(q.prompt);
            }
        }
        return bank;
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        console.error('Private application bank is unreadable or invalid.');
        return false;
    }
}

const bank = loadBank();
if (bank && process.env.RENDER === 'true') {
    console.info('[FORMS] Private question bank loaded', Object.values(bank.forms)
        .reduce((count, form) => count + form.questions.length, 0));
}
function ensureAvailable() {
    if (bank === false) fail(503, 'Application questions are temporarily unavailable.');
}

function promptsFor(type, userId) {
    if (!writtenTypes.includes(type)) fail(400, 'Invalid application type.');
    ensureAvailable();
    if (!bank) return [];
    const secret = process.env.DISCORD_CLIENT_SECRET?.trim();
    if (!secret) fail(503, 'Application questions are temporarily unavailable.');
    const form = bank.forms[type];
    // Rank each prompt separately so retries and concurrent tabs see the same draw.
    return Object.entries(form.draw).flatMap(([skill, count]) => form.questions
        .filter(q => q.competency === skill)
        .map(({ id, prompt }) => ({
            id, prompt, rank: createHmac('sha256', secret)
                .update(JSON.stringify([bank.version, type, userId, id])).digest()
        }))
        .sort((a, b) => Buffer.compare(a.rank, b.rank))
        .slice(0, count)
        .map(({ id, prompt }) => ({ id, prompt })));
}

function scenarioResponses(type, userId, answers = {}) {
    const assigned = promptsFor(type, userId);
    if (!answers || typeof answers !== 'object' || Array.isArray(answers) ||
        Object.keys(answers).length !== assigned.length || assigned.some(q => !Object.hasOwn(answers, q.id))) {
        fail(400, 'Please answer the current set of scenarios. Reload the form if the questions have changed.');
    }
    return Object.fromEntries(assigned.map(({ id, prompt }, i) =>
        [prompt, field(answers[id], 'an answer to scenario ' + (i + 1))]));
}

function createQuiz(legacy) {
    // Retain grading for unexpired attempts issued before a bank was installed.
    const keys = new Map(legacy.map(({ q, a }) => [q, a]));
    const form = bank?.forms?.quiz;
    for (const q of form?.questions || []) keys.set(q.prompt, q.answer);

    function draw() {
        ensureAvailable();
        if (!form) return shuffle(legacy).slice(0, 15)
            .map(({ q, a, wrong }) => ({ question: q, options: shuffle([a, ...wrong]) }));
        const selected = [];
        for (const [skill, count] of Object.entries(form.draw)) {
            const topics = new Map();
            for (const q of form.questions) {
                if (q.competency !== skill) continue;
                if (!topics.has(q.topic)) topics.set(q.topic, []);
                topics.get(q.topic).push(q);
            }
            for (const variants of shuffle(topics.values()).slice(0, count)) {
                selected.push(variants[randomInt(variants.length)]);
            }
        }
        return shuffle(selected).map(({ prompt, choices, answer }) => ({
            question: prompt, options: shuffle([answer, ...choices.filter(value => value !== answer)])
        }));
    }

    function current(questions) {
        ensureAvailable();
        return questions.length === 15 && questions.every(({ question, options }) =>
            keys.has(question) && options.includes(keys.get(question)));
    }

    function score(questions, answers) {
        if (!current(questions)) fail(409, 'The quiz has changed. Reopen it for a fresh attempt.');
        const entries = new Map(answers.map(a => [a?.question, a?.answer]));
        let result = 0;
        for (const { question, options } of questions) {
            const answer = entries.get(question);
            if (!options.includes(answer)) fail(400, 'Submit exactly one valid answer per question.');
            if (keys.get(question) === answer) result++;
        }
        return result;
    }
    return { draw, current, score };
}

module.exports = { promptsFor, scenarioResponses, createQuiz };
