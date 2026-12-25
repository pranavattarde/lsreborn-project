// Optional PostgreSQL worker for deployments without the Python Discord bot.
// notified=0 needs role synchronization, 2 only needs a written decision
// announcement, and 1 is complete or claimed by the API/announcement sender.
const db = require('./db');
const { transaction } = require('./operations');
const { botToken, decisionChannel, guild } = require('./discordReadiness');

const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const batchSize = 8;
const interval = 15000;
let timer, pending, cursor = '', retryAt = 0;
let stopping = false;

function config() {
    if (process.env.LSR_ROLE_WORKER !== 'true' || !db.isPostgres || !botToken() || !validId(guild())) return null;
    const env = process.env;
    const roles = {
        waiting: env.WAITING_FOR_APPROVAL_ROLE_ID?.trim(),
        applicant: env.APPLICATION_ROLE_ID?.trim(),
        premium: env.PREMIUM_APPLICANT_ROLE_ID?.trim(),
        cooldown: env.COOLDOWN_ROLE_ID?.trim(),
        whitelist: env.WHITELISTED_ROLE_ID?.trim() || '1322674155107127458'
    };
    const ids = Object.values(roles).filter(Boolean);
    // Include the auth module's built-in role defaults even when an operator
    // has not set a dedicated staff or command override.
    const privileged = [
        guild(), env.STAFF_ROLE_ID?.trim() || '1330603132094386238',
        env.LSR_ADMIN_ROLE_ID?.trim() || '1323071939476066344',
        env.PD_HIGH_COMMAND_ROLE_ID?.trim() || '1333342119569522729',
        '1585910327227318292', '1409962915091578920',
        env.EMS_HIGH_COMMAND_ROLE_ID?.trim() || '1415224352986759231'
    ];
    if (new Set(ids).size !== ids.length || ids.some(id => !validId(id) || privileged.includes(id))) return null;
    return roles;
}

async function request(path, method, signal, body) {
    const res = await fetch('https://discord.com/api/v10' + path, {
        method, signal, redirect: 'error',
        headers: { Authorization: 'Bot ' + botToken(), 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body)
    });
    if (res.status === 429) {
        const seconds = Number(res.headers.get('retry-after'));
        retryAt = Date.now() + 1000 * (Number.isFinite(seconds) && seconds > 0 ? seconds : 60);
    }
    if (method === 'GET' && res.ok) return res.json();
    await res.body?.cancel();
    if (!res.ok) throw Object.assign(new Error('Discord request refused'), { status: res.status });
}

async function memberRoles(id, signal) {
    const path = '/guilds/' + guild() + '/members/' + id;
    const member = await request(path, 'GET', signal);
    if (member?.user?.id !== id || !Array.isArray(member.roles)) throw new Error('Member unavailable');
    const held = new Set(member.roles);
    async function set(role, enabled) {
        if (!role || held.has(role) === enabled) return;
        await request(path + '/roles/' + role, enabled ? 'PUT' : 'DELETE', signal);
        if (enabled) held.add(role);
        else held.delete(role);
    }
    return { held, set };
}

// API submissions already lock discord_users before writing applications.
// NOWAIT never falls through to an older application if a reviewer owns the
// newest one. The transaction-scoped advisory lock also covers rolling deploys.
async function reconcile(conn, id, roles) {
    const [[lock]] = await conn.query('SELECT pg_try_advisory_xact_lock(1280528962, 1) AS acquired');
    if (!lock.acquired) return;
    const [[user]] = await conn.query(`SELECT original_applicant_role_id,
        cooldown_expiry <= statement_timestamp() AS expired,
        cooldown_expiry > statement_timestamp() AS cooling
        FROM discord_users WHERE discord_id=? FOR UPDATE SKIP LOCKED`, [id]);
    if (!user) return;
    const [[app]] = await conn.query(`SELECT id, status, notified,
        (characterAge=0 AND characterName='Quiz User' AND backstory='Passed Whitelist Quiz') AS quiz
        FROM applications WHERE discordId=? ORDER BY id DESC LIMIT 1 FOR UPDATE NOWAIT`, [id]);
    const current = app && ['pending', 'approved', 'rejected'].includes(app.status);
    const needsRoles = current && app.notified === 0;
    const channel = decisionChannel();
    const message = current && app.status !== 'pending' && !app.quiz;
    const retryMessage = message && app.notified === 2 && validId(channel);
    if (!user.expired && !needsRoles && !retryMessage) return;

    // Keep Discord work bounded below the pool's 15-second idle transaction limit.
    const signal = AbortSignal.timeout(8000);
    const applicantRoles = [roles.premium, roles.applicant].filter(Boolean);
    const member = (user.expired && roles.cooldown) || needsRoles ? await memberRoles(id, signal) : null;

    if (user.expired && roles.cooldown) {
        const original = user.original_applicant_role_id;
        const restore = !app || app.status === 'rejected';
        if (restore && applicantRoles.includes(original) && !member.held.has(roles.whitelist)) {
            await member.set(original, true);
        }
        await member.set(roles.cooldown, false);
        // A new pending application may still need this role after its own review.
        await conn.query(`UPDATE discord_users SET cooldown_expiry=NULL,
            original_applicant_role_id=CASE WHEN ? THEN original_applicant_role_id ELSE NULL END
            WHERE discord_id=? AND cooldown_expiry <= statement_timestamp()`, [app?.status === 'pending', id]);
    }
    if (!needsRoles && !retryMessage) return;

    if (needsRoles) {
        if (app.status === 'pending') {
            if (!roles.waiting || user.cooling || member.held.has(roles.whitelist)) return;
            const original = applicantRoles.find(role => member.held.has(role));
            if (original && (!applicantRoles.includes(user.original_applicant_role_id)
                || (original === roles.premium && original !== user.original_applicant_role_id))) {
                // Commit the original role before taking it away, even if a
                // later call fails or this worker is interrupted.
                await conn.query('UPDATE discord_users SET original_applicant_role_id=? WHERE discord_id=?', [original, id]);
                return;
            }
            await member.set(roles.waiting, true);
            for (const role of applicantRoles) await member.set(role, false);
        } else {
            if (app.status === 'approved') {
                if (user.cooling) return;
                await member.set(roles.whitelist, true);
                if (app.quiz) {
                    await conn.query('UPDATE quiz_attempts SET granted=1 WHERE discord_id=? AND score>=12 AND granted=0', [id]);
                }
            } else if (user.cooling) {
                // The API owns expiry. Never extend a cooldown due to a retry.
                if (!roles.cooldown) return;
                await member.set(roles.cooldown, true);
            }
            await member.set(roles.waiting, false);
        }
    }

    // A quiz already got a score notification from the API. Pending applications
    // only need role synchronization. A written announcement is claimed before
    // dispatch so a crash cannot cause another worker to send it twice.
    const send = message && validId(channel);
    const nextState = message && !send ? 2 : 1;
    const [result] = await conn.query(`UPDATE applications SET notified=?
        WHERE id=? AND discordId=? AND status=? AND notified=?`, [nextState, app.id, id, app.status, app.notified]);
    if (result.affectedRows && send) return { channel, id, appId: app.id, status: app.status };
}

async function announce({ channel, id, appId, status }) {
    try {
        await request('/channels/' + channel + '/messages', 'POST', AbortSignal.timeout(5000), {
            content: 'Whitelist application ' + status + ' for <@' + id + '>.',
            allowed_mentions: { parse: [] },
            nonce: 'lsr-' + appId + '-' + status, enforce_nonce: true
        });
    } catch (error) {
        // A timeout or server error after sending is ambiguous. Prefer a
        // missing message to a duplicate. Only definite refusals can retry.
        if (error.status >= 400 && error.status < 500 && error.status !== 408) {
            await db.query('UPDATE applications SET notified=2 WHERE id=? AND discordId=? AND status=? AND notified=1',
                [appId, id, status]);
        }
        console.warn('[ROLE WORKER] Written decision announcement unconfirmed.');
    }
}

async function poll(roles) {
    if (Date.now() < retryAt) return;
    // Cursor rotation prevents a missing Discord member starving later rows.
    const [rows] = await db.query(`SELECT discord_id FROM (
        SELECT a.discordId AS discord_id FROM applications a
        WHERE a.notified IN (0,2) AND a.status IN ('pending','approved','rejected')
            AND NOT EXISTS (SELECT 1 FROM applications newer WHERE newer.discordId=a.discordId AND newer.id>a.id)
        UNION
        SELECT discord_id FROM discord_users WHERE cooldown_expiry <= statement_timestamp()
    ) candidates WHERE discord_id > ? ORDER BY discord_id LIMIT ?`, [cursor, batchSize]);
    for (const { discord_id: id } of rows) {
        if (stopping || Date.now() < retryAt) return;
        cursor = id;
        if (!validId(id)) continue;
        try {
            const delivery = await transaction(conn => reconcile(conn, id, roles));
            if (delivery) await announce(delivery);
        } catch (error) {
            if (error.code !== '55P03') console.warn('[ROLE WORKER] Role sync deferred.');
        }
    }
    if (rows.length < batchSize) cursor = '';
}

function runOnce() {
    if (pending) return pending;
    const roles = config();
    if (!roles || stopping) return Promise.resolve();
    pending = poll(roles).catch(() => {
        console.warn('[ROLE WORKER] Database unavailable. Retrying later.');
    }).finally(() => { pending = null; });
    return pending;
}

function start() {
    if (timer || process.env.LSR_ROLE_WORKER !== 'true') return;
    if (!config()) {
        console.warn('[ROLE WORKER] Check PostgreSQL and Discord configuration. Worker disabled.');
        return;
    }
    stopping = false;
    timer = setInterval(runOnce, interval);
    timer.unref();
    console.info('[ROLE WORKER] Discord role retries and cooldowns enabled.');
}

async function stop() {
    stopping = true;
    clearInterval(timer);
    timer = null;
    await pending;
}

module.exports = { start, stop, runOnce };
