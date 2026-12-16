const router = require('express').Router();
const { randomUUID } = require('node:crypto');
const db = require('../db');
const { decisionChannel } = require('../discordReadiness');
const { isAuthenticated } = require('../middleware/auth');
const { initializeForms } = require('../schema');
const { promptsFor, scenarioResponses, createQuiz } = require('../applicationBank');
const { report } = require('../originality/analyze');
const { field, age, fail, submit, requireFormAccess, role, notify, whitelistRole, sqlNow, sqlCooldown, sqlUpdateUser } = require('../applicationTools');
const { formSettings } = require('../formSettings');
const sqlQuizExpiry = sqlNow + (db.isPostgres ? " + INTERVAL '1 hour'" : ' + INTERVAL 1 HOUR');
router.initialize = initializeForms;
// Public headline on Home. Never include a user's applications, questions or roles.
router.get('/availability', async (req, res) => {
    const rows = await formSettings();
    const status = Object.fromEntries(rows.map(row => [row.form_name, row]));
    res.set('Cache-Control', 'no-store');
    res.json({serverMode: status.whitelist.serverMode, whitelist: Boolean(status.whitelist.is_open),
        pd: Boolean(status.pd?.is_open), ems: Boolean(status.ems?.is_open), staff: Boolean(status.staff?.is_open)});
});
router.use(isAuthenticated);

const QUIZ_POOL = [
    { q: "What is 'RDM'?", a: "Random Death Match", wrong: ["Real Drift Mode", "Rapid Deployment Method", "Roleplay Death Mode"] },
    { q: "What is 'VDM'?", a: "Vehicle Death Match", wrong: ["Virtual Death Match", "Vehicle Drift Mode", "Visual Damage Mod"] },
    { q: "Can you remember your past life (after respawning)?", a: "No, that is New Life Rule (NLR)", wrong: ["Yes, revenge is allowed", "Only if I want to", "Yes, but only specific details"] },
    { q: "You crash your car at 120mph. What do you do?", a: "Roleplay injuries and call EMS", wrong: ["Drive away immediately", "Fix it and go", "Ignore it"] },
    { q: "Is OOC toxicity allowed?", a: "Never", wrong: ["Sometimes", "If they started it", "Only in text chat"] },
    { q: "What is 'Powergaming'?", a: "Forcing RP on others without chance", wrong: ["Being powerful in game", "Having lots of money", "Winning every fight"] },
    { q: "Can you steal a police car?", a: "Only with high-tier RP reason", wrong: ["Yes, for fun", "No never", "Yes, to escape"] },
    { q: "How do you initiate a robbery?", a: "Make verbal demands visibly", wrong: ["Just shoot them", "Type in chat", "Run at them"] },
    { q: "What is a 'Safe Zone'?", a: "Area where crime is restricted", wrong: ["Place to hide from cops", "My house", "Bank vault"] },
    { q: "Can you use a mod menu?", a: "No, instant ban", wrong: ["Yes for visuals", "Only for money", "If no one sees"] },
    { q: "What is 'Fail RP'?", a: "Unrealistic behavior", wrong: ["Failing a mission", "Losing a fight", "Crashing a car"] },
    { q: "How to identify an admin in RP?", a: "You don't, treat them as players", wrong: ["By their name tag", "Ask them", "They fly"] },
    { q: "Can you combat log?", a: "No, it is prohibited", wrong: ["Yes if losing", "Yes if needed IRL", "Yes to save items"] },
    { q: "What is 'Fear RP'?", a: "Fearing for your character's safety", wrong: ["Scaring others", "Being a horror character", "Fearing admins"] },
    { q: "Can you rob an EMS on duty?", a: "No", wrong: ["Yes", "Only if they have money", "If no cops are around"] },
    { q: "What do you do if you see a bug?", a: "Report to staff", wrong: ["Use it", "Tell friends", "Ignore it"] },
    { q: "Can you drive off road in a supercar?", a: "No, that is NVL/Powergaming", wrong: ["Yes", "Slowly", "If escaping"] }
];

const quiz = createQuiz(QUIZ_POOL);
const departments = {
    pd: ['backstory', 'whyJoinPD', 'matchOfForce', 'ruleBreakers', 'unprofessional'],
    ems: ['emsIntro', 'emsRole', 'emsResp', 'emsScene', 'emsPriority', 'emsCPR'],
    staff: ['experience', 'responsibilities', 'whyStaff', 'definitions', 'scenarios', 'accusation', 'abuse']
};

router.get('/all-status', async (req, res) => {
    const rows = await formSettings();
    res.json(Object.fromEntries(rows.map(({form_name, ...status}) => [form_name,status])));
});

router.get('/status/:type', async (req, res) => {
    const { type } = req.params;
    if (type !== 'whitelist' && !Object.hasOwn(departments, type)) fail(400, 'Invalid application type.');
    const source = type === 'whitelist' ? 'applications WHERE discordId' : type + '_applications WHERE discord_id';
    const [[app]] = await db.query('SELECT status FROM ' + source + ' = ? ORDER BY id DESC LIMIT 1', [req.user.id]);
    res.json({ status: app?.status || null });
});

router.get('/prompts/:type', async (req, res) => {
    const { type } = req.params;
    if (type !== 'whitelist' && !Object.hasOwn(departments, type)) fail(400, 'Invalid application type.');
    await requireFormAccess(req.user, type);
    res.set('Cache-Control', 'private, no-store');
    res.json({ questions: promptsFor(req.params.type, req.user.id) });
});

router.get('/quiz', async (req, res) => {
    const attempt = await submit(req.user, 'whitelist', 'quiz', async conn => {
        // submit() already holds this player's lock. New attempts must not
        // acquire a gap lock in the same index range as another new player.
        const [[active]] = await conn.query(`SELECT attempt_id, prompts FROM quiz_attempts WHERE discord_id=? AND score IS NULL AND expires_at > ${sqlNow}`, [req.user.id]);
        if (active) {
            const questions = JSON.parse(active.prompts);
            if (quiz.current(questions)) return { attemptId: active.attempt_id, questions };
        }
        const questions = quiz.draw();
        const attemptId = randomUUID();
        const serialized = JSON.stringify(questions);
        await conn.query(`INSERT INTO quiz_attempts (discord_id,attempt_id,prompts,expires_at)
            VALUES (?,?,?,${sqlQuizExpiry}) ${sqlUpdateUser}
            attempt_id=?, prompts=?, expires_at=${sqlQuizExpiry}, score=NULL, granted=0`,
            [req.user.id, attemptId, serialized, attemptId, serialized]);
        return { attemptId, questions };
    });
    res.json(attempt);
});

router.post('/submit/whitelist', async (req, res) => {
    await requireFormAccess(req.user, 'whitelist', 'quiz');
    const { attemptId, answers } = req.body;
    if (typeof attemptId !== 'string' || !Array.isArray(answers) || answers.length !== 15) fail(400, 'Answer all 15 questions.');
    const id = req.user.id;
    const result = await submit(req.user, 'whitelist', 'quiz', async conn => {
        const [[attempt]] = await conn.query(`SELECT prompts FROM quiz_attempts WHERE discord_id=? AND attempt_id=?
            AND score IS NULL AND expires_at > ${sqlNow} FOR UPDATE`, [id,attemptId]);
        if (!attempt) fail(409, 'This quiz expired or was already submitted. Reopen the application center.');
        const score = quiz.score(JSON.parse(attempt.prompts), answers);
        await conn.query('UPDATE quiz_attempts SET score=? WHERE discord_id=?', [score,id]);
        let applicationId;
        if (score >= 12 && !req.user.isAdmin) {
            const [saved] = await conn.query(`INSERT INTO applications (discordId,characterName,characterAge,backstory,status,notified)
                VALUES (?, 'Quiz User', 0, 'Passed Whitelist Quiz', 'approved', 1)${db.isPostgres ? ' RETURNING id' : ''}`, [id]);
            applicationId = saved.insertId;
        } else if (!req.user.isAdmin) {
            await conn.query(`UPDATE discord_users SET cooldown_expiry=${sqlCooldown} WHERE discord_id=?`, [id]);
        }
        return { passed: score >= 12, score, total: 15, applicationId };
    });
    const { passed, score, total, applicationId } = result;
    if (req.user.isAdmin) return res.json({passed,score,total,message:'Practice result only. No roles or cooldowns changed.'});
    let granted = false;
    if (passed) {
        granted = await role(id, whitelistRole);
        if (!granted) await db.query('UPDATE applications SET notified=0 WHERE id=?', [applicationId]);
        else await db.query('UPDATE quiz_attempts SET granted=1 WHERE discord_id=? AND attempt_id=?', [id,attemptId]);
    }
    await notify(decisionChannel(),
        'Whitelist quiz for <@' + id + '> scored ' + score + '/15. ' + (passed ? (granted ? 'Whitelisted.' : 'Role delivery pending.') : 'Cooldown started.'));
    res.json({ passed, score, total, granted, message: passed ?
        (granted ? 'You passed and received the whitelist role.' : 'You passed. Discord role delivery is pending. Contact staff if it does not appear.') :
        'Please review the rules. You may try again in 24 hours.' });
});

for (const [type, keys] of Object.entries(departments)) {
    router.post('/submit/' + type, async (req, res) => {
        await requireFormAccess(req.user, type, 'form');
        const b = req.body;
        const answers = {
            ...Object.fromEntries(keys.map(key => [key, field(b[key],key)])),
            ...scenarioResponses(type, req.user.id, b.scenarioAnswers)
        };
        const columns = { discord_id: req.user.id, irl_age: age(type === 'staff' ? b.age : b.irlAge), status: 'pending',
            responses: JSON.stringify(answers), originality: report(answers) };
        if (type !== 'staff') {
            columns.irl_name = field(b.irlName, 'your name', 100);
            columns.character_name = field(b.icName, 'a character name', 100);
        }
        if (type === 'pd') Object.assign(columns, {
            experience: answers.backstory, reason: answers.whyJoinPD, scenario_cop: answers.ruleBreakers
        });
        if (type === 'ems') Object.assign(columns, { medical_knowledge: answers.emsRole, scenarios: answers.emsScene });
        if (type === 'staff') Object.assign(columns, {
            experience: answers.experience, weekly_hours: field(b.hours, 'weekly availability', 80),
            responsibilities: answers.responsibilities, definitions: answers.definitions, scenarios: answers.scenarios
        });
        // Only the server-defined fields above supply SQL identifiers.
        const names = Object.keys(columns);
        const sql = `INSERT INTO ${type}_applications (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`;
        await submit(req.user, type, 'form', conn => conn.query(sql, Object.values(columns)));
        await notify(process.env[type.toUpperCase() + '_LOG_CHANNEL_ID'], 'New ' + type.toUpperCase() + ' application from <@' + req.user.id + '>.');
        res.status(201).json({ success:true, message:'Application received.' });
    });
}
module.exports = router;
