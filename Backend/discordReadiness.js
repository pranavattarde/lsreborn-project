// Keep bot diagnostics separate from Discord OAuth. A bot outage must never
// prevent somebody signing in or stop the API from starting.
const originalGuild = '1322660458888695818';
const originalChannel = '1411033400541708339';
const guild = () => (process.env.ACTIVE_GUILD_ID || process.env.GUILD_ID || originalGuild).trim();
const botToken = () => (process.env.ACTIVE_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN || '').trim().replace(/^Bot\s+/i, '');
let verifiedDefault;
function decisionChannel() {
    return process.env.TARGET_CHANNEL_ID || process.env.LOG_CHANNEL_ID ||
        (guild() === originalGuild ? verifiedDefault : undefined);
}

async function checkBot() {
    verifiedDefault = undefined;
    if (!botToken()) return 'missing bot credential';
    const guildId = guild();
    if (!/^\d{1,20}$/.test(guildId)) return 'invalid guild configuration';
    async function read(path) {
        const response = await fetch('https://discord.com/api/v10' + path, {
            method: 'GET', headers: { Authorization: 'Bot ' + botToken() },
            redirect: 'error', signal: AbortSignal.timeout(6000)
        });
        if (!response.ok) {
            await response.body?.cancel();
            throw Object.assign(new Error('Discord unavailable'), { status: response.status });
        }
        return response.json();
    }
    let step = 'guild roles';
    try {
        const roles = await read('/guilds/' + guildId + '/roles');
        const whitelist = process.env.WHITELISTED_ROLE_ID || '1322674155107127458';
        if (!Array.isArray(roles) || !roles.some(r => r.id === whitelist)) return 'whitelist role missing';
        const channelId = decisionChannel() || (guildId === originalGuild && originalChannel);
        if (!channelId || !/^\d{1,20}$/.test(channelId)) return 'decision channel not configured';
        step = 'decision channel';
        const channel = await read('/channels/' + channelId);
        if (channel.guild_id !== guildId || channel.id !== channelId || ![0, 5].includes(channel.type)) {
            return 'decision channel mismatch';
        }
        // Only reuse the historic destination when it still belongs to LSR.
        if (guildId === originalGuild && channelId === originalChannel) verifiedDefault = channelId;
        return 'guild roles and decision channel readable';
    } catch (error) {
        return step + ' unavailable (' + (Number(error.status) || 'connection failed') + ')';
    }
}
module.exports = { checkBot, decisionChannel, guild, botToken };
