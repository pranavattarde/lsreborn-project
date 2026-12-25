'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {loadUser}=require('../auth/discord');
const {tier,flags,lower,rosterActor,requirePersonnel}=require('../pd/access');
const {resolve,permitted,catalogFor}=require('../pd/reader/access');
const {catalog}=require('../pd/mdt/catalog');
const officer={id:'100000000000000001',inGuild:true,isSALE:true,discordUsername:'officer.test'};
const slots=require('../pd/structure.json');
const get=sign=>slots.find(s=>s.callsign===sign);
const assigned={...get('240'),icName:'Officer Test',legacyHandle:'Officer.Test',discordId:'Officer.Test'};
const roleRow={rows:[assigned],pending:[],officers:[]};
test('only three actual Discord roles grant portal access, with Management taking precedence',async t=>{
    const identity={profile:{id:officer.id},accessToken:'fixture'};
    let roles=[];
    t.mock.method(global,'fetch',async()=>Response.json({roles,user:{id:officer.id,username:officer.discordUsername}}));
    const pd=process.env.PD_HIGH_COMMAND_ROLE_ID||'1333342119569522729';
    for(const [ids,expected] of [[[],null],[['1323071939476066344'],null],[['1409962915091578920'],'officer'],
        [['1585910327227318292'],'hr'],[['1585910327227318292','1409962915091578920'],'hr'],
        [[pd,'1585910327227318292','1409962915091578920'],'management']]){
        roles=ids;
        const user=await loadUser(identity);
        assert.equal(tier(user),expected);
        assert.equal(user.canManagePD,['management','hr'].includes(expected));
    }
});
test('a unique Discord roster handle or numeric ID resolves rank without trusting a nickname',()=>{
    assert.equal(rosterActor(officer,roleRow).slot.callsign,'240');
    assert.equal(rosterActor({...officer,discordUsername:'',username:'Officer.Test'},roleRow).slot,null);
    assert.equal(rosterActor(officer,{...roleRow,rows:[assigned,assigned]}).slot,null);
    assert.equal(rosterActor(officer,{...roleRow,pending:[{callsign:'240'}]}).slot,null);
    assert.equal(rosterActor(officer,{...roleRow,rows:[{...assigned,discordId:officer.id,legacyHandle:''}]}).slot.rank,'Sergeant');
});
test('a strict rank ceiling protects both ends of transfers, including HR and management',()=>{
    for(const level of ['management','hr','officer']){
        const access=flags(level,7);
        for(const [action,slot,pass] of [['appoint','270',level!=='officer'],['assign','250',level!=='officer'],
            ['link','240',false],['appoint','230',false],['fire','270',level==='management'],['fire','240',false]]){
            const fn=()=>requirePersonnel(access,{action,...get(slot)});
            if(pass)assert.doesNotThrow(fn);else assert.throws(fn,{status:403});
        }
        assert.throws(()=>requirePersonnel(access,{action:'transfer',...get('270'),previous:get('220')}),{status:403});
        assert.equal(lower(flags(level,null),get('270')),false);
    }
});
test('live MDT grade filters both catalog and writes. A disagreeing rank blocks access',async()=>{
    const authority=rosterActor(officer,roleRow);
    const record={level:7,icName:assigned.icName,rankName:'Sergeant',job:'police',department:'police',profileRank:'Sergeant'};
    const conn={execute:async({sql})=>[sql.includes('mdt_permission_roles')?[{permissions:['reports_view','cases_view','cases_edit']}]:[record]]};
    const actor=await resolve(conn,authority,true);
    assert.equal(actor.grade,7);
    assert.equal(permitted(actor,'reports'),true);
    assert.equal(permitted(actor,'reports','edit'),false);
    assert.equal(permitted(actor,'cases','edit'),true);
    assert.equal(permitted(actor,'cases','create'),false);
    assert.equal(permitted(actor,'weapons'),false);
    assert.equal(catalogFor(actor,catalog()).some(m=>m.key==='evidence'),false);
    record.callsign='999';
    const legacy=await resolve(conn,authority,true);
    assert.equal(legacy.grade,7);
    assert.equal(legacy.citizenId,null);
    record.linkedSign=authority.slot.callsign;
    await assert.rejects(resolve(conn,authority,true),{code:'actor_unavailable'});
    delete record.linkedSign;
    record.job='unemployed';
    await assert.rejects(resolve(conn,authority,true),{code:'actor_unavailable'});
    record.job='police';
    record.level=2;
    await assert.rejects(resolve(conn,authority,true),{code:'actor_unavailable'});
    const boss=await resolve(conn,{...authority,tier:'management'},true);
    assert.equal(boss.grade,null);
    assert.equal(permitted(boss,'reports','create'),true);
});
