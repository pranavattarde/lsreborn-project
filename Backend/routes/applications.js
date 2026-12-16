const router = require('express').Router();
const db = require('../db');
const { decisionChannel } = require('../discordReadiness');
const { isAuthenticated } = require('../middleware/auth');
const { recordAudit } = require('../audit');
const { transaction } = require('../operations');
const { scenarioResponses } = require('../applicationBank');
const { report } = require('../originality/analyze');
const { age, field, fail, submit, requireFormAccess, notify, role, whitelistRole, sqlCooldown, sqlUpdateUser } = require('../applicationTools');

router.use(isAuthenticated);
function staff(req, res, next) {
    if (!req.user.isAdmin && !req.user.isStaff) return res.status(403).json({ message: 'Staff access required.' });
    next();
}
router.get('/', staff, async (req, res) => {
    const [rows] = await db.query('SELECT * FROM applications ORDER BY isPremium DESC, submittedAt DESC');
    res.json(rows);
});

router.post('/', async (req, res) => {
    await requireFormAccess(req.user, 'whitelist', 'form');
    const body = req.body;
    const name = field(body.characterName, 'a character name', 100);
    const story = field(body.backstory, 'a backstory', 12000);
    if (story.split(/\s+/).length < 200) fail(400, 'Your backstory needs at least 200 words.');
    const scenarios = scenarioResponses('whitelist', req.user.id, body.scenarioAnswers);
    const questions = {
        foundUs: field(body.questions?.foundUs, 'how you found us', 500),
        experience: field(body.questions?.experience, 'previous RP experience'),
        ...scenarios
    };
    const serialized = JSON.stringify(questions);
    if (!db.isPostgres && Buffer.byteLength(serialized) > 65535) fail(400, 'Please shorten your written responses.');
    const premium = Number(req.user.roles.includes(process.env.PREMIUM_APPLICANT_ROLE_ID));
    const values = [req.user.id, name, age(body.characterAge), story, field(body.irlName, 'your name', 100),
        age(body.irlAge), serialized, premium, report({ backstory: story, experience: questions.experience, ...scenarios })];
    await submit(req.user, 'whitelist', 'form', conn => conn.query(
        "INSERT INTO applications (discordId,characterName,characterAge,backstory,irlName,irlAge,questions,isPremium,originality,status,notified) VALUES (?,?,?,?,?,?,?,?,?,'pending',0)", values));
    await notify(process.env.LOG_CHANNEL_ID, 'New written whitelist application from <@' + req.user.id + '>.');
    res.status(201).json({ message: 'Application received.' });
});

router.put('/:id', staff, async (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    if (!/^[1-9]\d{0,9}$/.test(id) || !['approved', 'rejected'].includes(status)) fail(400, 'Invalid review decision.');
    const approved = status === 'approved';
    const reason = approved ? null : field(req.body.reason, 'a rejection reason', 1500);
    const discordId = await transaction(async conn => {
        const [[row]] = await conn.query('SELECT discordId, status FROM applications WHERE id = ? FOR UPDATE', [id]);
        if (!row) fail(404, 'Application not found.');
        if (row.status !== 'pending') fail(409, 'Application has already been reviewed.');
        if (row.discordId === req.user.id) fail(403, 'Another reviewer must review your application.');
        await conn.query('UPDATE applications SET status = ?, reason = ?, notified = 1 WHERE id = ?', [status, reason, id]);
        if (!approved) await conn.query(`INSERT INTO discord_users (discord_id,username,cooldown_expiry)
            VALUES (?, '', ${sqlCooldown}) ${sqlUpdateUser} cooldown_expiry=${sqlCooldown}`, [row.discordId]);
        await recordAudit(conn, req.user.id, 'Whitelist #' + id + ' ' + status);
        return row.discordId;
    });
    const actions = [];
    if (approved || process.env.COOLDOWN_ROLE_ID) actions.push(role(discordId, approved ? whitelistRole : process.env.COOLDOWN_ROLE_ID));
    if (process.env.WAITING_FOR_APPROVAL_ROLE_ID) actions.push(role(discordId, process.env.WAITING_FOR_APPROVAL_ROLE_ID, 'DELETE'));
    const synced = (await Promise.all(actions)).every(Boolean);
    const delivered = synced && await notify(decisionChannel(),
        'Whitelist application ' + status + ' for <@' + discordId + '>.', 'lsr-' + id + '-' + status);
    if (!delivered) {
        // The bot retries idempotent role updates and notification on its next poll.
        await db.query('UPDATE applications SET notified=0 WHERE id=? AND status=?', [id,status]);
    }
    res.json({ success: true, discordUpdated: delivered, message: delivered ? 'Decision recorded.' :
        'Decision recorded. Discord delivery is pending. Check the bot and channel settings.' });
});
module.exports = router;
