-- Run with Lua 5.4 from integrations/lsr-pd. No server, network or database needed.
local source = assert(io.open('snapshot.lua', 'r'))
local script = source:read('a') .. '\nreturn snapshot, payload'
source:close()

-- Only flat ASCII fixture objects need encoding here.
local function encode(object)
    local pairsOut = {}
    for key, value in pairs(object) do
        local raw = type(value) == 'number' and tostring(value) or string.format('%q', value)
        pairsOut[#pairsOut + 1] = '"' .. key .. '":' .. raw
    end
    table.sort(pairsOut)
    return '{' .. table.concat(pairsOut, ',') .. '}'
end

local function exercise(qbx)
    local managed, thread, delay, sent, timeout = 1
    local base = 'https://lsreborn-backend.onrender.com/api/pd/bridge'
    local config = { lsr_pd_api = base, lsr_pd_bridge_secret = string.rep('x', 40) }
    local online = { citizenid = 'TEST1', source = 42, job = { name = 'testpolice' } }
    local row = {
        citizenId = 'TEST1', icName = 'Test Officer', jobName = 'testpolice', gradeLevel = '0', gender = '1',
        playerSign = 270, profileSign = '270', playerBadge = 1015, profileBadge = '1015', strikes = '0',
        discordId = '999999999999999999', notes = 'PRIVATE'
    }
    local rows = {row}
    local grades = { Officer = 0, Corporal = 1 }
    local function lookup(cid)
        if cid == 'TEST1' then return { PlayerData = online } end
    end
    local env = setmetatable({
        LsrPd = { enabled = true, departments = {
            LSPD = { job = 'testpolice', grades = grades }, BCSO = { job = '', grades = { Deputy = false } }
        } },
        GetConvar = function(key, default) return config[key] or default end,
        GetConvarInt = function(key) assert(key == 'lsr_pd_managed') return managed end,
        CreateThread = function(fn) thread = fn end,
        Wait = function(ms) delay = ms managed = 0 end,
        SetTimeout = function(ms, fn) assert(ms == 15000) timeout = fn end,
        GetResourceState = function(key)
            return key == (qbx and 'qbx_core' or 'qb-core') and 'started' or 'missing'
        end,
        exports = {
            ['qb-core'] = { GetCoreObject = function() return {Functions = { GetPlayerByCitizenId = lookup }} end },
            qbx_core = { GetPlayerByCitizenId = function(_, cid) return lookup(cid) end }
        },
        GetPlayerIdentifiers = function(src)
            assert(src == 42)
            return {'license:PRIVATE', 'discord:100000000000000001'}
        end,
        MySQL = { query = { await = function(sql, args)
            assert(sql:match('^%s*SELECT ') and sql:find('LEFT JOIN mdt_profiles', 1, true))
            assert(sql:find("WHERE BINARY JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name')) IN (?)", 1, true))
            assert(#args == 1 and args[1] == 'testpolice' and not sql:find('testpolice'))
            if not rows then error('simulated failure PRIVATE') end
            return rows
        end } },
        json = { encode = encode },
        promise = { new = function() return { resolve = function(self, v) self.value = v end } end },
        Citizen = { Await = function(pending) return pending.value end },
        PerformHttpRequest = function(url, complete, method, body, headers, options)
            assert(url == base .. '/roster' and method == 'POST' and options.followLocation == false)
            assert(headers.Authorization == 'Bearer ' .. config.lsr_pd_bridge_secret)
            assert(headers['Content-Type'] == 'application/json')
            sent = body
            complete(200)
            timeout()
        end,
        print = function() error('unexpected log') end
    }, { __index = _G })
    local function start() return assert(load(script, 'snapshot', 't', env))() end
    managed = 0
    start()
    managed, env.LsrPd.enabled = 1, false
    start()
    env.LsrPd.enabled, config.lsr_pd_api = true, 'https://staging.invalid/api/pd/bridge'
    start()
    assert(thread == nil)
    config.lsr_pd_api = base
    local snapshot, payload = start()
    local officers = assert(snapshot())
    assert(#officers == 1 and officers[1].citizenId == 'TEST1' and officers[1].discordId == '100000000000000001')
    assert(officers[1].callsign == '270' and officers[1].badge == 1015 and officers[1].strikes == 0)
    assert(officers[1].rank == 'Officer' and officers[1].department == 'LSPD' and officers[1].sex == 'F')
    assert(not payload():find('PRIVATE') and not payload():find('999999999999999999'))
    thread()
    assert(delay == 60000 and sent == payload())
    online.job.name = 'unrelated'
    assert(payload() == '{"issue":"invalid_roster"}')
    online.job.name = 'testpolice'
    online.citizenid = 'OTHER'
    assert(not payload():find('discordId'))
    online = nil
    row.playerBadge, row.profileBadge, row.playerSign, row.gender = nil, nil, 'N/A', nil
    local offline = payload()
    assert(offline:find('"badge":null', 1, true) and not offline:find('discordId') and not offline:find('sex'))
    assert(offline:find('"callsign":"270"', 1, true))
    row.playerSign = '271'
    assert(payload() == '{"issue":"invalid_roster"}')
    row.playerSign, row.profileSign = nil, nil
    assert(payload() == '{"issue":"invalid_roster"}')
    row.playerSign, row.playerBadge, row.profileBadge = '270', 1015, 1016
    assert(payload() == '{"issue":"invalid_roster"}')
    row.profileBadge = 1015
    rows = {row, row}
    assert(payload() == '{"issue":"invalid_roster"}')
    rows = {row}
    grades.Corporal = 0
    assert(payload() == '{"issue":"mapping_missing"}')
    grades.Corporal = false
    assert(payload() == '{"issue":"mapping_missing"}')
    grades.Corporal, row.gradeLevel = 1, '2'
    assert(payload() == '{"issue":"mapping_missing"}')
    row.jobName = 'unrelated'
    assert(payload() == '{"issue":"mapping_missing"}')
    rows = {}
    assert(payload() == '{"officers":[]}')
    rows = nil
    assert(payload() == '{"issue":"source_unavailable"}')
end

exercise(false)
exercise(true)
print('PD snapshot fixture passed on both framework paths.')
