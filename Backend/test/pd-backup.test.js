'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const sheets=require('../pd/sheets');
const names=['SASP','LSPD','BCSO','Training Sheet','FTD','Chain of Command','VEHICLE AUTHORIZATION',
    'FIRE  RESIGN  REINSTATE','HEATMPUASD','Uniform'];
function source(){
    return {websiteOnly:false,imported:true,version:1,tabs:names.map(name=>({name,rows:[
        {n:1,values:{B:name}},{n:12,values:{D:'001',I:'1234567890123456789',AA:'=1+1'}}
    ]}))};
}

function fixture(){
    const original={properties:{title:'LSPD',sheetId:102021746},data:[{rowData:[{values:[{note:'Keep'}]}]}]};
    const tabs=new Map([[original.properties.sheetId,structuredClone(original)]]);
    const calls=[],options={};
    const api=sheets.createSheets(async(method,body)=>{
        if(method==='metadata')return {sheets:[...tabs.values()].map(({properties})=>({properties:structuredClone(properties)}))};
        if(method==='grid') {
            return {sheets:body.dataFilters.map(({gridRange:g})=>{
                assert.notEqual(g.sheetId,original.properties.sheetId);
                const source=tabs.get(g.sheetId);
                assert.ok(g.endRowIndex<=source.properties.gridProperties.rowCount);
                assert.ok(g.endColumnIndex<=source.properties.gridProperties.columnCount);
                return structuredClone(source);
            })};
        }
        assert.equal(method,'batchUpdate');
        calls.push(body);
        for(const req of body.requests){
            if(req.addSheet){
                const {properties}=req.addSheet;
                assert.ok(!tabs.has(properties.sheetId));
                tabs.set(properties.sheetId,{properties:structuredClone({...properties,sheetType:'GRID'}),data:[]});
            } else if(req.updateSheetProperties){
                const {properties}=req.updateSheetProperties;
                assert.notEqual(properties.sheetId,original.properties.sheetId);
                tabs.get(properties.sheetId).properties.gridProperties=structuredClone(properties.gridProperties);
            } else {
                const {range,rows,fields}=req.updateCells;
                assert.notEqual(range.sheetId,original.properties.sheetId);
                assert.equal(fields,'userEnteredValue');
                assert.equal(range.startColumnIndex,0);
                assert.equal(range.startRowIndex,0);
                const tab=tabs.get(range.sheetId);
                assert.equal(range.endRowIndex,tab.properties.gridProperties.rowCount);
                assert.equal(range.endColumnIndex,tab.properties.gridProperties.columnCount);
                tab.data=[{rowData:structuredClone(rows)}];
                if(options.corrupt)tab.data[0].rowData[1].values=[];
            }
        }
        if(options.lost) throw Error('Response lost');
        return {};
    });
    return {tabs,calls,options,api,original};
}
const conflict={code:'PD_SHEET_CONFLICT'};
test('all ten tabs in one isolated verified snapshot with literal cells, deletions, growth and idempotent retry',async()=>{
    const {api,calls,original,tabs}=fixture();
    const book=source();
    assert.deepEqual(await api.backup(book),{version:1,tabs:10,alreadyApplied:false});
    assert.equal(calls.length,1);
    assert.equal(tabs.size,11);
    for(const [i,tab] of [...tabs.values()].slice(1).entries()){
        assert.equal(tab.properties.title,'LSR PD Backup - '+names[i]);
        const data=tab.data[0].rowData;
        assert.equal(data[0].values[1].userEnteredValue.stringValue,names[i]);
        assert.deepEqual(data[4],{values:[]});
        for (const [index,value] of [[3,'001'],[8,'1234567890123456789'],[26,'=1+1']])
            assert.deepEqual(data[12].values[index].userEnteredValue,{stringValue:value});
    }
    assert.ok((await api.backup(book)).alreadyApplied);
    assert.equal(calls.length,1);
    book.version++;
    book.tabs[1].rows.pop();
    book.tabs[7].rows.push({n:100,values:{AC:'New'}});
    await api.backup(book);
    assert.ok(calls[1].requests.some(req=>req.updateSheetProperties));
    assert.equal([...tabs.values()][2].data[0].rowData[12],undefined);
    assert.equal([...tabs.values()][8].data[0].rowData[100].values[28].userEnteredValue.stringValue,'New');
    assert.deepEqual(tabs.get(original.properties.sheetId),original);
    await assert.rejects(api.backup(source()),conflict);
    assert.equal(calls.length,2);
});
test('existing names, IDs, missing markers, formulas and title changes block the whole update',async()=>{
    for(const edit of [
        first=>{first.properties.sheetId++;},
        first=>{first.properties.title='Original';},
        first=>{first.data[0].rowData[0].values[0]={};},
        first=>{first.data[0].rowData[0].values[0].userEnteredValue={formulaValue:'=1'};},
        first=>{first.data[0].rowData[0].values[1].userEnteredValue.stringValue='BCSO';}
    ]){
        const {api,tabs,calls}=fixture();
        await api.backup(source());
        edit([...tabs.values()][1]);
        await assert.rejects(api.backup({...source(),version:2}),conflict);
        assert.equal(calls.length,1);
    }
});
test('reject test workspace, malformed workbook or corrupt readback and recover a lost HTTP acknowledgement',async()=>{
    const {api,options,calls}=fixture();
    for(const changes of [{websiteOnly:true},{imported:false},{version:0},{tabs:[]}]){
        await assert.rejects(api.backup({...source(),...changes}),conflict);
    }
    assert.equal(sheets.writeEvent,undefined);
    assert.equal(calls.length,0);
    options.lost=true;
    await assert.rejects(api.backup(source()),/Response lost/);
    options.lost=false;
    assert.ok((await api.backup(source())).alreadyApplied);
    options.corrupt=true;
    await assert.rejects(api.backup({...source(),version:2}),conflict);
    assert.equal(calls.length,2);
});
