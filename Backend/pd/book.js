'use strict';

const db = require('../db');
const { table, websiteOnly } = require('./workspace');
const { requireThat, snowflake } = require('./personnel');
const structure = require('./structure.json');
const sheets = require('./sheets');
const { recordAudit } = require('../audit');
const { transaction } = require('../operations');
const book = table('book');
const suffix = db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
const names = ['SASP','LSPD','BCSO','Training Sheet','FTD','Chain of Command','VEHICLE AUTHORIZATION',
    'FIRE  RESIGN  REINSTATE','HEATMPUASD','Uniform'];
const maps = {
    SASP:{name:'C', status:'E', discord:'G', sex:'H', badge:'I', flags:''},
    LSPD:{name:'F', status:'J', discord:'I', sex:'E', badge:'H', flags:'KLMNO'},
    BCSO:{name:'F', status:'J', discord:'I', sex:'E', badge:'H', flags:'KLMN'}
};
const blank = () => names.map(name=>({name,rows:structure.filter(s=>s.department===name)
    .map(s=>({n:s.row,values:{B:s.rank,D:s.callsign}}))}));
const number = s => /^\d+(\.0+)?$/.test(s||'') && Number.isSafeInteger(Number(s)) ? Number(s) : 0;
function cell(tabs,s) {
    const v=tabs[names.indexOf(s.department)].rows.find(r=>r.n===s.row)?.values;
    requireThat(v && v.B===s.rank && (number(v.D)===Number(s.callsign) ||
        (!v.D && s.department==='SASP' && s.callsign==='101')), 'Position layout changed. Check the roster source.');
    return v;
}
function layout(tabs,officers=[]) {
    const active = new Map(officers.filter(o=>o.callsign).map(o=>[o.callsign,o]));
    const rows=structure.map(s=>{
        const v=cell(tabs,s), m=maps[s.department], o=active.get(s.callsign);
        const status=v[m.status] || '';
        const rawBadge=v[m.badge]||'', badge=number(rawBadge), name=v[m.name]||'', handle=v[m.discord]||'';
        const units=[...m.flags].filter(k=>v[k]==='1').map(k=>tabs[names.indexOf(s.department)].rows.find(r=>r.n===6)?.values[k]||k);
        // The old BCSO template numbered teams and positions in the name column.
        // Ignore labels only in this view so exports and assignment edits keep the original cells.
        const label=s.department==='BCSO' && !o && !rawBadge && !handle && !v[m.sex] && !units.length
            && /^(?:team\s*-\s*[12]|(?:[1-9]|10)(?:\.0+)?)$/i.test(String(name).trim());
        const icName=label ? '' : name;
        const legacy = Boolean(icName || rawBadge || handle);
        const missing=legacy && (!icName || !badge || /^\d+$/.test(icName));
        return {...s,icName,rawBadge,badge:badge||null,discordId:handle,sex:v[m.sex]||'',strikes:o?.strikes||0,
            legacyHandle:!snowflake(handle) ? handle : '', status,units,
            reserved:!!(missing || (!legacy && !['','active','acitve','vacant','open'].includes(status.toLowerCase())))};
    });
    rows.historyBadges=tabs[7].rows.map(r=>number(r.values.C)).filter(Boolean);
    return rows;
}
function updateAssignment(tabs,e) {
    if(e.action==='decline')return;
    const dst=cell(tabs,e), m=maps[e.department];
    const keep={};
    if(e.action==='transfer'||e.action==='fire'){
        const from=cell(tabs,e.previous), map=maps[e.previous.department];
        if(e.action==='transfer'){
            if(['Leave','Suspended'].includes(from[map.status]))keep[m.status]=from[map.status];
            if(e.department===e.previous.department)for(const k of m.flags)keep[k]=from[k]||'0';
        }
        for(const k of [map.name,map.sex,map.badge,map.discord,map.status])delete from[k];
        for(const k of map.flags)from[k]='0';
    }
    if(e.action==='correct')Object.assign(dst,{[m.name]:e.icName,[m.sex]:e.sex});
    if(['appoint','link','transfer'].includes(e.action)){
        Object.assign(dst,{D:e.callsign,[m.name]:e.icName,[m.sex]:e.sex||'',[m.badge]:String(e.badge),
            [m.discord]:e.discordId,[m.status]:'Active',...keep});
    }
    if(e.action==='fire'){
        const log=tabs[7].rows;
        log.push({n:Math.max(3,...log.map(r=>r.n))+1,values:{B:e.icName,C:String(e.badge),D:e.discordId,
            E:e.reason,F:'FIRED',G:e.createdAt.slice(0,10),H:e.actorId,I:'NO'}});
    }
    if(e.action==='appoint'||e.action==='link'){
        const last=tabs[7].rows.slice().reverse().find(r=>r.values.D===e.discordId&&number(r.values.C)===e.badge);
        if(last)Object.assign(last.values,{I:'YES',J:e.createdAt.slice(0,10)});
    }
    const count=tabs[1].rows.find(r=>r.n===66);
    if(count)count.values.G=String(structure.filter(s=>s.department==='LSPD'&&cell(tabs,s).F).length);
}
async function initialize(){
    await db.query(`CREATE TABLE IF NOT EXISTS ${book} (
        id INT PRIMARY KEY, version INT NOT NULL, source_data ${db.isPostgres?'TEXT':'MEDIUMTEXT'} NOT NULL,
        imported SMALLINT NOT NULL, backup_version INT NOT NULL, backup_ms BIGINT, backup_error SMALLINT NOT NULL
    )${suffix}`);
    await db.query(`INSERT ${db.isPostgres?'':'IGNORE '}INTO ${book}
        (id,version,source_data,imported,backup_version,backup_error) VALUES (1,0,?,0,0,0)
        ${db.isPostgres?'ON CONFLICT DO NOTHING':''}`,[JSON.stringify(blank())]);
}
async function read(conn=db,lock=false) {
    const [[row]]=await conn.query('SELECT * FROM '+book+' WHERE id=1'+(lock?' FOR UPDATE':''));
    return {version:row.version,tabs:JSON.parse(row.source_data),imported:!!row.imported,websiteOnly,
        backup:{enabled:backupEnabled(),version:row.backup_version,failed:!!row.backup_error,
            last:row.backup_ms?new Date(Number(row.backup_ms)).toISOString():null}};
}
async function save(conn,b){
    const [result]=await conn.query('UPDATE '+book+' SET version=version+1,source_data=?, imported=? WHERE id=1 AND version=?',
        [JSON.stringify(b.tabs),Number(b.imported),b.version]);
    requireThat(result.affectedRows===1,'Another manager just updated these records. Refresh and review the new values.');
    b.version++;
}
// Initial cutover only. Never clear an existing registry or modify the source workbook.
function withOpenLspd(source) {
    const tabs=structuredClone(source);
    const m=maps.LSPD;
    for(const slot of structure.filter(s=>s.department==='LSPD')){
        const v=cell(tabs,slot);
        for(const key of [m.name,m.status,m.discord,m.sex,m.badge])delete v[key];
        for(const key of m.flags)v[key]='0';
    }
    const count=tabs[1].rows.find(r=>r.n===66);
    if(count)count.values.G='0';
    return tabs;
}
async function importOnce(tabs){
    requireThat(Array.isArray(tabs)&&tabs.length===names.length&&names.every((name,i)=>tabs[i].name===name),'Unexpected workbook format.');
    const rows=layout(tabs);
    const {roster}=require('./personnel');
    roster(rows,[],[]);
    return transaction(async conn=>{
        const current=await read(conn,true);
        requireThat(!current.imported&&current.version===0,'The roster already has website data.');
        current.tabs=tabs;
        current.imported=true;
        await save(conn,current);
        return {version:current.version,tabs:tabs.length,positions:rows.length,occupied:rows.filter(s=>s.badge).length,
            reserved:rows.filter(s=>s.reserved).length};
    });
}
function fieldType(index,n,k){
    let cols='',flags='';
    if(index===3 && n>=6){cols='BCDEGIJKLMNOPQRT';flags='IJKLMNOPQRT';}
    if(index===4){
        if(n>=3 && n<=12){cols='BCDEFHIJKMNO';flags='KMNO';}
        if((n>=15&&n<=26)||(n>=29&&n<=58))cols='BCDEFHJKN';
        if(n===60||n===62)cols='G';
    }
    if(index===5&&n>=8)cols=n===31?'FI':'F';
    if(index===6&&((n>=5&&n<=12)||(n>=14&&n<=17)))cols='BCDEFGHIJK';
    if(index===7&&n>=4)cols='BCDEFGHIJ';
    if(index===8){
        if([5,7,8,29,31,32].includes(n)||(n>=10&&n<=21)||(n>=34&&n<=45)){cols='BCDEGHIKM';flags='GHI';}
        if([12,14,15].includes(n)||(n>=17&&n<=35)){
            if(k==='AA')return 'text';
            cols+='RSTUWY';flags+='W';
        }
    }
    if(index===9&&n>=4&&n<=14)cols='BCDEFGHI';
    return k.length===1&&cols.includes(k)?(flags.includes(k)?'flag':'text'):null;
}
async function edit({version,tab,row,values},actor){
    return transaction(async conn=>{
        const b=await read(conn,true);
        requireThat(b.version===version,'Roster changed. Refresh and check this entry before saving.');
        requireThat(b.imported,'The roster has not been imported.');
        const idx=names.indexOf(tab),r=b.tabs[idx]?.rows.find(r=>r.n===row);
        requireThat(r && values && typeof values==='object' && !Array.isArray(values)
            && Object.keys(values).length>0,'Choose a valid entry.',400);
        const map=maps[tab];
        if(map){
            requireThat(structure.some(s=>s.department===tab&&s.row===row)&&r.values[map.name]&&number(r.values[map.badge]),
                'Choose an assigned officer.');
            requireThat(r.values[map.discord]!==actor,'Another manager must change your record.');
            if(['Suspended','Leave'].includes(values[map.status]) && snowflake(r.values[map.discord])){
                const [[shift]]=await conn.query('SELECT id FROM '+table('shifts')+' WHERE active_id=?',[r.values[map.discord]]);
                requireThat(!shift,'End the active shift before changing duty status.');
            }
        }
        for(const [key,value] of Object.entries(values)){
            requireThat(/^[A-Z]{1,2}$/.test(key)&&typeof value==='string'&&value.length<=500
                && !/[\u0000-\u0008\u000b-\u001f]/.test(value),'Invalid roster field.',400);
            if(map){
                const valid=(key===map.status && ['Active','Leave','Suspended'].includes(value)) ||
                    (key.length===1&&map.flags.includes(key)&&['0','1'].includes(value));
                requireThat(valid,'Use Management to change assignments.',400);
            }else {
                const type=fieldType(idx,row,key);
                requireThat(type && (type!=='flag'||['0','1'].includes(value)), 'Check the row, column or flag value.',400);
                requireThat(idx!==7||!r.values.H||!snowflake(r.values.H),'Website dismissal history is read-only.');
            }
            r.values[key]=value.trim();
        }
        await save(conn,b);
        await recordAudit(conn,actor,'PD '+(websiteOnly?'test ':'')+'records '+tab+' row '+row+' · '+Object.keys(values).join(','));
        return {version:b.version,message:'Record saved.'};
    });
}

// Google is an optional one-way backup. No read or write on the manager's
// request path depends on a Google credential, network call or spreadsheet.
const backupEnabled=()=>!websiteOnly && process.env.PD_BACKUP_ENABLED==='true' && sheets.configured();
let timer, running;
async function backup(){
    const b=await read();
    if(!b.imported || b.backup.version===b.version)return;
    try {
        await sheets.backup(b);
        await db.query('UPDATE '+book+' SET backup_version=?,backup_ms=?,backup_error=0 WHERE id=1 AND backup_version<?',
            [b.version,Date.now(),b.version]);
    }catch{
        await db.query('UPDATE '+book+' SET backup_error=1 WHERE id=1');
    }
}
function start(){
    if(!backupEnabled()||timer)return;
    const tick=()=>{if(!running)running=backup().catch(()=>console.warn('[PD] Backup deferred')).finally(()=>running=null);};
    timer=setInterval(tick,300000).unref();
    tick();
}
async function stop(){clearInterval(timer);timer=null;await running;}
module.exports={ withOpenLspd,initialize,read,layout,edit,save,updateAssignment,importOnce,backupEnabled,start,stop };

// Operator-only bootstrap. Run from Backend with the target database environment.
if(require.main===module){
    (async()=>{
        const path=process.argv[2];
        if(!path)throw Error('Provide the private snapshot path.');
        const source=JSON.parse(require('node:fs').readFileSync(path,'utf8'));
        const tabs=source.tabs||source;
        await initialize();
        console.log(await importOnce(process.argv.includes('--open-lspd')?withOpenLspd(tabs):tabs));
    })().catch(error=>{
        console.error(error.publicMessage||'Cannot initialize the roster. Check the private snapshot and database configuration.');
        process.exitCode=1;
    }).finally(()=>db.end());
}
