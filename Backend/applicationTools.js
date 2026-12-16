const { transaction } = require('./operations');
const { botToken, guild } = require('./discordReadiness');
const db = require('./db');
const { settingsQuery } = require('./formSettings');

// PostgreSQL stores these instants as TIMESTAMPTZ. MySQL DATETIME is UTC.
const sqlNow = db.isPostgres ? 'statement_timestamp()' : 'UTC_TIMESTAMP()';
const sqlCooldown = sqlNow + (db.isPostgres ? " + INTERVAL '24 hours'" : ' + INTERVAL 24 HOUR');
const sqlMinuteAgo = sqlNow + (db.isPostgres ? " - INTERVAL '1 minute'" : ' - INTERVAL 1 MINUTE');
const sqlUpdateUser = db.isPostgres ? 'ON CONFLICT (discord_id) DO UPDATE SET' : 'ON DUPLICATE KEY UPDATE';

function fail(status, publicMessage) {
    throw Object.assign(new Error(publicMessage), { status, publicMessage });
}
function field(value, label, limit = 4000) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) {
        fail(400, 'Please provide ' + label + ' (up to ' + limit + ' characters).');
    }
    return value.trim();
}
function age(value) {
    if (!['string','number'].includes(typeof value) || !/^[1-9][0-9]{0,2}$/.test(String(value)) || Number(value) > 120) {
        fail(400, 'Please enter a valid age in years.');
    }
    return Number(value);
}
function requireDepartmentAccess(user, type, serverMode) {
    if (!user.inGuild) fail(403, 'Join the LSReborn Discord server first.');
    if (user.isAdmin) return;
    if (!user.isStaff && !user.isWhitelisted && !(serverMode === 'allowlisted' && user.isAllowlisted)) {
        fail(403, serverMode === 'allowlisted'
            ? 'An Allowlisted or Whitelisted Discord role is required to apply.' : 'Whitelist required.');
    }
    const roles = [process.env.POLICE_ROLE_ID || process.env.SALE_ROLE_ID || process.env.SALES_ROLE_ID || '1409962915091578920', process.env.EMS_ROLE_ID || '1409963165751574618'];
    if (type !== 'staff' && roles.some(id => user.roles.includes(id))) fail(403, 'Already in PD or EMS.');
}

// Prompt reads and writes share the same access rules. Recheck under a row
// lock when saving, in case an admin closes the form during an application.
async function requireFormAccess(user, type, mode, connection) {
    const [[setting]] = await (connection || db).query(
        settingsQuery + ' WHERE f.form_name = ?' + (connection ? ' FOR SHARE' : ''), [type]);
    if (!setting) fail(503, 'Application settings are temporarily unavailable.');
    if (type === 'whitelist') {
        if (setting.server_mode !== 'whitelisted') fail(403, 'Citizenship applications are temporarily paused.');
        if (!user.isAdmin && user.isWhitelisted) fail(403, 'You are already whitelisted.');
    } else {
        requireDepartmentAccess(user, type, setting.server_mode);
    }
    if (!user.isAdmin && (!setting.is_open || (type === 'whitelist' && mode && setting.type !== mode))) {
        fail(403, 'This form is unavailable. Please check the application center.');
    }
}

async function submit(user, type, mode, save) {
    return transaction(async conn => {
        await requireFormAccess(user, type, mode, conn);
        // A row lock per Discord ID serializes parallel submissions by one person only.
        await conn.query(`INSERT INTO discord_users (discord_id, username) VALUES (?, ?) ${sqlUpdateUser} username = ?`,
            [user.id, user.username, user.username]);
        const [[record]] = await conn.query(`SELECT cooldown_expiry > ${sqlNow} AS cooling FROM discord_users WHERE discord_id = ? FOR UPDATE`, [user.id]);
        if (type === 'whitelist' && record.cooling && !user.isAdmin) fail(403, 'Your 24-hour application cooldown is still active.');
        const table = type === 'whitelist' ? 'applications' : type + '_applications';
        const column = type === 'whitelist' ? 'discordId' : 'discord_id';
        // The first snapshot read follows the per-user lock above, so it sees an
        // earlier submission by this player. Locking absent applications here
        // would also lock gaps where unrelated players need to insert rows.
        const [[pending]] = await conn.query("SELECT id FROM " + table + " WHERE " + column + " = ? AND status = 'pending' LIMIT 1", [user.id]);
        if (pending) fail(409, 'You already have a pending application.');
        if (type === 'whitelist' && !user.isAdmin) {
            const [[approved]] = await conn.query(
                `SELECT id FROM applications WHERE discordId=? AND status='approved' AND (notified=0 OR submittedAt > ${sqlMinuteAgo}) LIMIT 1`, [user.id]);
            if (approved) fail(409, 'Already approved. Please wait for the Discord role to sync.');
        }
        return save(conn);
    });
}

async function discord(path, method, body) {
    const token = botToken();
    if (!token) return false;
    try {
        const res = await fetch('https://discord.com/api/v10' + path, {
            method, headers: { Authorization: 'Bot ' + token, 'Content-Type': 'application/json' },
            redirect: 'error', signal: AbortSignal.timeout(5000),
            body: body ? JSON.stringify({ ...body, allowed_mentions: { parse: [] } }) : undefined
        });
        await res.body?.cancel();
        if (!res.ok) console.warn('Discord delivery unavailable', res.status);
        return res.ok;
    } catch { return false; }
}
function role(id, roleId, method = 'PUT') {
    if (!roleId) return Promise.resolve(false);
    return discord('/guilds/' + guild() + '/members/' + id + '/roles/' + roleId, method);
}
function notify(channel, content, nonce) {
    const body = nonce ? { content, nonce, enforce_nonce: true } : { content };
    return channel ? discord('/channels/' + channel + '/messages', 'POST', body) : Promise.resolve(false);
}
const whitelistRole = process.env.WHITELISTED_ROLE_ID || '1322674155107127458';
module.exports = { age, fail, field, submit, requireFormAccess, notify, role, whitelistRole, sqlNow, sqlCooldown, sqlUpdateUser };
