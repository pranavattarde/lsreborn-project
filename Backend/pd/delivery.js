'use strict';

const { timingSafeEqual,createHash } = require('node:crypto');
const db = require('../db');
const { transaction } = require('../operations');
const { gameMode,viaRelay } = require('./workspace');
const discord = require('./discord');
const saleRole = require('./saleRole');
const { requireThat } = require('./personnel');

const gameCodes = new Set(['offline','identity_mismatch','mapping_missing','job_conflict','callsign_conflict',
    'badge_conflict','job_update_failed','disabled','invalid_payload','unexpected','applied','multiple_jobs']);
const digest=value=>createHash('sha256').update(value).digest();
let paired;
async function loadPairing(){
    if(!viaRelay)return;
    await db.query('CREATE TABLE IF NOT EXISTS pd_bridge_pair (id INT PRIMARY KEY, fingerprint CHAR(64) NOT NULL)');
    const [[row]]=await db.query('SELECT fingerprint FROM pd_bridge_pair WHERE id=1');
    paired=row&&/^[a-f0-9]{64}$/.test(row.fingerprint)?Buffer.from(row.fingerprint,'hex'):null;
}
function activeKey(){
    const override=process.env.PD_BRIDGE_SECRET?.trim();
    if(override)return override.length>=32?digest(override):null;
    return paired;
}
const gameConfigured = () => gameMode && Boolean(activeKey());
const siteKey = () => gameConfigured() ? require('./channel').deriveKey(activeKey()) : null;
function bridgeOnly(req, res, next) {
    if (!gameConfigured()) return res.status(503).json({ message:'Game sync is not configured.' });
    const provided=/^Bearer ([!-~]{32,256})$/.exec(req.get('Authorization')||'');
    if (!provided || !timingSafeEqual(digest(provided[1]),activeKey())) return res.sendStatus(401);
    next();
}

// Sheets backups never gate jobs. Only live changes enter this table.
// Atomic expiring leases allow multiple web workers and recovery after shutdown.
async function claim(destination, limit) {
    return transaction(async conn => {
        const now = Date.now();
        const [jobs] = await conn.query(`SELECT d.event_id,d.attempts,d.state,e.payload
            FROM pd_delivery d JOIN pd_decisions e ON e.event_id=d.event_id
            WHERE d.destination=? AND (d.state='pending' OR (d.destination='discord' AND d.state='posting'))
              AND d.due_ms<=?
              AND (d.destination NOT IN ('discord','sale') OR NOT EXISTS (SELECT 1 FROM pd_delivery n
                  WHERE n.event_id=d.event_id AND n.destination='native' AND n.state<>'sent'))
            ORDER BY e.seq_no LIMIT ? FOR UPDATE`, [destination, now, limit]);
        for (const job of jobs) {
            // A restart between a Discord POST and the receipt can leave a
            // message on the channel. Hold it for review, never auto-repost.
            if (job.state==='posting') {
                await conn.query(`UPDATE pd_delivery SET state='blocked',issue='discord_unavailable',due_ms=0
                    WHERE event_id=? AND destination='discord' AND state='posting'`,[job.event_id]);
                continue;
            }
            await conn.query(`UPDATE pd_delivery SET attempts=attempts+1, due_ms=?, state=?
                WHERE event_id=? AND destination=?`,
                [now + 120000, destination==='discord' ? 'posting' : 'pending', job.event_id, destination]);
        }
        return jobs.filter(j=>j.state==='pending').map(j => ({ event:JSON.parse(j.payload), attempt:j.attempts + 1 }));
    });
}
async function finish(id, destination, attempt, issue = null, retryAfterMs = 0) {
    const waitForLogin = issue === 'offline';
    // Only an explicit rejection confirms that no message was created.
    if (destination==='discord' && issue && issue!=='discord_unconfigured' &&
        (!/^discord_4\d\d$/.test(issue) || issue==='discord_408')) issue='discord_unavailable';
    const hold = destination==='sale' ? issue && !['sale_429','sale_unavailable'].includes(issue) : issue && !waitForLogin && (
        attempt >= 6 || issue === 'sheet_conflict' || issue === 'discord_unconfigured' || issue === 'discord_unavailable'
        || (destination === 'game' && !['job_update_failed','unexpected'].includes(issue)));
    const state = !issue ? 'sent' : hold ? 'blocked' : 'pending';
    const delay = waitForLogin ? 20000 : Math.max(retryAfterMs,Math.min(300000, 3000 * 2 ** Math.min(attempt, 6)));
    await db.query(`UPDATE pd_delivery SET state=?,issue=?,due_ms=?
        WHERE event_id=? AND destination=? AND attempts=? AND state=?`,
        [state, issue, issue ? Date.now() + delay : 0, id, destination, attempt, destination==='discord'?'posting':'pending']);
}
async function pull() {
    const jobs = await claim('game', 10);
    // Never forward the interview, private reason, or manager identity to FiveM.
    return jobs.map(({event:e}) => ({
        id:e.id, action:e.action === 'link' ? 'appoint' : ['overturn','correct'].includes(e.action) ? 'strike' : e.action, citizenId:e.citizenId, discordId:e.discordId,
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
function worker() {
    let timer, active, stopped = false;
    async function run() {
        for (const destination of (require('./workspace').native ? ['native','sale','discord'] : ['discord'])) {
            if (destination==='sale' && saleRole.paused()) continue;
            for (let i=0; i<10 && !stopped; i++) {
                const [job] = await claim(destination, 1);
                if (!job) break;
                let issue, retryAfterMs;
                try {
                    if (destination==='native') await require('./native').send(job.event);
                    else if (destination==='sale') await saleRole.sync(job.event);
                    else await discord.notify(job.event);
                } catch (error) {
                    const allowed = destination==='sale' ? /^sale_(?:unconfigured|conflict|403|404|429)$/ :
                        /^discord_(?:unconfigured|\d{3})$/;
                    issue = allowed.test(error.code) ? error.code : destination + '_unavailable';
                    if (issue.endsWith('_429')) retryAfterMs=error.retryAfterMs;
                }
                await finish(job.event.id, destination, job.attempt, issue, retryAfterMs);
                if (issue?.endsWith('_429')) break;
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
module.exports = { loadPairing,bridgeOnly, gameConfigured, siteKey, pull, acknowledge, worker, claim, finish };
