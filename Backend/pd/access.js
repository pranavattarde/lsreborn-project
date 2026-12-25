'use strict';

const {grade}=require('./reader/jobSync');
const {requireThat,snowflake}=require('./personnel');
const normalize=value=>String(value||'').trim().replace(/^@/,'').toLowerCase();

function tier(user) {
    if(user?.inGuild!==true)return null;
    if(user.isPDManagement===true)return 'management';
    if(user.isPDHR===true)return 'hr';
    if(user.isSALE===true)return 'officer';
    return null;
}

function flags(level,gradeValue){
    const canManage=level==='management'||level==='hr';
    const ranked=Number.isSafeInteger(gradeValue)&&gradeValue>=0;
    return {tier:level,grade:ranked?gradeValue:null,canManage,canReviewApplications:canManage,
        canEditRoster:canManage && ranked,canHire:canManage && ranked,canFire:level==='management' && ranked};
}

function lower(access,position) {
    const target=grade(position);
    return access?.canHire===true && Number.isInteger(access.grade) && target!==null && access.grade>target;
}

// Legacy sheet rows use Discord usernames. Never match a nickname, IC display
// name, partial string or a value supplied in the request body.
function rosterActor(user,{rows,officers,pending}){
    const level=tier(user);
    const empty={id:user.id,tier:level,slot:null};
    if(!level)return empty;
    const username=normalize(user.discordUsername);
    const matches=rows.filter(r=>r.discordId===user.id || (username && !snowflake(r.discordId) &&
        normalize(r.legacyHandle)===username));
    const linked=officers.find(o=>o.discordId===user.id);
    if(matches.length!==1)return empty;
    const row=matches[0];
    if(!row.icName || grade(row)===null || (linked && linked.callsign!==row.callsign) ||
        officers.some(o=>o.callsign===row.callsign&&o.discordId!==user.id) ||
        pending.some(e=>[e.callsign,e.previous?.callsign].includes(row.callsign)) ||
        /^(suspended|terminated|fired|resigned|inactive)$/i.test(row.status||''))return empty;
    const {icName,department,rank,callsign,badge}=row;
    return {...empty,slot:{icName,department,rank,callsign,badge,citizenId:linked?.citizenId||null}};
}

function requirePersonnel(access,event){
    if(!['assign','appoint','link','transfer','correct','fire'].includes(event.action))return;
    requireThat(event.action!=='fire'||access?.canFire,'Only SALE Management can dismiss an officer.',403);
    requireThat(lower(access,event) && (!event.previous || lower(access,event.previous)),
        'You can only change assignments strictly below your verified PD rank.',403);
}

module.exports={tier,flags,lower,rosterActor,requirePersonnel};
