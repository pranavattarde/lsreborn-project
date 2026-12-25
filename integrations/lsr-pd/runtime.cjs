'use strict';
// Runs server-side inside the resource. Read native values only on the main thread.
const { startConnector }=require('./mdt-connector.cjs');

if(GetConvar('lsr_pd_api','')==='https://lsreborn-backend.onrender.com/api/pd/bridge' &&
    GetConvar('lsr_pd_managed','0')==='1'&&GetConvar('lsr_pd_mdt_enabled','0')==='1'){
    const name=GetCurrentResourceName();
    const custom=GetConvar('lsr_pd_mdt_connection','');
    const useExisting=GetConvar('lsr_pd_use_server_db','0')==='1';
    const running=startConnector({
        LSR_USE_SERVER_DB:'1',
        PD_BRIDGE_SECRET:GetConvar('lsr_pd_bridge_secret',''),
        PD_MDT_JOBS_JSON:GetConvar('lsr_pd_mdt_jobs','[]'),
        PD_MDT_ACTORS_JSON:GetConvar('lsr_pd_mdt_actors','{}'),
        PD_MDT_WRITES:GetConvar('lsr_pd_mdt_writes','false')
    },{connectionString:custom||(useExisting?GetConvar('mysql_connection_string',''):'')})
        .catch(()=>console.error('[lsr-pd] MDT disabled. Check local MySQL settings, manager mappings and police job names.'));
    on('onResourceStop',resource=>{
        if(resource===name)running.then(stop=>stop?.()).catch(()=>{});
    });
}
