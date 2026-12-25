'use strict';
// Projections shared by the installer and the deployment verifier.
function permissions(writable, jobs=false) {
    const scopes = {};
    for (const [table, select] of Object.entries(require('./columns.json'))) scopes[table] = { select };
    if (!writable) return scopes;
    for (const [table, fields] of Object.entries(require('./mdtWriter').permissions)) {
        scopes[table] = { ...scopes[table], ...fields };
    }
    scopes.lsr_pd_roster_officers.select += ' revision';
    scopes.lsr_pd_roster_officers.update = 'officer_name rank_name badge status divisions revision';
    scopes.lsr_pd_web_changes = {
        select: 'operation_id signature badge',
        insert: 'operation_id signature actor operation_kind position_id badge reason'
    };
    if (jobs) {
        scopes.mdt_permission_roles={select:'job grade permissions'};
        scopes.lsr_pd_job_source = {select:'cid player_sign player_badge saved_count saved_grade'};
        const fields='citizenid callsign badge grade previous_grade previous_callsign revision web_version applied_version updated_at';
        scopes.lsr_pd_job_links = {select:fields,insert:fields,update:fields.split(' ').filter(f=>!['citizenid','badge'].includes(f)).join(' ')};
        scopes.mdt_profiles.select += ' rank department';
        scopes.mdt_profiles.update += ' callsign badge_number rank department';
        scopes.mdt_profiles.insert += ' callsign badge_number rank department';
    }
    return scopes;
}
module.exports = permissions;
