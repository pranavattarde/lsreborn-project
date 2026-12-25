const router = require('express').Router();
const db = require('../db');
const { isAuthenticated } = require('../middleware/auth');
const { adminOnly, transaction } = require('../operations');
const { initializeAudit, recordAudit } = require('../audit');
const { formSettings } = require('../formSettings');
const pdInterview = require('../pdInterview');
const {websiteOnly,table}=require('../pd/workspace');
const government=require('../government');

router.initialize = () => initializeAudit(db);

const departments = ['pd', 'ems', 'staff'];
function canReviewPD(user) {
    return user.isPDManagement === true || user.isPDHR === true;
}
function canReview(user, department) {
    if (department === 'pd') return canReviewPD(user);
    return user.isAdmin || (department === 'ems' && user.isEMSLead);
}

router.use((req, res, next) => {
    // Dashboard reads share the short per-session membership cache. A decision,
    // settings change, audit read or explicit refresh always rechecks Discord.
    const refreshRoles = !['GET','HEAD'].includes(req.method) ||
        /^\/audit\/?$/i.test(req.path) || req.query.refresh === '1';
    return isAuthenticated(req, res, next, { refreshRoles });
});
router.get('/audit', adminOnly, async (req, res) => {
    const [rows] = await db.query(`SELECT id, actor_id AS user, action_text AS action, created_at AS timestamp
        FROM staff_audit ORDER BY id DESC LIMIT 200`);
    res.json(req.user.isPDManagement === true ? rows : rows.filter(row =>
        !/^(PD |Form pd )/i.test(row.action) || (req.user.isPDHR === true && /^PD application #/i.test(row.action))));
});

router.get('/settings', async (req, res) => {
    const { isStaff, isAdmin, isEMSLead } = req.user;
    if (!(isStaff || isAdmin || canReviewPD(req.user) || isEMSLead)) {
        return res.status(403).json({ message: 'Staff or department lead access required.' });
    }
    const settings = await formSettings();
    res.json(req.user.isPDManagement === true ? settings : settings.filter(row => row.form_name !== 'pd'));
});

router.post('/settings/server-mode', adminOnly, async (req, res) => {
    const { serverMode } = req.body || {};
    if (!['allowlisted', 'whitelisted'].includes(serverMode)) {
        return res.status(400).json({ message: 'Choose Allowlisted or Whitelisted.' });
    }
    await transaction(async conn => {
        const [[current]] = await conn.query('SELECT server_mode FROM server_settings WHERE id = 1 FOR UPDATE');
        if (!current) throw new Error('Server settings unavailable.');
        if (current.server_mode === serverMode) return;
        await conn.query('UPDATE server_settings SET server_mode = ? WHERE id = 1', [serverMode]);
        await recordAudit(conn, req.user.id, 'Server mode changed from ' + current.server_mode + ' to ' + serverMode);
    });
    res.json({ success: true, serverMode, message: 'Server mode updated to ' + serverMode + '.' });
});

async function applyChange(userId, sql, values, action, whitelist = false, afterChange) {
    return transaction(async conn => {
        if (whitelist) {
            const [[current]] = await conn.query('SELECT server_mode FROM server_settings WHERE id = 1 FOR SHARE');
            if (current?.server_mode !== 'whitelisted') {
                throw Object.assign(new Error('Citizenship settings paused'), {
                    status: 409, publicMessage: 'Switch to Whitelisted mode to change citizenship settings.'
                });
            }
        }
        const [result] = await conn.query(sql, values);
        if (result.affectedRows === 0) return false;
        if(afterChange)await afterChange(conn);
        await recordAudit(conn, userId, action);
        return true;
    });
}

router.post('/settings/toggle', async (req, res) => {
    const { formName, isOpen } = req.body || {};
    if (![...departments, 'whitelist'].includes(formName) || ![0, 1, true, false].includes(isOpen)) {
        return res.status(400).json({ message: 'Invalid form or status.' });
    }
    if (formName === 'pd' ? req.user.isPDManagement !== true : !canReview(req.user, formName)) {
        return res.status(403).json({ message: 'Insufficient permissions to toggle this form.' });
    }
    const message = `Form ${formName} status updated to ${isOpen ? 'OPEN' : 'CLOSED'}`;
    const changed = await applyChange(req.user.id, 'UPDATE form_settings SET is_open = ? WHERE form_name = ?',
        [Number(isOpen), formName], message, formName === 'whitelist');
    if (!changed) return res.status(404).json({ message: 'Form settings are missing.' });
    res.json({ success: true, message });
});

router.post('/settings/whitelist/switch', adminOnly, async (req, res) => {
    const { type } = req.body || {};
    if (!['quiz', 'form'].includes(type)) return res.status(400).json({ message: 'Invalid type specified.' });
    const message = `Whitelist type switched to ${type.toUpperCase()}`;
    const changed = await applyChange(req.user.id, "UPDATE form_settings SET type = ? WHERE form_name = 'whitelist'",
        [type], message, true);
    if (!changed) return res.status(404).json({ message: 'Whitelist settings are missing.' });
    res.json({ success: true, message });
});

// Table names come exclusively from the fixed list above.
for (const department of departments) {
    const permitted = (req, res, next) => canReview(req.user, department)
        ? next() : res.status(403).json({ message: 'Department access required.' });

    router.get('/' + department, permitted, async (req, res) => {
        const [rows] = await db.query(`SELECT * FROM ${department}_applications ORDER BY id DESC`);
        // A test outcome does not consume a real interview or change an application.
        if (department==='pd' && rows.some(row=>row.status==='approved')) {
            try {
                const [saved]=await db.query('SELECT application_id,payload FROM '+table('decisions')+' WHERE application_id>0');
                const decisions=new Map(saved.map(row=>[row.application_id,JSON.parse(row.payload).action]));
                for (const row of rows) {
                    const outcome=decisions.get(row.id);
                    if (outcome) row.pdResult={outcome,websiteOnly};
                }
            } catch {
                // The application dashboard remains available during portal setup.
                console.warn('[PD] Interview outcomes temporarily unavailable.');
            }
        }
        res.json(rows);
    });

    router.put('/' + department + '/:id', permitted, async (req, res) => {
        const { id } = req.params;
        const { status, reason = '', interviewAt } = req.body || {};
        if (!/^[1-9]\d{0,9}$/.test(id) || Number(id)>2147483647 || !['approved', 'rejected'].includes(status)
            || typeof reason !== 'string' || reason.length > 1500) {
            return res.status(400).json({ message: 'Invalid application ID, decision or review reason.' });
        }
        // A PD approval and its pending notification are committed together.
        if (department === 'pd' && status === 'approved') {
            if (!pdInterview.validSchedule(interviewAt)) return res.status(400).json({ message: 'Choose a future interview date and time (IST).' });
            const changed = await applyChange(req.user.id,
                "UPDATE pd_applications SET status='approved', review_reason=?, interview_at=?, interview_delivery='pending', interview_retry_at=0 WHERE id=? AND status='pending' AND discord_id<>?",
                [reason.trim() || null, interviewAt, id, req.user.id], 'PD application #' + id + ' approved and interview scheduled',false,
                !websiteOnly && government.status().enabled ? async conn=>{
                    const [[app]]=await conn.query('SELECT character_name,discord_id FROM pd_applications WHERE id=?',[id]);
                    await government.enqueue(conn,{id:'interview-'+id,applicationId:Number(id),action:'interview_reminder',
                        interviewAt,icName:app.character_name,discordId:app.discord_id});
                } : null);
            if (!changed) return res.status(409).json({ message: 'Only pending applications from other people can be reviewed. Refresh to check the current decision.' });
            // The appointment is already committed. A slow Discord channel
            // must not make staff think the scheduling request failed.
            const delivery = await pdInterview.sendAfterApproval(id);
            return res.json({ success: true, discordUpdated: delivery === 'sent', interviewDelivery: delivery });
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
