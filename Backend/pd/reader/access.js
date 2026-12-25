'use strict';

const store=require('../mdt/store');
const {charName}=require('../mdt/catalog');
const {grade,norm,rankName,signKey,numeric,clean}=require('./jobSync');
const {flags,requirePersonnel}=require('../access');
const denied=message=>new store.MdtError(403,'denied',message);
const unavailable=()=>new store.MdtError(403,'actor_unavailable','Your PD roster rank could not be verified. Ask Management to check your Discord username, roster entry and MDT.');
const rules={
    reports:[['reports_view','reports_create'],'reports_create','reports_create'],
    cases:[['cases_view','cases_create'],'cases_create','cases_edit'],
    bolos:[['bolos_view','bolos_create'],'bolos_create','bolos_create'],
    warrants:[['warrants_view','warrants_issue']],
    citizens:[['citizens_search']],
    vehicles:[['vehicles_search']],
    weapons:[['weapons_search','weapons_add']],
    evidence:[['evidence_view','evidence_create'],'evidence_create','evidence_create'],
    charges:[['charges_view','charges_edit']],
    bulletins:[[],'management_bulletins','management_bulletins'],
    sop:[['sop_view','sop_manage']]
};
function permitted(actor,key,action='read'){
    if(!Object.hasOwn(rules,key))return false;
    if(actor.full)return true;
    if(actor.grade===null || actor.permissions.has('tab_hidden_'+key))return false;
    const [read,create,edit]=rules[key];
    if(read.length && !read.some(k=>actor.permissions.has(k)))return false;
    if(action==='read')return true;
    const required=action==='create'?create:edit;
    return !!required&&actor.permissions.has(required);
}
function catalogFor(actor,modules){
    return modules.filter(m=>permitted(actor,m.key)).map(m=>({...m,
        createFields:permitted(actor,m.key,'create')?m.createFields:undefined,
        editFields:permitted(actor,m.key,'edit')?m.editFields:undefined}));
}
function parseKeys(value){
    try {
        const items=typeof value==='string'?JSON.parse(value):value;
        return new Set(Array.isArray(items)?items.filter(k=>typeof k==='string'):[]);
    } catch {return new Set();}
}
// Render supplies an authenticated roster row via the signed service channel.
// The browser never selects its own character, grade or permission keys.
async function resolve(conn,authority,mdt=false){
    const {id,tier,slot}=authority||{};
    if(!/^\d{17,20}$/.test(id||'')||!['management','hr','officer'].includes(tier))throw unavailable();
    const actor={job:'police',citizenId:null,discordId:id,grade:null,full:tier==='management',
        name:'PD Management (Web)',authorId:'WEB_PD',permissions:new Set(),tier};
    const level=grade(slot);
    if(level!==null && slot.icName){
        const name=charName('p');
        const sql='SELECT p.citizenid AS cid,'+name+' AS icName,JSON_UNQUOTE(JSON_EXTRACT(p.job,\'$.name\')) AS job,'+
            "JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.grade.level')) AS level,JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.grade.name')) AS rankName,"+
            "JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.isboss')) AS boss,m.department,m.`rank` AS profileRank,m.callsign,m.badge_number AS badge,"+
            'l.callsign AS linkedSign,l.badge AS linkedBadge FROM players p LEFT JOIN mdt_profiles m ON BINARY p.citizenid=BINARY m.citizenid '+
            'LEFT JOIN lsr_pd_job_links l ON BINARY l.citizenid=BINARY p.citizenid WHERE '+
            (slot.citizenId?'BINARY p.citizenid=BINARY ?':'LOWER('+name+')=LOWER(?)')+' LIMIT 2';
        const rows=await store.query(conn,sql,[slot.citizenId||slot.icName]);
        const r=rows[0];
        const rank=rankName(slot);
        const agrees=rows.length===1 && norm(r.icName)===norm(slot.icName) && r.job==='police' &&
            Number(r.level)===level && norm(r.rankName)===norm(rank) &&
            (!r.department||r.department==='police') && (!r.profileRank||norm(r.profileRank)===norm(rank)) &&
            (!slot.badge||!clean(r.badge)||numeric(r.badge)===slot.badge) &&
            (!r.linkedSign||r.linkedSign===slot.callsign) && (!slot.badge||!r.linkedBadge||Number(r.linkedBadge)===slot.badge) &&
            // Imported ranks can agree before a legacy callsign is reconciled.
            // Enforce the assignment itself for linked characters.
            (!(slot.citizenId||r.linkedSign) || !clean(r.callsign) || signKey(r.callsign)===slot.callsign);
        if(agrees || (!rows.length&&!slot.citizenId)){
            actor.grade=level;
            actor.name=slot.icName.slice(0,48);
            if(agrees){
                // Names support a rank check only. Private records require an
                // independently linked ID and matching permanent assignment.
                if(slot.citizenId && r.cid===slot.citizenId && r.linkedSign===slot.callsign && Number(r.linkedBadge)===slot.badge){
                    actor.citizenId=r.cid;
                    actor.authorId=r.cid;
                }
                actor.full=actor.full||r.boss==='true';
            }
        }
    }
    if(mdt&&!actor.full){
        if(actor.grade===null)throw unavailable();
        const rows=await store.query(conn,'SELECT permissions FROM mdt_permission_roles WHERE job=? AND grade=? LIMIT 2',['police',actor.grade]);
        if(rows.length===1)actor.permissions=parseKeys(rows[0].permissions);
    }
    return actor;
}
async function enforce(conn,authority,event){
    const actor=await resolve(conn,authority);
    if(actor.discordId!==event.actorId || actor.citizenId && actor.citizenId===event.citizenId ||
       norm(authority.slot?.icName) && norm(authority.slot.icName)===norm(event.icName))
        throw denied('Another authorized officer must handle this assignment.');
    try{requirePersonnel(flags(actor.tier,actor.grade),event);}
    catch(e){throw denied(e.publicMessage);}
}
module.exports={resolve,enforce,permitted,catalogFor,parseKeys,denied};
