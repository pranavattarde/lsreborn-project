const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const api = 'https://discord.com/api/v10';
const guildId = () => process.env.ACTIVE_GUILD_ID?.trim() || process.env.GUILD_ID?.trim() || '1322660458888695818';
const isId = value => typeof value === 'string' && /^\d{1,20}$/.test(value);

const cooldowns = new Map();
const discordError = fields => Object.assign(new Error('Discord verification failed'), { dependency:'discord', ...fields });
async function request(path, options, bucket) {
    const retry = (cooldowns.get(bucket) || 0) - Date.now();
    if (retry > 0) throw discordError({status:429,retryAfter:retry/1000});
    cooldowns.delete(bucket);
    const response = await fetch(api + path, { ...options, signal: AbortSignal.timeout(6000), redirect: 'error' });
    if (!response.ok) {
        const status = response.status;
        if (status === 429) {
            const data = await response.json().catch(()=>null);
            const seconds = Math.max(Number(data?.retry_after) || 0, Number(response.headers.get('retry-after')) || 0);
            const retryAfter = Number.isFinite(seconds) && seconds > 0 ? seconds : 3;
            if (cooldowns.size >= 5000) cooldowns.delete(cooldowns.keys().next().value);
            cooldowns.set(bucket, Date.now() + Math.ceil(retryAfter * 1000));
            throw discordError({status,retryAfter});
        }
        if (status === 400 && options.method === 'POST') {
            const data = await response.json().catch(()=>null);
            throw discordError({status,revoked:data?.error === 'invalid_grant'});
        }
        await response.body?.cancel().catch(()=>{});
        throw discordError({ status });
    }
    return response.json();
}

async function discord(path, options = {}) {
    // Bound retry time and isolate provider throttling between credentials.
    // Never replay an OAuth code or refresh grant on an ambiguous failure.
    const bucket = createHash('sha256').update(options.headers?.Authorization || 'oauth').digest('hex');
    const start = Date.now();
    for (let attempt = 0; ; attempt++) {
        try { return await request(path,options,bucket); }
        catch (cause) {
            const err = cause.dependency === 'discord' ? cause : discordError({});
            const delay = err.status === 429 ? Math.ceil(err.retryAfter * 1000) + 30 : 180;
            const transient = !err.status || err.status === 429 || err.status >= 500;
            if (options.method === 'POST' || attempt || !transient || Date.now()-start+delay > 1800) throw err;
            await sleep(delay);
        }
    }
}
function permissions(profile, roles, member) {
    const master = profile.id === process.env.MASTER_ADMIN_ID?.trim();
    const has = (name, fallback) => master || roles.includes(process.env[name]?.trim() || fallback);
    // Only real memberships authorize the police portal, even for site administrators.
    const command=process.env.PD_HIGH_COMMAND_ROLE_ID?.trim() || '1333342119569522729';
    const isPDManagement=member && !['1585910327227318292','1409962915091578920'].includes(command) && roles.includes(command);
    const isPDHR=member && roles.includes('1585910327227318292');
    const isSALE=member && roles.includes('1409962915091578920');
    const canManagePD=isPDManagement || isPDHR;
    return {
        ...profile, roles, inGuild: member || master,
        isAllowlisted: member && roles.includes(process.env.ALLOWLISTED_ROLE_ID?.trim() || '1322673719000305744'),
        isWhitelisted: has('WHITELISTED_ROLE_ID', '1322674155107127458'),
        isStaff: has('STAFF_ROLE_ID', '1330603132094386238'),
        isAdmin: has('LSR_ADMIN_ROLE_ID', '1323071939476066344'),
        isPDLead:canManagePD, isPDManagement, isPDHR, isSALE, canManagePD, canAccessPD:canManagePD||isSALE,
        isEMSLead: has('EMS_HIGH_COMMAND_ROLE_ID', '1415224352986759231'),
    };
}

// Fetch only this guild. A definitive departure always clears the old roles.
async function loadUser({ profile, accessToken }) {
    let member;
    try {
        member = await discord(`/users/@me/guilds/${guildId()}/member`, {
            headers: { Authorization: `Bearer ${accessToken}` },
        });
    } catch (error) {
        if (error.status === 404) return permissions(profile, [], false);
        if (error.status === 401) throw Object.assign(new Error('Discord login expired'), { expired: true });
        const bot = (process.env.ACTIVE_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN || '').trim().replace(/^Bot\s+/i, '');
        if (!bot || error.status === 429) throw error;
        try {
            member = await discord(`/guilds/${guildId()}/members/${profile.id}`, {
                headers: { Authorization: `Bot ${bot}` },
            });
        } catch (fallbackError) {
            if (fallbackError.status === 404) return permissions(profile, [], false);
            throw fallbackError;
        }
    }
    if (!Array.isArray(member?.roles) || !member.roles.every(isId) || (member.user && member.user.id !== profile.id)) {
        throw discordError({});
    }
    // Never authorize a legacy handle from a stale OAuth profile or nickname.
    let discordUsername=member.user?.id===profile.id && typeof member.user.username==='string'
        ? member.user.username : '';
    if (!discordUsername && permissions(profile,member.roles,true).canAccessPD) {
        try {
            const account=await discord('/users/@me',{headers:{Authorization:'Bearer '+accessToken}});
            if(account.id===profile.id && typeof account.username==='string')discordUsername=account.username;
        } catch { /* A missing handle cannot authorize a legacy roster row. */ }
    }
    return permissions({...profile,discordUsername}, member.roles, true);
}

async function identify(code, redirectUri) {
    const token = await discord('/oauth2/token', {
        method: 'POST',
        body: new URLSearchParams({
            client_id: process.env.DISCORD_CLIENT_ID.trim(),
            client_secret: process.env.DISCORD_CLIENT_SECRET.trim(),
            grant_type: 'authorization_code', code, redirect_uri: redirectUri,
        }),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!token?.access_token || !(Number(token.expires_in) > 0)) throw discordError({});
    const expiresAt = Date.now() + Number(token.expires_in) * 1000;
    const user = await discord('/users/@me', { headers: { Authorization: `Bearer ${token.access_token}` } });
    if (!isId(user?.id) || typeof user.username !== 'string') throw discordError({});
    return {
        profile: { id: user.id, username: user.username, avatar: user.avatar || null },
        accessToken: token.access_token, refreshToken: token.refresh_token, expiresAt,
    };
}

async function renewGrant(identity) {
    if (!identity.refreshToken) throw Object.assign(new Error('Discord login expired'), { expired: true });
    let token;
    try {
        token = await discord('/oauth2/token', {
            method: 'POST',
            body: new URLSearchParams({
                client_id: process.env.DISCORD_CLIENT_ID.trim(),
                client_secret: process.env.DISCORD_CLIENT_SECRET.trim(),
                grant_type: 'refresh_token', refresh_token: identity.refreshToken,
            }),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        });
    } catch (err) {
        if (err.revoked) throw Object.assign(new Error('Discord grant revoked'), { expired: true });
        throw err;
    }
    if (!token?.access_token || !(Number(token.expires_in) > 0)) throw discordError({});
    return { ...identity, accessToken: token.access_token, refreshToken: token.refresh_token || identity.refreshToken,
        expiresAt: Date.now() + Number(token.expires_in) * 1000 };
}

module.exports = { identify, loadUser, renewGrant };
