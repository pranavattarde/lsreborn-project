'use strict';

const { randomBytes } = require('node:crypto');
const structure = require('./structure.json');
const departments = {
    SASP: 'San Andreas State Trooper Department',
    LSPD: 'Los Santos Police Department',
    BCSO: "Blaine County Sheriff's Office",
};
const snowflake = id => typeof id === 'string' && /^\d{17,20}$/.test(id);
const citizen = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,50}$/.test(id);
const positive = n => Number.isSafeInteger(n) && n > 0;
const text = value => typeof value === 'string' ? value.trim() : '';
function requireThat(condition, publicMessage, status = 409) {
    if (!condition) throw Object.assign(new Error(publicMessage), { publicMessage, status });
}
function checkedCitizenId(value, discordId, officers, websiteOnly) {
    const id = text(value);
    requireThat(citizen(id) && (websiteOnly || !/^WEB_\d{17,20}$/i.test(id)), 'Enter the correct FiveM citizen ID.', 400);
    requireThat(!officers.some(o => o.discordId !== discordId && o.citizenId?.toUpperCase() === id.toUpperCase()),
        'This character belongs to another officer.');
    return id;
}

// Only rank/slot metadata ships with the application. An unavailable feed never
// turns the absence of a person in that metadata into a vacancy.
function roster(rows, officers, pending) {
    const slots = rows ?? structure;
    const callsigns = new Set(), positions = new Set(), badges = new Set(), members = new Set();
    for (const slot of slots) {
        const key = slot.department + ':' + slot.row;
        requireThat(Object.hasOwn(departments, slot.department) && text(slot.rank) && positive(slot.row)
            && !positions.has(key), 'Roster layout is ambiguous. Check the department rows.');
        positions.add(key);
        if (slot.callsign) {
            requireThat(/^\d{3}$/.test(slot.callsign) && !callsigns.has(slot.callsign),
                'Duplicate or invalid callsign on the sheet. Fix the roster before making changes.');
            callsigns.add(slot.callsign);
        }
        if (positive(slot.badge)) {
            requireThat(!badges.has(slot.badge), 'Multiple rows have the same badge. Check the roster.');
            badges.add(slot.badge);
        }
        if (snowflake(slot.discordId)) {
            requireThat(!members.has(slot.discordId), 'A Discord account appears on multiple rows. Check the roster.');
            members.add(slot.discordId);
        }
    }
    const held = new Set(pending.flatMap(e => [e.callsign, e.previous?.callsign]).filter(Boolean));
    return slots.map(slot => {
        const { department, rank, row, callsign } = slot;
        const known = officers.find(o => o.callsign && o.callsign === callsign);
        const exists = Boolean(slot.icName || slot.discordId || slot.badge || slot.rawBadge);
        const stored = known && known.department === department && known.rank === rank
            && known.badge === slot.badge && known.discordId === slot.discordId && known.icName === slot.icName
            && known.strikes === (slot.strikes || 0);
        const imported = exists ? {
            icName: slot.icName, badge: slot.badge || null, sex: slot.sex || '',
            discordId: snowflake(slot.discordId) ? slot.discordId : null,
            citizenId: null, strikes: slot.strikes || 0,
        } : null;
        const syncing = held.has(callsign);
        const officer = stored || syncing || !rows ? known || imported : imported;
        let state = 'available';
        if (syncing) state = 'pending';
        else if (!rows || !callsign || slot.reserved || (known && !stored) || (exists && !stored)) state = 'reserved';
        else if (stored) state = 'occupied';
        const linkable = Boolean(rows && exists && !known && !slot.reserved && !syncing && callsign
            && slot.icName && positive(slot.badge) && (!/^\d+$/.test(slot.discordId) || snowflake(slot.discordId))
            && !officers.some(o => o.badge === slot.badge || o.discordId === slot.discordId));
        return { department, rank, row, callsign, officer, state, linkable,
            status:slot.status || '', units:slot.units || [], legacyHandle:slot.legacyHandle || '' };
    });
}

function nextBadge(rows, officers, cursor) {
    const used = new Set([...rows.map(r => r.badge), ...(rows.historyBadges || []), ...officers.map(o => o.badge)]);
    let badge = Math.max(1015, cursor);
    while (used.has(badge)) badge++;
    return badge;
}

function decision({ action, body, actorId, subject, application, rows, officers, pending, cursor,
    gameEnabled = true, websiteOnly = false }) {
    requireThat(['appoint', 'decline', 'strike', 'transfer', 'fire', 'link', 'overturn', 'assign', 'correct', 'sync'].includes(action), 'Invalid decision.', 400);
    if (!websiteOnly && !gameEnabled) {
        requireThat(body.citizenId == null || (typeof body.citizenId === 'string' && !body.citizenId.trim()),
            'FiveM sync is off. Leave the citizen ID blank.', 400);
    }
    const interview = action === 'appoint' || action === 'decline';
    if (interview) requireThat(application?.status === 'approved', 'Only approved PD applications can receive an interview result.');
    const discordId = interview ? application.discord_id : ['link','assign'].includes(action) ? body.discordId : subject;
    requireThat(snowflake(discordId), 'A valid Discord ID is required.', 400);
    requireThat(actorId !== discordId, 'Another PD manager must handle your own record.', 403);
    const reason = text(body.reason);
    requireThat(reason.length <= 500 && (['appoint','link'].includes(action) || reason.length >= 3),
        'Provide a reason between 3 and 500 characters.', 400);
    const event = {
        id: randomBytes(12).toString('hex'), createdAt: new Date().toISOString(),
        action, actorId, discordId, reason, applicationId: application?.id ?? null, previous: null,
    };
    if (interview || action === 'assign') {
        event.icName = text(application?.character_name ?? body.icName);
        requireThat(event.icName && event.icName.length <= 100 && !/^\d+$/.test(event.icName), 'The approved application must have a valid character name.');
        if (action === 'decline') return event;
    }

    requireThat(rows?.length, 'The roster is unavailable. Check the website records before changing personnel.', 503);
    const current = officers.find(o => o.discordId === discordId);
    requireThat(!pending.some(e => e.discordId === discordId), 'A previous change is still syncing for this officer.');
    const slots = roster(rows, officers, pending);
    const matches = s => s.callsign === body.callsign && s.rank === body.rank && s.department === body.department;
    const target = slots.find(matches);
    const source = rows.find(matches);
    if (action === 'sync') {
        requireThat(!websiteOnly && gameEnabled, 'FiveM sync is not configured.', 503);
        const slot = slots.find(s => s.state === 'occupied' && s.callsign === body.source && s.officer?.discordId === discordId);
        requireThat(slot && current.citizenId === null, 'Choose a current officer without a FiveM link. Refresh the roster.');
        // Link only the latest assignment. Never replay the original interview or subsequent changes.
        return { ...event, ...current, row:slot.row, action:'link', syncExisting:true,
            citizenId:checkedCitizenId(body.citizenId, discordId, officers, false) };
    }
    if (['appoint','transfer','link','assign'].includes(action)) {
        requireThat(target?.callsign && (action === 'link' ? target.state === 'reserved' : target.state === 'available'),
            'This rank or callsign is unavailable. Refresh the roster and choose an open slot.');
    }
    if (['appoint','link','assign'].includes(action)) {
        const citizenId = websiteOnly || gameEnabled
            ? checkedCitizenId(body.citizenId, discordId, officers, websiteOnly)
            : current?.citizenId ?? null;
        requireThat(!current?.callsign && (!current?.citizenId || current.citizenId === citizenId),
            'This Discord account is already appointed or is linked to another character.');
        requireThat(!rows.some(r => r.discordId === discordId && (action !== 'link' || r !== source)),
            'This Discord account already appears on the roster.');
        event.citizenId = citizenId;
        if (action === 'link') {
            requireThat(!source.reserved && source.icName && positive(source.badge) && !current
                && !officers.some(o => o.badge === source.badge || o.callsign === source.callsign)
                && (!/^\d+$/.test(source.discordId) || source.discordId === discordId), 'This officer cannot be linked automatically.');
            event.previous = { ...source };
            Object.assign(event, { badge: source.badge, icName: source.icName, sex: source.sex, strikes: source.strikes || 0 });
        } else {
            requireThat(body.sex === 'M' || body.sex === 'F', 'Choose a roster sex value.', 400);
            requireThat(!rows.some(r => r.icName && text(r.icName).toLowerCase() === event.icName.toLowerCase()),
                'A character with this name is already on the roster. Check the existing record.');
            requireThat(!current || !rows.some(r => r.badge === current.badge), 'The permanent badge is assigned on another row.');
            event.sex = body.sex;
            event.badge = current?.badge ?? nextBadge(rows, officers, cursor);
            event.strikes = current?.strikes ?? 0;
        }
    } else {
        const previous = slots.find(s => s.state === 'occupied' && s.officer?.discordId === discordId);
        requireThat(current?.callsign && previous && body.expectedCallsign === current.callsign
            && body.expectedStrikes === current.strikes, 'The officer record changed. Refresh and review it before proceeding.');
        requireThat(websiteOnly || !gameEnabled || current.citizenId, 'Link this officer to FiveM before changing the assignment.');
        Object.assign(event, current, { row: previous.row, previous: { ...current, row: previous.row } });
        if (action === 'transfer') requireThat(['M','F'].includes(event.sex), 'Complete the officer sex field before transferring.');
        if (['correct','transfer'].includes(action) && body.icName !== undefined) {
            const name=text(body.icName);
            requireThat(name && name.length<=100 && !/^\d+$/.test(name) && ['M','F'].includes(body.sex),
                'Enter a valid name and sex.',400);
            requireThat(!rows.some(r=>r.callsign!==event.callsign && text(r.icName).toLowerCase()===name.toLowerCase()),
                'Another officer already has this character name.');
            event.icName=name;
            event.sex=body.sex;
        }
        if (action === 'overturn') {
            requireThat(current.strikes > 0, 'There are no active strikes to remove.');
            event.strikes -= 1;
            event.amount = -1;
        }
        if (action === 'strike') {
            requireThat(Number.isInteger(body.amount) && body.amount >= 1 && body.amount <= 3,
                'Choose one, two or three strikes.', 400);
            requireThat(current.strikes + body.amount <= 3, 'No more than three strikes can be recorded.');
            event.strikes += body.amount;
            event.amount = body.amount;
        }
    }
    if (['appoint','link','assign','transfer'].includes(action)) {
        const { department, rank, callsign, row } = target;
        Object.assign(event, { department, rank, callsign, row });
    }
    return event;
}

module.exports = { departments, snowflake, requireThat, roster, nextBadge, decision };
