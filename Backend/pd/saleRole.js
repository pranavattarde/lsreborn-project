'use strict';

const { botToken, guild } = require('../discordReadiness');
const db = require('../db');
const { transaction } = require('../operations');
const { snowflake } = require('./personnel');
const { native } = require('./workspace');

// Only the base law enforcement role can be changed by personnel events.
const guildId = '1322660458888695818';
const roleId = '1409962915091578920';
const eventMember = db.isPostgres ? "(e.payload::json ->> 'discordId')" :
    "JSON_UNQUOTE(JSON_EXTRACT(e.payload,'$.discordId'))";
const configured = () => guild() === guildId && Boolean(botToken());
const api = 'https://discord.com/api/v10';
const failed = (code, retryAfterMs) => Object.assign(new Error(code), {code, retryAfterMs});
let pausedUntil = 0;
const paused = () => Date.now() < pausedUntil;

async function readiness() {
    if (!configured()) return 'unconfigured';
    const signal = AbortSignal.timeout(6000);
    async function read(path) {
        const response = await fetch(api + path, {
            signal, redirect:'error', headers:{Authorization:'Bot ' + botToken()}
        });
        if (!response.ok) {
            await response.body?.cancel();
            throw failed('sale_unavailable');
        }
        return response.json();
    }
    try {
        const bot = await read('/users/@me');
        if (!snowflake(bot?.id)) return 'unverified';
        const [member, roles] = await Promise.all([
            read('/guilds/' + guildId + '/members/' + bot.id),
            read('/guilds/' + guildId + '/roles')
        ]);
        const target = roles.find(r => r.id === roleId);
        if (!target) return 'missing role';
        if (target.managed) return 'role managed';
        const assigned = roles.filter(r => r.id === guildId || member.roles.includes(r.id));
        const permissions = assigned.reduce((mask, r) => mask | BigInt(r.permissions), 0n);
        if (!(permissions & ((1n << 28n) | 8n))) return 'missing Manage Roles';
        const above = assigned.some(r => r.id !== guildId && (r.position > target.position ||
            (r.position === target.position && BigInt(r.id) < BigInt(target.id))));
        return above ? 'ready' : 'bot role too low';
    } catch { return 'unverified'; }
}

async function apply(discordId, grant) {
    if (!configured()) throw failed('sale_unconfigured');
    if (paused()) throw failed('sale_429', pausedUntil - Date.now());
    const response = await fetch(api + '/guilds/' + guildId + '/members/' + discordId + '/roles/' + roleId, {
        method:grant ? 'PUT' : 'DELETE', signal:AbortSignal.timeout(5000), redirect:'error',
        headers:{
            Authorization:'Bot ' + botToken(),
            'X-Audit-Log-Reason':encodeURIComponent(grant ? 'LSReborn PD appointment' : 'LSReborn PD dismissal')
        }
    });
    if (response.status === 204) return;
    const detail = await response.json().catch(() => null);
    if (response.status === 429) {
        const values = [response.headers.get('retry-after'), detail?.retry_after]
            .map(value => Math.ceil(Number(value) * 1000)).filter(ms => Number.isSafeInteger(ms) && ms > 0);
        const delay = values.length ? Math.max(...values) : 60000;
        pausedUntil = Math.max(pausedUntil, Date.now() + delay);
        throw failed('sale_429', delay);
    }
    // A departed guild member has no roles. A missing role or guild is a
    // configuration problem and must remain visible to the managers.
    if (!grant && response.status === 404 && detail?.code === 10007) return;
    if (response.status === 403 || response.status === 404) throw failed('sale_' + response.status);
    if (response.status === 401) throw failed('sale_unconfigured');
    if (response.status === 400) throw failed('sale_conflict');
    throw failed('sale_unavailable');
}

async function sync(event) {
    if (!event?.roleChange) return;
    const grant = event.roleChange === 'grant';
    if (!native || !snowflake(event.discordId) || !event.citizenId || !Number.isSafeInteger(event.badge) ||
        (grant ? !['appoint','link','assign'].includes(event.action) :
            event.roleChange !== 'remove' || event.action !== 'fire')) throw failed('sale_conflict');

    // Serialize this member with the same row updated by hiring, dismissal and
    // game reconciliation. Only one bounded role request runs while locked.
    await transaction(async conn => {
        const [[officer]] = await conn.query(
            'SELECT citizen_id,badge,callsign FROM pd_officers WHERE discord_id=? FOR UPDATE', [event.discordId]);
        if (!officer || officer.citizen_id !== event.citizenId || officer.badge !== event.badge)
            throw failed('sale_conflict');
        // Personnel commits allow at most one unconfirmed job per member.
        // Look at that job plus the most recent confirmed role change.
        const [jobs] = await conn.query(`SELECT e.event_id,e.payload,d.state,n.state AS native_state
            FROM pd_decisions e JOIN pd_delivery d ON d.event_id=e.event_id AND d.destination='sale'
            LEFT JOIN pd_delivery n ON n.event_id=e.event_id AND n.destination='native'
            WHERE e.seq_no >= (SELECT seq_no FROM pd_decisions WHERE event_id=?) AND ${eventMember}=?
            ORDER BY e.seq_no DESC LIMIT 2`, [event.id, event.discordId]);
        // A stale retry must not undo a later rehire, even if the same officer
        // has returned to the same slot with the same permanent badge.
        let awaitingRehire = false;
        for (const job of jobs) {
            const saved = JSON.parse(job.payload);
            if (saved.discordId !== event.discordId) throw failed('sale_conflict');
            // The website has already reserved the returning officer's slot,
            // but the previous dismissal is still the effective game state.
            if (job.event_id !== event.id && !grant && saved.roleChange === 'grant' &&
                ['pending','blocked'].includes(job.native_state)) {
                awaitingRehire = true;
                continue;
            }
            if (job.event_id !== event.id || job.state === 'sent') return;
            if (job.state !== 'pending' || saved.roleChange !== event.roleChange ||
                saved.citizenId !== event.citizenId || saved.badge !== event.badge ||
                (Boolean(officer.callsign) !== grant && !awaitingRehire)) throw failed('sale_conflict');
            // Inbound job events already reflect a confirmed game save.
            if (job.native_state !== 'sent' && !(saved.actorId === 'system' && job.native_state == null))
                throw failed('sale_unavailable');
            await apply(event.discordId, grant);
            return;
        }
        throw failed('sale_conflict');
    });
}

module.exports = { readiness, sync, paused };
