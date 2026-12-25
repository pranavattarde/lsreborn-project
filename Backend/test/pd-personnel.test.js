'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { roster, nextBadge, decision } = require('../pd/personnel');
const { announcement } = require('../pd/discord');
const layout = require('../pd/structure.json');
const applicant = '200000000000000001', manager = '200000000000000002';
const application = {id:88,status:'approved',discord_id:applicant,character_name:'Test Officer'};
const base = {department:'LSPD',rank:'Officer',callsign:'270',citizenId:'LSR_1',sex:'F'};
const context = {actorId:manager, application, body:base, rows:layout, cursor:1015, officers:[], pending:[], action:'appoint'};

test('PD capacity comes from physical rows. No implicit vacancy when disconnected', () => {
    assert.equal(layout.length,95);
    assert.equal(new Set(layout.map(r=>r.callsign)).size,95);
    assert.deepEqual(['SASP','LSPD','BCSO'].map(dep=>layout.filter(s=>s.department===dep).length),[4,46,45]);
    assert.ok(roster(null,[],[]).every(s => s.state==='reserved'));
    const rows = structuredClone(layout);
    Object.assign(rows[0],{icName:'Legacy name',discordId:'handle',badge:1000});
    assert.equal(roster(rows,[],[])[0].state,'reserved');
    assert.equal(roster(rows,[],[{callsign:'101'}])[1].state,'pending');
    rows[2].callsign='101';
    assert.throws(()=>roster(rows,[],[]), /Duplicate/);
});

test('only approved applications, verified subjects, fresh vacancies and exact rank/callsign pairs are actionable', () => {
    assert.throws(()=>decision({...context,actorId:applicant}),/Another PD manager/);
    assert.throws(()=>decision({...context,application:{...application,status:'pending'}}),/approved/);
    for (const knock of [{rank:'Corporal'},{callsign:'200'},{department:'BCSO'},{citizenId:''},{callsign:null}]) {
        assert.throws(()=>decision({...context,body:{...base,...knock}}));
    }
    const e=decision({...context,body:{...base,discordId:manager,badge:1,icName:'Wrong'}});
    assert.equal(e.badge,1015);
    assert.equal(e.row,53);
    assert.equal(e.discordId,applicant);
    assert.equal(e.icName,application.character_name);
    assert.throws(()=>decision({...context,pending:[e]}),/syncing/);
    const rows=structuredClone(layout);
    rows.historyBadges=[1015,1016];
    rows[0].badge=1017;
    assert.equal(nextBadge(rows,[],1015),1018);
    const returning = {citizenId:'LSR_1',discordId:applicant,badge:1015,strikes:2,callsign:null};
    assert.equal(decision({...context,cursor:1050,officers:[returning]}).badge,1015);
    assert.throws(()=>decision({...context,officers:[returning],body:{...base,citizenId:'different'}}));
});

test('discipline records strikes only. Dismissal is a separate guarded operation', () => {
    const officer={...base,discordId:applicant,badge:1015,strikes:1,icName:application.character_name};
    const rows=structuredClone(layout);
    Object.assign(rows.find(r=>r.callsign==='270'),officer);
    const body={expectedCallsign:'270',expectedStrikes:1,amount:2,reason:'Documented review'};
    const args={...context,application:null,subject:applicant,action:'strike',officers:[officer],rows,body};
    const e=decision(args);
    assert.equal(e.strikes,3);
    assert.equal(e.action,'strike');
    assert.throws(()=>decision({...args,body:{...body,amount:3}}),/three strikes/);
    assert.throws(()=>decision({...args,body:{...body,expectedStrikes:0}}),/changed/);
    assert.throws(()=>decision({...args,action:'fire',body:{...body,reason:''}}),/reason/);
    assert.equal(decision({...args,action:'fire'}).badge,1015);
    const t=decision({...args,action:'transfer',body:{...body,department:'BCSO',rank:'Corporal',callsign:'351'}});
    assert.equal(t.previous.callsign,'270');
    assert.equal(t.callsign,'351');
    assert.equal(t.badge,1015);
    assert.equal(t.strikes,1);
});

test('Discord responses only mention the applicant and omit callsigns, private reasons and game IDs', () => {
    const event=decision(context);
    for (const action of ['appoint','fire','decline']) {
        const input={...event,action,icName:'Test @everyone <@' + manager + '>',reason:'PRIVATE'};
        const message=announcement(input);
        assert.doesNotMatch(JSON.stringify(message),/callsign|PRIVATE|LSR_1|@everyone/i);
        assert.deepEqual(message,announcement({...input,callsign:'271'}));
        assert.equal(input.callsign,'270');
        assert.equal(message.content.match(/<@/g).length,1);
        assert.deepEqual(message.allowed_mentions,{parse:[],users:[applicant]});
        assert.equal(message.enforce_nonce,true);
        assert.equal(message.nonce,event.id);
        if(action!=='decline') {
            assert.match(message.embeds[0].description,/Officer.*Los Santos Police Department/);
            assert.deepEqual(message.embeds[0].fields,[
                {name:'Department',value:'LSPD',inline:true},
                {name:'Badge',value:'#1015',inline:true},
            ]);
        }
    }
    const decline=decision({...context,action:'decline',body:{reason:'PRIVATE'}});
    assert.deepEqual(announcement(decline).embeds[0].fields,[]);
});
