'use strict';
// Projections shared by the installer and the deployment verifier.
function permissions(writable) {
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
    return scopes;
}
module.exports = permissions;
