const api = 'https://discord.com/api/v10';
const guildId = () => process.env.ACTIVE_GUILD_ID?.trim() || process.env.GUILD_ID?.trim() || '1322660458888695818';
const isId = value => typeof value === 'string' && /^\d{1,20}$/.test(value);

async function discord(path, options = {}) {
    const response = await fetch(api + path, {
        ...options, signal: AbortSignal.timeout(6000), redirect: 'error',
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw Object.assign(new Error('Discord request failed'), { status: response.status });
    }
    return response.json();
}

function permissions(profile, roles, member) {
    const master = profile.id === process.env.MASTER_ADMIN_ID?.trim();
    const has = (name, fallback) => master || roles.includes(process.env[name]?.trim() || fallback);
    // Only real memberships authorize the police portal, even for site administrators.
    const isPDManagement=member && roles.includes(process.env.PD_HIGH_COMMAND_ROLE_ID?.trim() || '1333342119569522729');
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
        throw new Error('Invalid Discord membership response');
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
    if (!token?.access_token || !(Number(token.expires_in) > 0)) throw new Error('Invalid Discord grant');
    const expiresAt = Date.now() + Number(token.expires_in) * 1000;
    const user = await discord('/users/@me', { headers: { Authorization: `Bearer ${token.access_token}` } });
    if (!isId(user?.id) || typeof user.username !== 'string') throw new Error('Invalid Discord profile');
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
        if (err.status === 400) throw Object.assign(new Error('Discord grant revoked'), { expired: true });
        throw err;
    }
    if (!token?.access_token || !(Number(token.expires_in) > 0)) throw new Error('Invalid Discord grant');
    return { ...identity, accessToken: token.access_token, refreshToken: token.refresh_token || identity.refreshToken,
        expiresAt: Date.now() + Number(token.expires_in) * 1000 };
}

module.exports = { identify, loadUser, renewGrant };
