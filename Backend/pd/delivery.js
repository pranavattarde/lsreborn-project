'use strict';

const { timingSafeEqual } = require('node:crypto');
const db = require('../db');
const { transaction } = require('../operations');
const sheets = require('./sheets');
const discord = require('./discord');
const { requireThat } = require('./personnel');

const gameCodes = new Set(['offline','identity_mismatch','mapping_missing','job_conflict','callsign_conflict',
    'badge_conflict','job_update_failed','disabled','invalid_payload','unexpected','applied','multiple_jobs']);
const gameConfigured = () => (process.env.PD_BRIDGE_SECRET?.trim().length || 0) >= 32;
function bridgeOnly(req, res, next) {
    if (!gameConfigured()) return res.status(503).json({ message:'Game sync is not configured.' });
    const desired = Buffer.from('Bearer ' + process.env.PD_BRIDGE_SECRET.trim());
    const provided = Buffer.from(req.get('Authorization') || '');
    if (provided.length !== desired.length || !timingSafeEqual(provided, desired)) return res.sendStatus(401);
    next();
}

// Every write first checks and publishes the exact sheet row. No in-game
// promotion or public success message follows a conflicting sheet update.
// Atomic expiring leases allow multiple web workers and recovery after shutdown.
async function claim(destination, limit) {
    return transaction(async conn => {
        const now = Date.now();
        const [jobs] = await conn.query(`SELECT d.event_id,d.attempts,e.payload
            FROM pd_delivery d JOIN pd_decisions e ON e.event_id=d.event_id
            WHERE d.destination=? AND d.state='pending' AND d.due_ms<=?
              AND (d.destination='sheet' OR NOT EXISTS (
                SELECT 1 FROM pd_delivery s WHERE s.event_id=d.event_id AND s.destination='sheet' AND s.state<>'sent'
              ))
            ORDER BY e.seq_no LIMIT ? FOR UPDATE`, [destination, now, limit]);
        for (const job of jobs) {
            await conn.query(`UPDATE pd_delivery SET attempts=attempts+1, due_ms=?
                WHERE event_id=? AND destination=?`, [now + 120000, job.event_id, destination]);
        }
        return jobs.map(j => ({ event:JSON.parse(j.payload), attempt:j.attempts + 1 }));
    });
}
async function finish(id, destination, attempt, issue = null) {
    const waitForLogin = issue === 'offline';
    const hold = issue && !waitForLogin && (
        attempt >= 6 || issue === 'sheet_conflict' || issue === 'discord_unconfigured'
        || (destination === 'game' && !['job_update_failed','unexpected'].includes(issue)));
    const state = !issue ? 'sent' : hold ? 'blocked' : 'pending';
    const delay = waitForLogin ? 20000 : Math.min(300000, 3000 * 2 ** Math.min(attempt, 6));
    await db.query(`UPDATE pd_delivery SET state=?,issue=?,due_ms=?
        WHERE event_id=? AND destination=? AND attempts=? AND state='pending'`,
        [state, issue, issue ? Date.now() + delay : 0, id, destination, attempt]);
}
async function pull() {
    const jobs = await claim('game', 10);
    // Never forward the interview, private reason, or manager identity to FiveM.
    return jobs.map(({event:e}) => ({
        id:e.id, action:e.action === 'link' ? 'appoint' : e.action, citizenId:e.citizenId, discordId:e.discordId,
        department:e.department, rank:e.rank, callsign:e.callsign, badge:e.badge, strikes:e.strikes,
    }));
}
async function acknowledge({id,ok,code}) {
    requireThat(typeof id === 'string' && /^[a-f0-9]{24}$/.test(id) && gameCodes.has(code) &&
        ok === (code === 'applied'), 'Invalid game response.', 400);
    const [rows] = await db.query("SELECT state,attempts FROM pd_delivery WHERE event_id=? AND destination='game'", [id]);
    const job = rows[0];
    requireThat(job?.attempts > 0, 'Unknown or undelivered game update.', 404);
    if (job.state === 'pending') await finish(id, 'game', job.attempts, ok ? null : code);
}
function worker(invalidate) {
    let timer, active, stopped = false;
    async function run() {
        for (const destination of ['sheet','discord']) {
            for (let i=0; i<10 && !stopped; i++) {
                const [job] = await claim(destination, 1);
                if (!job) break;
                let issue;
                try {
                    if (destination === 'sheet') {
                        await sheets.writeEvent(job.event);
                        invalidate();
                    } else await discord.notify(job.event);
                } catch (error) {
                    issue = error.code === 'PD_SHEET_CONFLICT' ? 'sheet_conflict'
                        : /^discord_(?:unconfigured|\d{3})$/.test(error.code) ? error.code : destination + '_unavailable';
                }
                await finish(job.event.id, destination, job.attempt, issue);
            }
        }
    }
    const wake = () => {
        if (stopped || active) return;
        clearTimeout(timer);
        active = run().catch(() => console.warn('[PD] Delivery deferred until database recovery.')).finally(() => {
            active = null;
            if (!stopped) timer = setTimeout(wake, 12000).unref();
        });
    };
    return { wake, async stop() { stopped = true; clearTimeout(timer); await active; } };
}
module.exports = { bridgeOnly, gameConfigured, pull, acknowledge, worker, claim, finish };
