// Dedicated, persistent PD interview delivery. Never send an invented schedule.
const db = require('./db');
const { botToken, guild } = require('./discordReadiness');

const productionGuild = '1322660458888695818';
const productionChannel = '1519955434096689283';
const outcomeChannel = '1519956243144511558';
const validId = value => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
const interval = 15000;
let timer, running;
const inFlight = new Set();

function dateParts(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
    const time = Date.parse(value + ':00+05:30');
    if (!Number.isFinite(time)) return null;
    const shifted = new Date(time + 330 * 60000).toISOString().slice(0, 16);
    return shifted === value ? { time, value } : null;
}
function validSchedule(value, now = Date.now()) {
    const date = dateParts(value);
    return Boolean(date && date.time > now);
}
function formatSchedule(value) {
    if (!dateParts(value)) throw new Error('Invalid interview time');
    const [date, time] = value.split('T');
    const [year, month, day] = date.split('-');
    const [hour, minute] = time.split(':');
    const h = Number(hour);
    return String(h % 12 || 12).padStart(2, '0') + ':' + minute + ' ' +
        (h < 12 ? 'AM' : 'PM') + ' ' + day + '/' + month + '/' + year;
}
function destination() {
    // The explicit production destination may never leak to a test guild.
    const configured = process.env.PD_INTERVIEW_CHANNEL_ID?.trim();
    if (configured === outcomeChannel) return undefined;
    return configured || (guild() === productionGuild ? productionChannel : undefined);
}
function notification(row) {
    if (!validId(row.discord_id) || typeof row.character_name !== 'string' || !row.character_name.trim()) {
        throw new Error('Missing verified applicant identity');
    }
    // Escape Discord formatting and prevent arbitrary name-supplied mentions.
    const name = row.character_name.trim().replace(/[\\`*_~|<>@]/g, c => c === '@' ? '@\u200b' : '\\' + c).replace(/[\r\n]/g, ' ');
    return {
        content: '<@' + row.discord_id + '> | **IC Name: ' + name + '**\n\n' +
            'Congratulations! Your Police Department application has been accepted.\n' +
            'Your interview is scheduled for **' + formatSchedule(row.interview_at) + '** (IST) at **MRPD**. ' +
            'Hope to see you on time. Please be prepared and make sure to wear **formal attire**.',
        allowed_mentions: { parse: [], users: [row.discord_id], roles: [], replied_user: false },
        nonce: 'lsr-pd-' + row.id,
        enforce_nonce: true
    };
}
async function request(path, method, body) {
    return fetch('https://discord.com/api/v10' + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(5000),
        headers: { Authorization: 'Bot ' + botToken(), 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body)
    });
}
async function update(lease, state, messageId = null, retryAt = 0) {
    // The stage and deadline identify the worker that owns this attempt.
    // A resumed preflight cannot overwrite a later delivery or a decision.
    const [result] = await db.query(`UPDATE pd_applications
        SET interview_delivery=?, interview_message_id=?, interview_retry_at=?
        WHERE id=? AND interview_delivery=? AND COALESCE(interview_retry_at,0)=?`,
        [state, messageId, retryAt, lease.id, lease.stage, lease.until ?? 0]);
    return result.affectedRows === 1;
}
async function beginPost(lease, time) {
    // The result transaction locks this same row and cancels pending or
    // preflight work. Never hold a database connection while calling Discord.
    const sql = "UPDATE pd_applications SET interview_delivery='posting', interview_retry_at=?" +
        " WHERE id=? AND status='approved' AND interview_delivery='sending' AND interview_at=? AND interview_retry_at=?";
    const until = Date.now() + 15000;
    const values = [until, lease.id, time, lease.until];
    let claim;
    try {
        [claim] = await db.query(sql +
            ' AND NOT EXISTS (SELECT 1 FROM pd_decisions d WHERE d.application_id=pd_applications.id)', values);
    } catch (err) {
        // The original scheduler also runs on installations without the PD
        // portal. Permission failures and connection errors must not bypass it.
        if (!['ER_NO_SUCH_TABLE','42P01'].includes(err.code) || !/pd_decisions/i.test(err.message)) throw err;
        [claim] = await db.query(sql, values);
    }
    if (claim.affectedRows !== 1) return false;
    lease.stage = 'posting';
    lease.until = until;
    return true;
}
function retryAt(response) {
    const seconds = Number(response?.headers?.get('retry-after'));
    return Date.now() + Math.max(60000, Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : 0);
}
async function deliver(id) {
    const token = botToken(), channel = destination();
    if (!token || !validId(channel)) return 'pending';
    const [[row]] = await db.query("SELECT id, discord_id, character_name, interview_at, interview_delivery FROM pd_applications WHERE id=? AND status='approved'", [id]);
    if (!row) return 'unavailable';
    if (!row.interview_at) return 'unscheduled';
    if (!['pending','sending'].includes(row.interview_delivery)) return row.interview_delivery || 'unscheduled';
    const now = Date.now();
    const lease = { id, stage:'sending', until:now + 45000 };
    // A lost preflight is safe to reclaim because the POST is fenced below.
    const [claimed] = await db.query(`UPDATE pd_applications SET interview_delivery='sending', interview_retry_at=?
        WHERE id=? AND status='approved' AND interview_delivery IN ('pending','sending')
        AND COALESCE(interview_retry_at,0)<=? AND interview_at=?`,
        [lease.until, id, now, row.interview_at]);
    if (!claimed.affectedRows) return 'pending';
    if (!validSchedule(row.interview_at)) {
        await update(lease, 'expired');
        return 'expired';
    }
    // Validate the destination and only ping the application owner's Discord ID.
    // Preflight errors are safe to retry because no message has been attempted.
    let body;
    try {
        body = notification(row);
    } catch {
        await update(lease, 'invalid');
        return 'invalid';
    }
    try {
        const response = await request('/channels/' + channel, 'GET');
        if (!response.ok) {
            await response.body?.cancel();
            await update(lease, 'pending', null, retryAt(response));
            return 'pending';
        }
        const result = await response.json();
        if (result.id !== channel || result.guild_id !== guild() || ![0, 5].includes(result.type)) {
            await update(lease, 'invalid');
            return 'invalid';
        }
    } catch {
        await update(lease, 'pending', null, retryAt());
        return 'pending';
    }
    if (!validSchedule(row.interview_at)) {
        await update(lease, 'expired');
        return 'expired';
    }
    if (!await beginPost(lease, row.interview_at)) {
        await update(lease, 'superseded');
        return 'superseded';
    }
    // A slow database lock can consume most of the 15s lease. Avoid
    // starting a new request that can overlap a recorded outcome.
    if (lease.until <= Date.now() + 5000 || !validSchedule(row.interview_at)) {
        await update(lease, 'pending');
        return 'pending';
    }
    let response;
    try {
        response = await request('/channels/' + channel + '/messages', 'POST', body);
    } catch {
        // Discord may have accepted the message despite a network failure.
        // Never blindly duplicate an uncertain delivery; staff can reconcile it.
        await update(lease, 'unconfirmed');
        return 'unconfirmed';
    }
    if (!response.ok) {
        const status = response.status;
        await response.body?.cancel();
        if (status >= 400 && status < 500 && status !== 408) {
            await update(lease, 'pending', null, retryAt(response));
            return 'pending';
        }
        await update(lease, 'unconfirmed');
        return 'unconfirmed';
    }
    try {
        const message = await response.json();
        if (!validId(message.id) || message.channel_id !== channel) throw new Error('Unexpected message response');
        return await update(lease, 'sent', message.id) ? 'sent' : 'unconfirmed';
    } catch {
        // The HTTP success is real but its durable receipt was not confirmed.
        await update(lease, 'unconfirmed').catch(() => {});
        return 'unconfirmed';
    }
}
function send(id) {
    const work = deliver(id).catch(() => {
        console.warn('[PD INTERVIEW] Delivery not confirmed; check the application status.');
        return 'unconfirmed';
    }).finally(() => inFlight.delete(work));
    inFlight.add(work);
    return work;
}
async function sendAfterApproval(id, waitMs = 1800) {
    let timeout;
    try {
        return await Promise.race([
            send(id),
            new Promise(resolve => { timeout = setTimeout(resolve, waitMs, 'pending'); })
        ]);
    } finally {
        clearTimeout(timeout);
    }
}
function runOnce() {
    if (running) return running;
    if (!botToken() || !validId(destination())) return Promise.resolve();
    running = (async () => {
        const [rows] = await db.query(`SELECT id, interview_delivery, interview_retry_at FROM pd_applications
            WHERE status='approved' AND interview_at IS NOT NULL
            AND interview_delivery IN ('pending','sending','posting') AND COALESCE(interview_retry_at,0)<=?
            ORDER BY interview_retry_at, id LIMIT 8`, [Date.now()]);
        for (const row of rows) {
            if (row.interview_delivery === 'posting') {
                // A restart after POST can lose the receipt. Require a human
                // check instead of posting a second invitation.
                await update({ id:row.id, stage:'posting', until:row.interview_retry_at }, 'unconfirmed');
            } else await send(row.id);
        }
    })().catch(() => console.warn('[PD INTERVIEW] Retry worker deferred.')).finally(() => { running = null; });
    return running;
}
function start() {
    if (timer) return;
    timer = setInterval(() => { void runOnce(); }, interval).unref();
    void runOnce();
}
async function stop() {
    clearInterval(timer);
    timer = null;
    await running;
    await Promise.allSettled([...inFlight]);
}
module.exports = { validSchedule, formatSchedule, notification, destination, send, sendAfterApproval, runOnce, start, stop };
