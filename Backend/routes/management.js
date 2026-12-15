const router = require('express').Router();
const db = require('../db');
const { isAuthenticated } = require('../middleware/auth');
const { adminOnly, transaction } = require('../operations');
const { initializeAudit, recordAudit } = require('../audit');

router.initialize = () => initializeAudit(db);

const departments = ['pd', 'ems', 'staff'];
function canManage(user, department) {
    return user.isAdmin || (department === 'pd' && user.isPDLead) || (department === 'ems' && user.isEMSLead);
}

router.use(isAuthenticated);
router.get('/audit', adminOnly, async (req, res) => {
    const [rows] = await db.query(`SELECT id, actor_id AS user, action_text AS action, created_at AS timestamp
        FROM staff_audit ORDER BY id DESC LIMIT 200`);
    res.json(rows);
});

router.get('/settings', async (req, res) => {
    const { isStaff, isAdmin, isPDLead, isEMSLead } = req.user;
    if (!(isStaff || isAdmin || isPDLead || isEMSLead)) {
        return res.status(403).json({ message: 'Staff or department lead access required.' });
    }
    const [rows] = await db.query('SELECT form_name, is_open, type FROM form_settings');
    res.json(rows);
});

async function applyChange(userId, sql, values, action) {
    return transaction(async conn => {
        const [result] = await conn.query(sql, values);
        if (result.affectedRows === 0) return false;
        await recordAudit(conn, userId, action);
        return true;
    });
}

router.post('/settings/toggle', async (req, res) => {
    const { formName, isOpen } = req.body || {};
    if (![...departments, 'whitelist'].includes(formName) || ![0, 1, true, false].includes(isOpen)) {
        return res.status(400).json({ message: 'Invalid form or status.' });
    }
    if (!canManage(req.user, formName)) {
        return res.status(403).json({ message: 'Insufficient permissions to toggle this form.' });
    }
    const message = `Form ${formName} status updated to ${isOpen ? 'OPEN' : 'CLOSED'}`;
    const changed = await applyChange(req.user.id, 'UPDATE form_settings SET is_open = ? WHERE form_name = ?',
        [Number(isOpen), formName], message);
    if (!changed) return res.status(404).json({ message: 'Form settings are missing.' });
    res.json({ success: true, message });
});

router.post('/settings/whitelist/switch', adminOnly, async (req, res) => {
    const { type } = req.body || {};
    if (!['quiz', 'form'].includes(type)) return res.status(400).json({ message: 'Invalid type specified.' });
    const message = `Whitelist type switched to ${type.toUpperCase()}`;
    const changed = await applyChange(req.user.id, "UPDATE form_settings SET type = ? WHERE form_name = 'whitelist'",
        [type], message);
    if (!changed) return res.status(404).json({ message: 'Whitelist settings are missing.' });
    res.json({ success: true, message });
});

// Table names come exclusively from the fixed list above.
for (const department of departments) {
    const permitted = (req, res, next) => canManage(req.user, department)
        ? next() : res.status(403).json({ message: 'Department access required.' });

    router.get('/' + department, permitted, async (req, res) => {
        const [rows] = await db.query(`SELECT * FROM ${department}_applications ORDER BY id DESC`);
        res.json(rows);
    });

    router.put('/' + department + '/:id', permitted, async (req, res) => {
        const { id } = req.params;
        const { status, reason = '' } = req.body || {};
        if (!/^[1-9]\d{0,9}$/.test(id) || !['approved', 'rejected'].includes(status)
            || typeof reason !== 'string' || reason.length > 1500) {
            return res.status(400).json({ message: 'Invalid application ID, decision or review reason.' });
        }
        // "reason" is the player's answer to "Why join PD?" and must survive review.
        const changed = await applyChange(req.user.id,
            `UPDATE ${department}_applications SET status = ?, review_reason = ? WHERE id = ? AND status = 'pending' AND discord_id <> ?`,
            [status, reason.trim() || null, id, req.user.id], `${department.toUpperCase()} application #${id} ${status}`);
        if (!changed) return res.status(409).json({ message: 'Only pending applications from other people can be reviewed. Refresh to check the current decision.' });
        res.json({ success: true });
    });
}

module.exports = router;
