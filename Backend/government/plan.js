'use strict';

// Only these fields are eligible to leave the web portal. Do not copy the
// whole application, a manager's reasoning, an appeal or a character ID.
const fields = ['id','action','actorId','applicationId','interviewAt','discordId','icName',
    'department','rank','callsign','badge','strikes','amount','status','createdAt','minutes','days','destination'];
function snapshot(event) {
    return Object.fromEntries(fields.filter(key => ['string','number'].includes(typeof event[key]))
        .map(key => [key, event[key]]));
}

const clean = (value, max = 90) => String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/[\\*_|~<>@#\x60\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0,max);

function nickname(event) {
    const name = clean(event.icName);
    const prefix = '[' + clean(event.callsign, 6) + '] ';
    return (prefix + name).slice(0,32).replace(/[\uD800-\uDBFF]$/, '').trim();
}
const targets = {
    member: 'Government roles and nickname',
    onboarding: 'PD onboarding',
    management: 'PD command · private',
    audit: 'PD audit · private',
    direct: 'Officer DM · private'
};
const requestTypes = {
    leave:'Leave', transfer_request:'Transfer', promotion_request:'Promotion', appeal:'Strike appeal'
};
function preview(input) {
    const e = snapshot(input);
    const person = clean(e.icName) || 'Officer';
    const unit = [clean(e.department),clean(e.rank),e.callsign && 'Unit ' + clean(e.callsign),
        e.badge && 'Badge #' + clean(e.badge)].filter(Boolean).join(' · ');
    const state = clean(String(e.status ?? '').replaceAll('_',' '), 50);
    const jobs = [];
    const add = (type, title, body) => jobs.push({type,title,body,target:targets[type]});
    const officer = (label, detail) => add('management',label,person + ' · ' + detail);
    const actor = /^\d{17,20}$/.test(e.actorId) ? ' · Manager ' + e.actorId : '';
    const link = 'https://lsreborn.in/pd#management';
    if (['appoint','link','transfer'].includes(e.action)) {
        add('member', 'Update PD roles', unit + ' · Nickname ' + nickname(e));
        if (e.action === 'appoint') {
            add('onboarding','Welcome to PD, ' + person,unit + '. Report to M.R.P.D. Headquarters for your badge and induction. To Protect & Serve.');
        }
        officer(({link:'Officer linked',appoint:'Officer appointed',transfer:'Assignment changed'})[e.action],unit);
    } else if (e.action === 'fire') {
        add('member','Remove PD access',person + ' · Revoke managed police roles and restore the previous nickname.');
        officer('Officer dismissed',unit);
    } else if (['strike','overturn'].includes(e.action)) {
        const title = e.action === 'strike' ? 'Strike issued' : 'Strike record adjusted';
        const detail = Number.isInteger(e.strikes) ? e.strikes + ' of 3 active strikes.' : 'Your strike record has changed.';
        officer(title, detail + ' Review the record in Management.');
        add('direct',title,detail + ' Contact PD command privately for the decision and appeal process.');
    } else if (Object.hasOwn(requestTypes,e.action)) {
        const title = requestTypes[e.action] + ' request';
        const detail = state || 'Pending review';
        officer(title,detail + ' · ' + link);
        if (['approved','rejected','declined','denied','accepted','overturned'].includes(state.toLowerCase())) {
            add('direct',title,detail + '. Contact PD command if you need further information.');
        }
    } else if (e.action === 'interview_reminder') {
        const date = clean(e.interviewAt).replace('T',' ');
        officer('PD interview reminder',date + ' IST · M.R.P.D. Headquarters · ' + link);
    } else if (e.action === 'inactivity') {
        officer('Duty inactivity', (Number.isInteger(e.days) ? e.days + ' days without a recorded shift. ' : '') + 'Check leave and attendance in Management.');
    } else if (e.action === 'shift') {
        add('audit','Duty update',[person,state,Number.isFinite(e.minutes) && e.minutes + ' min'].filter(Boolean).join(' · ') + actor);
        return jobs;
    } else if (e.action === 'decline') {
        officer('Interview unsuccessful','Result recorded.');
    } else if (e.action === 'onboarding') {
        officer('Onboarding update',state || 'Review the onboarding checklist.');
    } else if (e.action === 'sync_error') {
        add('management','Delivery needs attention', [clean(e.destination),state,clean(e.id),link].filter(Boolean).join(' · '));
        return jobs;
    } else return [];
    add('audit',jobs[0].title, [person,unit,state,clean(e.id,64)].filter(Boolean).join(' · ') + actor);
    return jobs;
}
module.exports = {preview,snapshot,nickname,clean};
