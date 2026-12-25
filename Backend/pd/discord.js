'use strict';

const { botToken, guild } = require('../discordReadiness');
const { departments, snowflake } = require('./personnel');
const channel = '1519956243144511558';
const configured = () => guild() === '1322660458888695818' && Boolean(botToken());
function clean(value) {
    // IC names come from application text. Never interpret them as Discord markup.
    return value.replace(/[\\*_`|~<>@#\[\]()\r\n\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
}
function announcement(e) {
    if (!snowflake(e.discordId) || !['appoint','fire','decline'].includes(e.action)) throw new Error('Invalid announcement');
    const appointed = e.action === 'appoint', fired = e.action === 'fire';
    const name = clean(e.icName) || 'Officer';
    const unit = departments[e.department];
    const title = appointed ? 'Appointment confirmed' : fired ? 'Notice of dismissal' : 'Interview result';
    const description = appointed
        ? 'Your interview was successful. You have been appointed as **' + clean(e.rank) + '** in the **' + unit +
          '**.\n\nWelcome to the department. Please report to **M.R.P.D. Headquarters** to collect your badge.'
        : fired ? 'Your service as **' + clean(e.rank) + '** with the **' + unit +
          '** has ended. Please return your department equipment and badge to command.'
        : 'Thank you for attending the police interview. Your application was unsuccessful this time. Please contact PD management for feedback.';
    const fields = e.badge ? [
        { name: 'Department', value: e.department, inline:true },
        { name: 'Badge', value:'#' + e.badge, inline:true },
    ] : [];
    return {
        content:(appointed ? 'Congratulations, ' : '') + name + ' **<@' + e.discordId + '>**',
        embeds:[{ title, description, color:appointed ? 0x36e3ff : fired ? 0xeb6268 : 0xffba60,
            fields, footer:{text:'To Protect & Serve'}, timestamp:e.createdAt }],
        allowed_mentions:{parse:[],users:[e.discordId]}, nonce:e.id, enforce_nonce:true,
    };
}
async function notify(event) {
    if (!configured()) throw Object.assign(new Error(), { code:'discord_unconfigured' });
    const response = await fetch('https://discord.com/api/v10/channels/' + channel + '/messages', {
        method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
        headers:{Authorization:'Bot ' + botToken(), 'Content-Type':'application/json'},
        body:JSON.stringify(announcement(event)),
    });
    if (!response.ok) {
        const delay = Math.ceil(Number(response.headers.get('retry-after')) * 1000);
        await response.body?.cancel();
        throw Object.assign(new Error(), {
            code:'discord_' + response.status,
            retryAfterMs:Number.isSafeInteger(delay) && delay>0 ? delay : 15000
        });
    }
    const receipt=await response.json();
    if (!snowflake(receipt.id) || receipt.channel_id!==channel) throw new Error('Missing Discord receipt.');
}
// Read the effective permissions without sending a test message.
async function channelReady(id = channel) {
    if (!configured() || !snowflake(id)) return 'unconfigured';
    async function read(path) {
        const response = await fetch('https://discord.com/api/v10' + path, {
            redirect:'error', signal:AbortSignal.timeout(6000), headers:{Authorization:'Bot ' + botToken()}
        });
        if (!response.ok) throw new Error('Discord unavailable');
        return response.json();
    }
    try {
        const bot = await read('/users/@me');
        const [member,roles,target] = await Promise.all([
            read('/guilds/'+guild()+'/members/'+bot.id), read('/guilds/'+guild()+'/roles'), read('/channels/'+id)
        ]);
        if (target.id!==id || target.guild_id!==guild() || ![0,5].includes(target.type)) return 'channel mismatch';
        const active = id => member.roles.includes(id);
        let permissions=roles.filter(r=>r.id===guild() || active(r.id))
            .reduce((v,r)=>v | BigInt(r.permissions),0n);
        if (permissions & 8n) return 'ready';
        for(const applies of [o=>o.id===guild(),o=>o.type===0 && active(o.id),o=>o.type===1 && o.id===bot.id]) {
            const matches=target.permission_overwrites.filter(applies);
            permissions &= ~matches.reduce((v,o)=>v | BigInt(o.deny),0n);
            permissions |= matches.reduce((v,o)=>v | BigInt(o.allow),0n);
        }
        const required=1024n | 2048n | (id===channel ? 16384n : 0n);
        return (permissions & required)===required ? 'ready' : 'missing channel permissions';
    } catch { return 'unverified'; }
}
async function roleReadiness(){
    if(!configured())return null;
    try{
        const result=await fetch('https://discord.com/api/v10/guilds/'+guild()+'/roles',{
            headers:{Authorization:'Bot '+botToken()},signal:AbortSignal.timeout(6000),redirect:'error'
        });
        if(!result.ok){await result.body?.cancel();return null;}
        const roles=await result.json();
        const has=id=>roles.some(r=>r.id===id);
        return {management:has(process.env.PD_HIGH_COMMAND_ROLE_ID?.trim()||'1333342119569522729'),
            hr:has('1585910327227318292'),officer:has('1409962915091578920')};
    }catch{return null;}
}
module.exports = { announcement, configured, notify, channelReady,roleReadiness };
