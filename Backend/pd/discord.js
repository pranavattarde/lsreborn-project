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
        { name: 'Callsign', value: e.callsign, inline:true },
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
    await response.body?.cancel();
    if (!response.ok) throw Object.assign(new Error(), {code:'discord_' + response.status});
}
module.exports = { announcement, configured, notify };
