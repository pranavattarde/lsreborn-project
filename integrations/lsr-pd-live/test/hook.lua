-- Lua 5.4 fixture. No live server or database is contacted.
local function test(qbx)
    local cid = 'TEST1'
    local data = { citizenid=cid, source=9, job={name='unemployed',grade={level=0}}, metadata={callsign='NO CALLSIGN'} }
    local row = {citizenid=cid, grade=2, badge=1015, callsign='270', revision=5, web_version=1, changed=15}
    local player = {PlayerData=data, Functions={}}
    local count, acks, saves = 0, 0, 0
    local offline, stale, switch, reject
    local function get(src) if not offline and src==9 then return player end end
    local function job(name, grade)
        count = count + 1
        data.job = {name=name, grade={level=grade}, onduty=true}
        if switch then data.citizenid='OTHER' end
        return true
    end
    local function duty(value) data.job.onduty=value end
    local function metadata(key,value) data.metadata[key]=value end
    local function save() saves=saves+1 end
    local jobs={police={grades={[2]={},[6]={},[7]={}}}, unemployed={grades={[0]={}}}}
    player.Functions.SetJob, player.Functions.SetMetaData = job, metadata
    player.Functions.Save, player.Functions.SetJobDuty = save, duty
    local env=setmetatable({
        CreateThread=function() end, GetPlayers=function() return {'9'} end, Wait=function() end,
        GetResourceState=function(name)
            return name == (qbx and 'qbx_core' or 'qb-core') and 'started' or 'missing'
        end,
        exports={
            ['qb-core']={GetCoreObject=function() return {Functions={GetPlayer=get}, Shared={Jobs=jobs}} end},
            qbx_core={
                GetPlayer=function(_, src) return get(src) end, GetJobs=function() return jobs end,
                SetJob=function(_,src,...) assert(src==9) return job(...) end,
                SetJobDuty=function(_,src,v) assert(src==9) duty(v) end,
                SetMetadata=function(_,src,...) assert(src==9) metadata(...) end,
                Save=function(_,src) assert(src==9) save() end
            }
        },
        MySQL={
            query={await=function(sql,ids)
                assert(sql:find('INTERVAL 90 SECOND',1,true) and #ids==1 and ids[1]==cid)
                return {row}
            end},
            scalar={await=function(sql,args)
                assert(sql:find('save_jobs',1,true) and args[1]==cid and args[2]==row.revision and args[3]==row.web_version)
                if not stale then return 1 end
            end},
            update={await=function(sql,args)
                assert(sql:find('l.revision = ?',1,true) and sql:find('l.web_version = ?',1,true) and #args==3)
                if reject then return 0 end
                acks=acks+1
                return 1
            end}
        }
    },{__index=_G})
    local f=assert(io.open('server.lua','r'))
    local cycle,apply,core=assert(load(f:read('a')..'\nreturn cycle,apply,framework()', 'hook', 't',env))()
    f:close()
    local function run() return apply(core,9,row,10) end
    offline=true
    assert(cycle(10)==nil and run()=='offline')
    offline=false
    data.citizenid='NEW'
    assert(run()=='offline')
    data.citizenid=cid
    row.changed=9
    assert(run()=='stale')
    row.changed=15
    stale=true
    assert(run()=='changed')
    stale=false
    data.job.name='ambulance'
    assert(run()=='conflict')
    data.job.name='unemployed'
    data.jobs={police=6}
    assert(run()=='multi')
    data.jobs=nil
    data.metadata.lsrPdBadge=1020
    assert(run()=='badge')
    data.metadata.lsrPdBadge=nil
    assert(count==0 and saves==0 and acks==0)
    assert(cycle(10)==nil and count==1 and saves==1 and acks==1)
    assert(data.job.name=='police' and data.job.grade.level==2 and not data.job.onduty)
    assert(data.metadata.callsign=='270' and data.metadata.lsrPdBadge==1015)
    reject=true
    assert(run()=='changed' and count==1 and saves==1 and acks==1)
    reject=false
    row.previous_grade,row.previous_callsign=2,'271'
    row.grade,row.callsign=6,'250'
    assert(run()=='conflict')
    row.previous_callsign='270'
    data.job.onduty=true
    assert(run()=='applied' and count==2 and data.job.onduty and data.metadata.callsign=='250')
    row.previous_grade,row.previous_callsign=6,'250'
    row.grade,row.callsign=nil,nil
    assert(run()=='applied' and count==3 and data.job.name=='unemployed')
    assert(data.metadata.callsign=='NO CALLSIGN' and data.metadata.lsrPdBadge==1015)
    switch=true
    row.previous_grade,row.previous_callsign=nil,nil
    row.grade,row.callsign=7,'240'
    assert(run()=='switched' and acks==3 and saves==3 and data.metadata.callsign=='NO CALLSIGN')
end
test(false)
test(true)
print('PD live synchronization fixtures passed for QB-Core and QBX.')
