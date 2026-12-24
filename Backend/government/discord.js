'use strict';

const { nickname } = require('./plan');
const slots = require('../pd/structure.json');
const snowflake = value => typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value);
const validChannel = c => c && c.type === 0 && snowflake(c.id);
const permit = (bits, flag) => (BigInt(bits || 0) & flag) === flag;
const VIEW = 1n << 10n;
const ADMIN = 1n << 3n;
const MANAGE_ROLES = 1n << 28n;
const MANAGE_NICKS = 1n << 27n;
const sensitive = ADMIN | MANAGE_ROLES | MANAGE_NICKS | 2n | 4n | 16n | 32n | (1n << 29n);
const problem = (code, extra = {}) => Object.assign(new Error(code), {code, ...extra});
function check(ok,code) { if (!ok) throw problem(code); }

function configuration(env) {
    if (env.PD_WORKSPACE !== 'live' || env.LSR_GOV_ENABLED !== 'true') return {enabled:false, issue:'disabled'};
    const {LSR_GOV_GUILD_ID:guild, LSR_GOV_BOT_ID:bot} = env;
    const token = env.LSR_GOV_BOT_TOKEN?.trim().replace(/^Bot\s+/i, '');
    try {
        check(token && !/\s/.test(token) && snowflake(guild) && snowflake(bot), 'missing_credentials');
        check(![env.GUILD_ID,env.ACTIVE_GUILD_ID,'1322660458888695818'].includes(guild) &&
            ![env.ACTIVE_BOT_TOKEN,env.DISCORD_BOT_TOKEN].some(t => t?.trim().replace(/^Bot\s+/i,'') === token),
        'dedicated_bot_and_guild_required');
        const channels = JSON.parse(env.LSR_GOV_CHANNELS_JSON);
        const roles = JSON.parse(env.LSR_GOV_ROLES_JSON);
        const reminder = Number(env.LSR_GOV_REMINDER_MINUTES || 15);
        check(Number.isInteger(reminder) && reminder >= 1 && reminder <= 1440, 'invalid_reminder');
        check([channels.onboarding,channels.management,channels.audit].every(snowflake) &&
            ![channels.management,channels.audit].includes(channels.onboarding), 'invalid_channels');
        check(Array.isArray(roles.management) && roles.management.length && roles.management.every(snowflake),
            'invalid_management_roles');
        const managed = [roles.officer];
        for (const department of Object.keys(roles.departments)) {
            const ranks = roles.ranks[department];
            check(ranks && Object.keys(ranks).length, 'missing_rank_mapping');
            managed.push(roles.departments[department]);
            for (const [rank, id] of Object.entries(ranks)) {
                check(slots.some(s => s.department === department && s.rank === rank), 'unknown_rank_mapping');
                managed.push(id);
            }
        }
        check(managed.length >= 3 && managed.every(snowflake) && !roles.management.includes(guild) &&
            !managed.some(id => roles.management.includes(id) || id === guild) &&
            new Set(managed).size === managed.length, 'invalid_police_roles');
        return {enabled:true, guild,bot,token,channels,roles,managed,reminder};
    } catch (error) { return {enabled:false,issue:error.code || 'invalid_configuration'}; }
}

// A management or audit notice is refused unless the configured channel
// explicitly hides it from @everyone and only allowlists command and this bot.
function validateChannel(channel, config, kind, selfRoles) {
    const {guild,channels,bot,roles} = config;
    check(validChannel(channel) && channel.id === channels[kind] && channel.guild_id === guild, 'wrong_channel');
    const overwrites = channel.permission_overwrites || [];
    check(overwrites.some(o => o.type === 0 && o.id === guild && permit(o.deny, VIEW)), 'channel_not_private');
    const allowed = new Set([...roles.management,...selfRoles]);
    if (kind === 'onboarding') allowed.add(roles.officer);
    const readers = overwrites.filter(o => permit(o.allow,VIEW));
    check(readers.every(o => o.type === 0 ? allowed.has(o.id) : o.type === 1 && o.id === bot), 'unexpected_channel_reader');
    check(readers.some(o => o.type === 0 && (kind === 'onboarding' ? o.id === roles.officer :
        roles.management.includes(o.id))), 'missing_channel_reader');
}
function memberChanges(e, config, roles, botMember, member) {
    check(member?.user?.id === e.discordId && !member.user.bot && Array.isArray(member.roles), 'invalid_officer');
    const all = new Map(roles.map(role=>[role.id,role]));
    const botRoles = [config.guild,...botMember.roles].map(id => all.get(id)).filter(Boolean);
    const permissions = botRoles.reduce((bits,r)=>bits | BigInt(r.permissions),0n);
    check(!permit(permissions, ADMIN) && permit(permissions, MANAGE_ROLES | MANAGE_NICKS), 'bot_permissions');
    const top = Math.max(...botRoles.map(r=>r.position));
    const desired = e.action === 'fire' ? [] :
        [config.roles.officer, config.roles.departments[e.department], config.roles.ranks[e.department]?.[e.rank]];
    check(desired.every(id => config.managed.includes(id)), 'mapping_missing');
    const add = desired.filter(id => !member.roles.includes(id));
    const remove = member.roles.filter(id => config.managed.includes(id) && !desired.includes(id));
    for (const id of new Set([...desired,...remove])) {
        const role = all.get(id);
        check(role && !role.managed && role.position < top && !botMember.roles.includes(id), 'invalid_role_hierarchy');
        if (desired.includes(id)) check(!(BigInt(role.permissions) & sensitive),'unsafe_role');
    }
    const canRename = member.roles.every(id => all.get(id)?.position < top);
    return {add,remove,canRename};
}
function createClient(config, transport = global.fetch) {
    const {guild,bot,token} = config;
    const base='/guilds/'+guild;
    async function call(path, method='GET', body) {
        let res;
        const posting = method === 'POST' && path.endsWith('/messages');
        try {
            res=await transport('https://discord.com/api/v10'+path,{
                method,signal:AbortSignal.timeout(6500),redirect:'error',
                headers:{Authorization:'Bot '+token,'Content-Type':'application/json'},
                body:body && JSON.stringify(body)
            });
        } catch {
            throw problem('discord_unreachable', {uncertain:posting, retry:true});
        }
        if (!res.ok) {
            const retry = res.status === 429 || res.status === 408 || res.status >= 500;
            const json = await res.json().catch(()=>({}));
            const seconds = Number(res.headers.get('retry-after') || json.retry_after);
            throw problem('discord_' + res.status, { retry, status:res.status,
                uncertain:posting && retry && res.status !== 429,
                delay:Number.isFinite(seconds) && seconds>0 ? Math.ceil(1000*seconds) : 0 });
        }
        if (res.status===204) return;
        try { return await res.json(); } catch {throw problem('invalid_discord_receipt',{uncertain:posting,retry:true});}
    }
    let identity;
    async function verify() {
        if (!identity) {
            const user=await call('/users/@me');
            check(user.bot && user.id===bot,'wrong_bot');
            const self=await call(base+'/members/'+bot);
            const roles=await call(base+'/roles');
            check(self?.user?.id===bot && Array.isArray(self.roles) && Array.isArray(roles),'invalid_bot_member');
            const own=roles.filter(r=>self.roles.includes(r.id)||r.id===guild);
            check(!own.some(r=>permit(r.permissions,ADMIN)), 'administrator_not_allowed');
            // Only Discord-managed integration roles are safe to use as
            // bot exemptions when checking command channel permissions.
            identity={self,roles,botRoles:own.filter(r=>r.tags?.bot_id===bot).map(r=>r.id)};
        }
        return identity;
    }
    async function syncMember(e, names, active) {
        check(snowflake(e.discordId) && e.discordId!==bot,'invalid_officer');
        const {self,roles}=await verify();
        const user=base+'/members/'+e.discordId;
        const member=await call(user).catch(error=>{
            if(error.status!==404)throw error;
            if(e.action==='fire') return null;
            throw problem('awaiting_guild_join',{retry:true,delay:300000});
        });
        if (!member) return names.clear();
        const {add,remove,canRename}=memberChanges(e,config,roles,self,member);
        // Never PATCH a full roles array. A staff edit to an unrelated role
        // must survive even if it occurs concurrently.
        for(const [ids,method] of [[remove,'DELETE'],[add,'PUT']]) {
            for(const id of ids) {
                await active();
                await call(user+'/roles/'+id,method);
            }
        }
        const saved = await names.get();
        const fired = e.action === 'fire';
        if (fired && (!saved || member.nick !== saved.assigned_name)) return names.clear();
        const nick = fired ? saved.original_name : nickname(e);
        if (nick !== (member.nick ?? null)) {
            check(canRename, 'nickname_hierarchy');
            await active();
            if (!fired) await names.save(member.nick ?? null,nick);
            await call(user,'PATCH',{nick});
        }
        if (fired) await names.clear();
    }
    async function message(job,e,beforePost) {
        const {botRoles}=await verify();
        const dm=job.type==='direct';
        let channel;
        if (dm) {
            check(snowflake(e.discordId) && e.discordId!==bot, 'invalid_recipient');
            const member=await call(base+'/members/'+e.discordId);
            check(member.user.id===e.discordId && !member.user.bot,'invalid_recipient');
            channel=await call('/users/@me/channels','POST',{recipient_id:e.discordId});
            check(channel.type===1 && snowflake(channel.id) && channel.recipients?.length===1 &&
                channel.recipients[0].id===e.discordId,'wrong_recipient');
        } else {
            channel=await call('/channels/'+config.channels[job.type]);
            validateChannel(channel,config,job.type,botRoles);
        }
        await beforePost();
        const result=await call('/channels/'+channel.id+'/messages','POST',{
            embeds:[{title:job.title,description:job.body,color:job.type==='audit'?0x68bcde:0x36e3ff,
                footer:{text:'LSReborn Government • PD'}}],
            allowed_mentions:{parse:[],users:[],roles:[],replied_user:false},
            nonce:job.id,enforce_nonce:true
        });
        check(snowflake(result?.id) && result.channel_id===channel.id,'unverified_message');
        return result.id;
    }
    return {syncMember,message};
}
module.exports={configuration,createClient,memberChanges,validateChannel,problem};
