-- Run locally with Lua 5.4 from integrations/lsr-pd. No FiveM or network calls.
local function exercise(qbx)
    local data = {
        citizenid = 'CID1', source = 42, charinfo = {firstname='Alex',lastname='Test'},
        metadata = {}, job = {name='unemployed',grade={level=0}}
    }
    local kv, db, count, actualId, offline, occupied = {}, {}, 0, '123456789012345678', true, false
    local player = {PlayerData=data, Functions={}}
    local function setJob(name, grade)
        data.job = {name=name, grade={level=grade}}
        count=count+1
        return true
    end
    local function metadata(key, value) data.metadata[key]=value end
    local function getPlayer(cid) if not offline and cid == data.citizenid then return player end end
    local jobs = {test={grades={[0]={}, [1]={}}}}
    player.Functions.SetJob = setJob
    player.Functions.SetMetaData = metadata
    player.Functions.Save = function() end
    local env = setmetatable({
        LsrPd = {enabled=true, departments={Dept={job='test',grades={GradeA=0,GradeB=1}}}, replaceable={unemployed=true}},
        GetConvar = function(key) return key == 'lsr_pd_api' and 'https://example.org/api/pd/bridge' or string.rep('X',40) end,
        GetConvarInt = function() return 1 end,
        CreateThread = function() end, GetPlayers = function() return {} end,
        GetResourceState = function(key)
            return ((qbx and key=='qbx_core') or (not qbx and key=='qb-core')) and 'started' or 'missing'
        end,
        GetPlayerIdentifiers = function() return {'discord:'..actualId} end,
        GetResourceKvpString = function(key) return kv[key] end, SetResourceKvp = function(key,val) kv[key]=val end,
        Wait = function() end, TriggerClientEvent = function() end,
        exports = {
            ['qb-core']={GetCoreObject=function()
                return {Functions={GetPlayerByCitizenId=getPlayer},Shared={Jobs=jobs}}
            end},
            qbx_core={
                GetPlayerByCitizenId=function(_,cid) return getPlayer(cid) end,
                SetJob=function(_,src,name,grade) assert(src==42) return setJob(name,grade) end,
                SetMetadata=function(_,src,key,value) assert(src==42) metadata(key,value) end,
                Save=function(_,src) assert(src==42) end, GetJobs=function() return jobs end
            }
        },
        MySQL={
            single={await=function() return db.profile end},
            scalar={await=function(sql, args)
                if sql:find('callsign = %? LIMIT') then return occupied and 1 or nil end
                if sql:find('SELECT id') then return db.profile and 1 end
                if sql:find('lsrPdStrikes') then
                    assert(data.job.name == args[2] and tostring(data.job.grade.level)==args[3])
                    assert(data.metadata.callsign == args[4] and tostring(data.metadata.lsrPdBadge)==args[5])
                    assert(tostring(data.metadata.lsrPdStrikes)==args[6])
                    return 1
                end
            end},
            insert={await=function(_,args) db.profile={badge_number=args[3]} end},
            update={await=function(sql,args)
                if sql:find('callsign=NULL') then db.profile={badge_number=args[1]}
                else db.profile={callsign=args[1],badge_number=args[2],gradeName=args[3],department=args[4]} end
            end}
        }
    },{__index=_G})
    local source = assert(io.open('server.lua','r'))
    local apply = assert(load(source:read('a') .. '\nreturn apply', 'receiver','t',env))()
    source:close()
    local function event(id,action,rank,sign,badge,strikes)
        return {id=tostring(id),action=action, citizenId='CID1',discordId='123456789012345678',department='Dept',
            rank=rank or 'GradeA', callsign=sign or '101', badge=badge or 1015, strikes=strikes or 0}
    end
    assert(apply(event(1,'appoint'))=='offline')
    offline=false
    actualId='another'
    assert(apply(event(1,'appoint'))=='identity_mismatch')
    actualId='123456789012345678'
    assert(apply(event(1,'appoint','Unknown'))=='mapping_missing')
    assert(apply(event(1,'appoint',nil,nil,1014))=='badge_conflict')
    occupied=true
    assert(apply(event(1,'appoint'))=='callsign_conflict')
    occupied=false
    assert(count==0)
    assert(apply(event(1,'appoint'))=='applied')
    assert(apply(event(1,'appoint'))=='applied' and count==1)
    assert(apply(event(1,'fire'))=='invalid_payload')
    assert(apply(event(2,'strike',nil,nil,nil,3))=='applied' and data.metadata.lsrPdStrikes==3)
    assert(apply(event(3,'transfer','GradeB','106',1016))=='badge_conflict')
    assert(apply(event(3,'transfer','GradeB','106'))=='applied' and count==2 and data.metadata.callsign=='106')
    assert(apply(event(4,'fire','GradeA','106'))=='job_conflict')
    assert(apply(event(4,'fire','GradeB','106'))=='applied' and count==3)
    assert(data.metadata.callsign=='' and data.metadata.lsrPdBadge==1015 and data.job.name=='unemployed')
    assert(apply(event(1,'appoint'))=='applied' and count==3 and data.job.name=='unemployed')
    assert(apply(event(5,'appoint'))=='applied' and count==4 and data.metadata.lsrPdBadge==1015)
end
exercise(false)
exercise(true)
print('PD receiver fixture passed on both framework paths.')
