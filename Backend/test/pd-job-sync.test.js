'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const jobs=require('../pd/reader/jobSync');
const pos={callsign:'230',rank:'Head Sergeant',department:'LSPD',icName:'',badge:''};
const profile={callsign:'230',badge:'230',rankName:pos.rank,department:'police'};
const person={citizenId:'PERSON1',icName:'Test Character',job:'police',level:8,rankName:pos.rank,
    rawSign:pos.callsign,savedCount:1,savedGrade:8,profile};
function inspect(p,other=[],slots=[pos]){
    return jobs.inspect(p,{people:[p,...other],profiles:[p.profile],links:p.link?[p.link]:[]},slots);
}
test('only exact game records can take an unassigned position',()=>{
    assert.equal(inspect(person).kind,'join');
    for(const patch of [{savedCount:2},{savedGrade:12},{rawSign:'NO CALLSIGN'},{rawSign:'PD230'},
        {level:6},{rankName:'Chief'},{rawBadge:1234},{profile:{...profile,badge:'NO CALLSIGN'}}])
        assert.ok(inspect({...person,...patch}).issue);
    assert.ok(inspect(person,[{job:'police',rawSign:'PD-230'}]).issue);
    assert.ok(inspect(person,[],[{...pos,icName:'Existing Officer'}]).issue);
    assert.equal(jobs.grade({...pos,department:'BCSO'}),null);
    assert.equal(jobs.grade({...pos,rank:'Chief of LSPD'}),null);
});
test('explicitly removing the saved police job releases a link, switching jobs does not',()=>{
    const slots=[{...pos,icName:person.icName,badge:'230'}];
    const link={callsign:'230',grade:8,badge:230,web_version:1,applied_version:1};
    const p={...person,link};
    assert.equal(inspect(p,[],slots).kind,'matched');
    assert.ok(inspect({...p,job:'ambulance'},[],slots).issue);
    assert.ok(inspect({...p,job:'unemployed'},[],slots).issue);
    assert.equal(inspect({...p,job:'unemployed',savedCount:0},[],slots).kind,'fire');
    assert.ok(inspect({...p,job:'unemployed',savedCount:0,link:{...link,web_version:2,age:12}},[],slots).issue);
});
