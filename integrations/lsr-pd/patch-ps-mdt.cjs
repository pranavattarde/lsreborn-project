'use strict';

// Patch only a verified source checkout. Never install dependencies or run code from the archive.
const fs = require('node:fs');
const path = require('node:path');

function replaceOnce(text, needle, replacement) {
    if (text.split(needle).length !== 2) throw new Error('Different ps-mdt version or patch already applied. Stop and inspect the diff.');
    return text.replace(needle, () => replacement);
}

function guard(source, action) {
    const marker = ":server:" + action + "', function(source, payload)";
    return replaceOnce(source, marker, marker + [
        '',
        "    if GetConvarInt('lsr_pd_managed', 0) == 1 and GetMdtDomain(source) ~= 'ems' then",
        "        return {success = false, message = 'Use LSReborn PD Management for roster changes.'}",
        '    end'
    ].join('\n'));
}

function roster(text) {
    const marker = 'badgeNumber = callsign,';
    if (text.split(marker).length !== 3) throw new Error('Unexpected roster structure.');
    const columns = metadata => [
        "badgeNumber = showPd and tostring(" + metadata + ".lsrPdBadge or '') or '',",
        "                webRank = showPd and " + metadata + ".lsrPdRank or nil,",
        "                webDept = showPd and " + metadata + ".lsrPdDepartment or nil,",
        "                webStrikes = showStrikes and " + metadata + ".lsrPdStrikes or nil,"
    ].join('\n');
    text = text.replace(marker, columns('(data.metadata or {})')).replace(marker, columns('metadata'));
    text = replaceOnce(text, 'local function buildRosterFromQbx(jobList, matchFn, defaultDept)',
        'local function buildRosterFromQbx(jobList, matchFn, defaultDept, showPd, showStrikes)');
    text = replaceOnce(text, 'local domain = GetMdtDomain(source)', [
        "if not CheckAuth(source) then return {roster = {}, activeUnits = {}} end",
        '    local domain = GetMdtDomain(source)',
        "    local showPd = domain ~= 'ems' and GetConvarInt('lsr_pd_managed', 0) == 1",
        "    local showStrikes = showPd and CheckPermission(source, 'roster_manage_officers')"
    ].join('\n'));
    text = replaceOnce(text, 'return buildRosterFromQbx(jobList, matchFn, defaultDept)',
        'return buildRosterFromQbx(jobList, matchFn, defaultDept, showPd, showStrikes)');
    for (const action of ['promoteOfficer', 'fireOfficer', 'updateOfficerCallsign']) text = guard(text, action);
    return text;
}

function view(text) {
    text = replaceOnce(text, 'interface Officer {', 'interface Officer {\n\t\twebRank?: string;\n\t\twebDept?: string;\n\t\twebStrikes?: number;');
    text = replaceOnce(text, 'officers[idx].badgeNumber = editCallsign.trim();', '// A badge survives a callsign change.');
    text = replaceOnce(text, '<span class="cell-name">{officer.firstName} {officer.lastName}</span>', [
        '<span class="cell-name">{officer.firstName} {officer.lastName}',
        '  {#if officer.badgeNumber}<small> · #{officer.badgeNumber}</small>{/if}',
        '  {#if officer.webStrikes}<small> · Strikes {officer.webStrikes}/3</small>{/if}',
        '</span>'
    ].join('\n'));
    text = replaceOnce(text, 'class="cell-rank">{officer.rank}', 'class="cell-rank">{officer.webRank || officer.rank}');
    text = replaceOnce(text, 'class="cell-dept">{officer.department || "-"}',
        'class="cell-dept">{officer.webDept || officer.department || "-"}');
    return text;
}
const refresh = [
    '', '-- LSReborn PD. Push fresh data only to an open, authenticated MDT.',
    'local lsrRefreshQueued = false',
    "RegisterNetEvent('lsr-pd:refreshRoster', function()",
    '    if not MDTOpen or lsrRefreshQueued then return end',
    '    lsrRefreshQueued = true',
    '    SetTimeout(600, function()',
    '        lsrRefreshQueued = false',
    '        if not MDTOpen then return end',
    "        local data = ps.callback('ps-mdt:server:getRosterList')",
    '        if not data or not MDTOpen then return end',
    "        SendNUIMessage({action='getRoster', data=data.roster or {}})",
    "        SendNUIMessage({action='getActiveUnits', data=data.activeUnits or {}})",
    '    end)',
    'end)', ''
].join('\n');

const transforms = {
    'server/backend/roster.lua': roster,
    'server/backend/officers.lua': text => guard(text, 'setCallsign'),
    'client/backend/roster.lua': text => {
        if (!text.includes("ps.callback('ps-mdt:server:getRosterList')") || text.includes('lsr-pd:refreshRoster')) {
            throw new Error('Unexpected client version.');
        }
        return text + refresh;
    },
    'web/src/pages/Roster.svelte': view
};
function plan(root) {
    const dir = fs.realpathSync(root);
    if (!fs.readFileSync(path.join(dir,'fxmanifest.lua'), 'utf8').includes("version '3.1.3'")) throw new Error('Requires ps-mdt 3.1.3.');
    return Object.entries(transforms).map(([file, transform]) => {
        const dest = fs.realpathSync(path.join(dir, file));
        if (!dest.startsWith(dir + path.sep)) throw new Error('Unexpected source path.');
        const original = fs.readFileSync(dest, 'utf8');
        const output = transform(original.replaceAll('\r\n','\n'));
        return { dest, original, output: original.includes('\r\n') ? output.replaceAll('\n','\r\n') : output };
    });
}
if (require.main === module) {
    if (!process.argv[2]) throw new Error('Pass the path to a clean ps-mdt source checkout. Add --apply to write changes.');
    const changes = plan(process.argv[2]);
    for (const { dest } of changes) console.log('Validated', dest);
    if (process.argv[3] === '--apply') {
        for (const { dest, original } of changes) fs.writeFileSync(dest + '.pre-lsr-pd.bak', original, { flag: 'wx' });
        for (const { dest, output } of changes) fs.writeFileSync(dest, output);
        console.log('Patched. Rebuild web/dist from the trusted checkout before installation.');
    } else console.log('Dry run complete. No files changed.');
}
module.exports = { plan };
