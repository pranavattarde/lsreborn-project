'use strict';
const {query, MdtError, conflict} = require('../mdt/store');
const {charName}=require('../mdt/catalog');
const structure=require('../structure.json');
const enabled=()=>process.env.PD_JOB_SYNC==='true';
const grades=new Map([
    ['Officer',2],['Senior Officer',4],['Corporal',6],['Sergeant',7],['Head Sergeant',8],
    ['Lieutenant',12],['Captain',13],['Assistant Chief of LSPD',18],['Chief of LSPD',20]
]);
function grade(slot) {
    if (!slot || slot.department!=='LSPD') return null;
    const def=structure.find(s=>s.callsign===slot.callsign && s.department===slot.department);
    return def && def.rank===slot.rank ? grades.get(def.rank) ?? null : null;
}
const rankName=slot=>slot.rank.replace(/ of LSPD$/,'');
const clean=x=>/^(?:NO CALLSIGN|N\/A|null|undefined|0)?$/i.test(String(x??'').trim())?'':String(x).trim();
const norm=s=>clean(s).normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
const numeric=x=>/^[1-9]\d{0,7}$/.test(clean(x))?Number(x):null;
const signKey=s=>/^(?:PD-?|X-)?(\d{3})$/i.exec(clean(s))?.[1];
const check=(condition,message)=>{if(!condition)throw new MdtError(409,'job_conflict',message);};
const roleId=x=>typeof x==='string' && /^[a-zA-Z0-9_-]{1,50}$/.test(x);
const validName=s=>s && s.length<=72 && /\p{L}/u.test(s) && !/[^\p{L}\p{M}\p{N} .’'-]/u.test(s);
const matches=(pos,link,person)=>pos && link && pos.callsign===link.callsign &&
    Number(pos.badge)===link.badge && norm(pos.icName)===norm(person.icName) && grade(pos)===link.grade;
async function readGraph(conn, extra='') {
    const links=await query(conn,'SELECT citizenid AS citizenId,callsign,badge,grade,previous_callsign AS previousCallsign,'+
        'web_version,applied_version, TIMESTAMPDIFF(SECOND,updated_at,CURRENT_TIMESTAMP) AS age FROM lsr_pd_job_links');
    const rows=await query(conn,'SELECT p.citizenid AS citizenId,'+charName('p')+' AS icName,'+
        "JSON_UNQUOTE(JSON_EXTRACT(p.charinfo,'$.gender')) AS gender, JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name')) AS job,"+
        "JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.grade.name')) AS rankName, JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.grade.level')) AS level,"+
        's.player_sign AS rawSign,s.player_badge AS rawBadge,s.saved_count AS savedCount,s.saved_grade AS savedGrade '+
        'FROM players p JOIN lsr_pd_job_source s ON BINARY s.cid=BINARY p.citizenid '+
        "WHERE JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name'))='police' OR BINARY p.citizenid=BINARY ? OR EXISTS "+
        '(SELECT 1 FROM lsr_pd_job_links l WHERE BINARY l.citizenid=BINARY p.citizenid) ORDER BY p.citizenid',[extra]);
    const profiles=await query(conn,'SELECT citizenid AS citizenId,callsign,badge_number AS badge,department,`rank` AS rankName FROM mdt_profiles');
    const people=rows.map(p=>({...p,level:Number(p.level),icName:p.icName.trim(),sex:p.gender==='0'?'M':p.gender==='1'?'F':'',
        link:links.find(l=>l.citizenId===p.citizenId),profile:profiles.find(m=>m.citizenId===p.citizenId)}));
    return {people,links,profiles};
}
function inspect(p,graph,positions){
    const {people,profiles,links}=graph;
    const {link,profile}=p;
    const sign=clean(p.rawSign), badge=numeric(profile?.badge);
    const dst=positions.find(s=>s.callsign===sign);
    const src=link?.callsign && positions.find(s=>s.callsign===link.callsign);
    const issue=message=>({issue:message});
    if (!roleId(p.citizenId)||!validName(p.icName)) return issue('Check the character ID and name.');
    if (link?.callsign && !matches(src,link,p))return issue('The linked roster row changed. Check the existing assignment.');
    if (link && link.web_version!==link.applied_version && Number(link.age)<120 &&
        (p.job!=='police'||p.level!==link.grade||sign!==link.callsign))return issue('Waiting for the game to apply a recent change.');
    if(p.job!=='police'){
        if (link?.callsign && p.job==='unemployed' && Number(p.savedCount)===0 &&
            (!sign||sign===link.callsign) && badge===link.badge)
            return {kind:'fire',src,badge};
        return issue('No confirmed removal of the saved police job.');
    }
    if(!sign)return issue('Missing in-game callsign. Check the badge and rank.');
    if(!/^\d{3}$/.test(sign))return issue('Prefixed or nonstandard callsign. Confirm the exact position and numeric badge.');
    if(!dst)return issue('No roster position for this callsign.');
    if(people.some(o=>o!==p && o.job==='police' && signKey(o.rawSign)===sign))return issue('Another police character uses this callsign or a prefixed variant.');
    if(!profile||clean(profile.callsign)!==sign||profile.department!=='police'||profile.rankName!==p.rankName)
        return issue('The MDT and saved police job disagree.');
    if(!badge || (clean(p.rawBadge) && numeric(p.rawBadge)!==badge))return issue('Missing or conflicting permanent badge.');
    if(Number(p.savedCount)!==1 || Number(p.savedGrade)!==p.level)return issue('The active and saved police job grades disagree.');
    if(grade(dst)!==p.level || rankName(dst)!==p.rankName)return issue('The in-game rank does not match this roster position.');
    if(link && link.badge!==badge)return issue('The permanent badge changed.');
    if(links.some(l=>l!==link && (l.callsign===sign || l.badge===badge)) ||
        profiles.some(m=>m!==profile && (numeric(m.badge)===badge || clean(m.callsign)===sign)) ||
        positions.some(r=>r!==dst && r!==src && (Number(r.badge)===badge || norm(r.icName)===norm(p.icName))) ||
        people.some(o=>o!==p && o.job==='police' && norm(o.icName)===norm(p.icName)))
        return issue('Another assignment owns this badge, name or callsign.');
    if (src===dst) return {kind:'matched',dst,badge};
    if (dst.icName || dst.badge || /^reserved$/i.test(dst.status))return issue('Position already occupied or held.');
    return {kind:src?'move':'join',src,dst,badge};
}
async function setPosition(conn,slot,person,badge,from) {
    const values=person?[person.icName,slot.rank,String(badge),from?.status||'Active',JSON.stringify(from?.units||[])]:['','','','','[]'];
    const result=await query(conn,'UPDATE lsr_pd_roster_officers SET officer_name=?,rank_name=?,badge=?,status=?,divisions=?,revision=revision+1 WHERE id=? AND revision=?',
        [...values,slot.id,slot.revision]);
    if(result.affectedRows!==1)throw conflict();
}
async function saveLink(conn,p,dst,badge,web){
    const sign=dst?.callsign||null,level=grade(dst);
    if(!p.link){
        await query(conn,'INSERT INTO lsr_pd_job_links(citizenid,callsign,badge,grade,web_version) VALUES(?,?,?,?,?)',
            [p.citizenId,sign,badge,level,web?1:0]);
    }else{
        const result=await query(conn,'UPDATE lsr_pd_job_links SET previous_grade=grade,previous_callsign=callsign,grade=?,callsign=?,'+
            (web?'web_version=web_version+1':'applied_version=web_version')+',revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE citizenid=? AND badge=?',
            [level,sign,p.citizenId,badge]);
        if(result.affectedRows!==1)throw conflict();
    }
}
async function importVerified(conn,roster,holds={}) {
    await query(conn,'SELECT id FROM lsr_pd_roster_officers ORDER BY id FOR UPDATE');
    const data=await roster(conn,true);
    const graph=await readGraph(conn);
    let changed=0;
    for(const p of graph.people){
        const {kind,src,dst,badge}=inspect(p,graph,data.positions);
        if(!['join','move','fire'].includes(kind))continue;
        if(holds.pending?.includes(src?.callsign) || holds.pending?.includes(dst?.callsign) ||
           (dst && holds.signs?.includes(dst.callsign)) || (!p.link && holds.badges?.includes(badge)))continue;
        if(src)await setPosition(conn,src,null);
        if(dst)await setPosition(conn,dst,p,badge,src);
        await saveLink(conn,p,dst,badge,false);
        changed++;
    }
    return {changed};
}
async function decorate(conn,data){
    const graph=await readGraph(conn);
    const {positions}=data;
    const characters=[];
    data.jobSync=true;
    data.departures=[];
    for(const s of positions){
        s.gradeAvailable=grade(s)!==null;
        const owner=graph.people.find(p=>p.link?.callsign===s.callsign);
        if(owner && matches(s,owner.link,owner))Object.assign(s,{citizenId:owner.citizenId,sex:owner.sex});
    }
    for(const p of graph.people){
        if(p.job!=='police' && !p.link?.callsign){
            if(p.link?.previousCallsign) data.departures.push({citizenId:p.citizenId,icName:p.icName,badge:p.link.badge,previousCallsign:p.link.previousCallsign});
            continue;
        }
        const plan=inspect(p,graph,positions);
        const matched=plan.kind==='matched';
        characters.push({citizenId:p.citizenId,icName:p.icName,job:p.job,rank:p.rankName,
            callsign:clean(p.rawSign),badge:clean(p.profile?.badge),syncStatus:matched?'matched':'review',
            issue:matched?'':plan.issue||'Waiting for the next roster check.'});
    }
    for(const s of positions)if(!s.citizenId && characters.some(p=>signKey(p.callsign)===s.callsign))s.gradeAvailable=false;
    data.characters=characters;
    data.reservedBadges=[...new Set([...data.reservedBadges,...graph.links.map(l=>l.badge),...graph.profiles.map(p=>numeric(p.badge)).filter(Boolean)])];
    return data;
}
module.exports={enabled,grade,inspect,readGraph,importVerified,decorate,saveLink,check,clean,norm,numeric,signKey,roleId,rankName};
