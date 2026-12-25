'use strict';

// Only the LSReborn production deployment can opt in by its Render hostname.
// Staging and development default to a completely isolated sandbox.
function production(env){
    return env.RENDER==='true'&&env.RENDER_EXTERNAL_HOSTNAME==='lsreborn-backend.onrender.com';
}
function select(env){
    if (env.PD_WORKSPACE === 'live' || env.PD_WORKSPACE === 'department') return env.PD_WORKSPACE;
    if (!env.PD_WORKSPACE && production(env)) return 'live';
    return 'website';
}
const workspace=select(process.env);
const websiteOnly=workspace==='website';
const gameMode=workspace==='live';
const viaRelay=gameMode && (process.env.PD_MDT_TRANSPORT==='bridge'||(!process.env.PD_MDT_TRANSPORT&&production(process.env)));
const native=viaRelay && (process.env.PD_NATIVE_ROSTER==='true' ||
    (production(process.env) && process.env.PD_NATIVE_ROSTER!=='false'));
const table = name => (websiteOnly ? 'pd_web_' : 'pd_') + name;
module.exports = {websiteOnly, workspace, table, gameMode, viaRelay, native, select};
