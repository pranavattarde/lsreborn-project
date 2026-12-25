'use strict';

const {query,conflict} = require('../mdt/store');
const {grade,rankName,readGraph,check,clean,numeric,norm,signKey,roleId,saveLink}=require('./jobSync');

// No role, grade, former appointment, or player name comes from the browser.
async function plan(conn,event){
    const {citizenId,action,icName,callsign,badge}=event;
    check(roleId(citizenId),'A valid FiveM citizen ID is required.');
    const graph=await readGraph(conn,citizenId);
    const p=graph.people.find(x=>x.citizenId===citizenId);
    check(p && norm(p.icName)===norm(icName),'The citizen ID and in-game character name must match.');
    const {link,profile}=p;
    const terminate=action==='fire';
    const level=grade(event);
    check(level!==null,'This rank has no verified game grade.');
    check(Number.isInteger(badge)&&badge>0&&badge<=99999999,'Check the permanent badge.');
    check(!link || link.badge===badge,'This character has a different permanent badge.');
    check(!clean(p.rawBadge)||numeric(p.rawBadge)===badge,'The saved character badge conflicts with this assignment.');
    check(!clean(profile?.badge)||numeric(profile.badge)===badge,'Review this character’s existing MDT badge first.');
    if(link?.callsign){
        const from=event.previous||event;
        check(p.job==='police' && Number(p.savedCount)===1 && Number(p.savedGrade)===p.level &&
            p.level===link.grade && grade(from)===link.grade && p.rankName===rankName(from) &&
            clean(p.rawSign)===link.callsign && from.callsign===link.callsign &&
            clean(profile?.callsign)===link.callsign && numeric(profile?.badge)===badge,
            'The linked character’s job, callsign or badge changed in the game.');
        if(['link','correct'].includes(action)){
            check(callsign===link.callsign && level===link.grade,'Check the linked position.');
            return {noChange:true};
        }
        check(['fire','transfer'].includes(action),'Officer already holds a police job.');
    }else{
        check(['appoint','link','assign'].includes(action) && p.job==='unemployed' &&
            Number(p.savedCount)===0 && !clean(p.rawSign) && !clean(profile?.callsign),
            'Appoint an unemployed character without another assignment or saved police job.');
        check(badge>=1015 || link?.badge===badge,'Badges below 1015 are reserved.');
    }
    check(!graph.links.some(l=>l!==link && (l.badge===badge || (!terminate&&l.callsign===callsign))) &&
        !graph.people.some(o=>o!==p && o.job==='police' && !terminate && signKey(o.rawSign)===callsign) &&
        !graph.profiles.some(m=>m!==profile && (numeric(m.badge)===badge || (!terminate&&signKey(m.callsign)===callsign))),
        'The badge or callsign belongs to another character.');
    return {p,level:terminate?null:level,dst:terminate?null:event};
}
async function apply(conn,event) {
    const result=await plan(conn,event);
    if(result.noChange)return;
    const {p,level,dst}=result;
    const {citizenId,badge}=event;
    const sign=dst?.callsign||null;
    // Only this procedure can change a player's saved job. It rechecks the
    // original grade, saved memberships and callsign while holding row locks.
    try {
        await query(conn,'CALL lsr_pd_set_job(?,?,?,?,?,?)',[citizenId,p.link?.grade??null,p.rawSign,level,sign,badge]);
    } catch (e) {
        if(e.code==='ER_SIGNAL_EXCEPTION')throw conflict();
        throw e;
    }
    const fields=[sign,String(badge),dst?rankName(dst):null,dst?'police':null];
    if(p.profile){
        const r=await query(conn,'UPDATE mdt_profiles SET callsign=?,badge_number=?,`rank`=?,department=? WHERE citizenid=? AND callsign <=> ? AND badge_number <=> ?',
            [...fields,citizenId,p.profile.callsign,p.profile.badge]);
        if(r.affectedRows!==1)throw conflict();
    }else{
        await query(conn,'INSERT INTO mdt_profiles(callsign,badge_number,`rank`,department,citizenid,fullname) VALUES(?,?,?,?,?,?)',
            [...fields,citizenId,p.icName]);
    }
    await saveLink(conn,p,dst,badge,true);
}
module.exports={plan,apply};
