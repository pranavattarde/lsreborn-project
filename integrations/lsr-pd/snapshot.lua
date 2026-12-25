-- Read-only game roster. No client events, job changes or database writes.
local bridge = 'https://lsreborn-backend.onrender.com/api/pd/bridge'
local secret = GetConvar('lsr_pd_bridge_secret', '')
if LsrPd.enabled ~= true or GetConvarInt('lsr_pd_managed', 0) ~= 1 or #secret < 32 or secret:find('%s')
    or GetConvar('lsr_pd_api', bridge):gsub('/+$', '') ~= bridge then return end

local function mapping()
    local jobs, ranks = {}, {}
    local departments = { SASP = true, LSPD = true, BCSO = true }
    for department, entry in pairs(LsrPd.departments) do
        local job = entry.job
        if job and job ~= '' then
            if not departments[department] or type(job) ~= 'string' or not job:match('^[%w_-]+$') or job == 'unemployed'
                or #job > 64 or type(entry.grades) ~= 'table' or not next(entry.grades) then return end
            if not ranks[job] then
                ranks[job] = {}
                jobs[#jobs + 1] = job
            end
            for rank, grade in pairs(entry.grades) do
                if type(rank) ~= 'string' or not rank:find('%S') or type(grade) ~= 'number'
                    or grade % 1 ~= 0 or grade < 0 or grade > 999 or ranks[job][grade] then return end
                ranks[job][grade] = { department = department, rank = rank }
            end
        end
    end
    if #jobs > 0 then return jobs, ranks end
end

-- Project only roster columns, restricted by the player's active job.
local sql = [[
    SELECT p.citizenid AS citizenId,
        JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name')) AS jobName,
        JSON_UNQUOTE(COALESCE(JSON_EXTRACT(p.job,'$.grade.level'),JSON_EXTRACT(p.job,'$.grade'))) AS gradeLevel,
        TRIM(CONCAT_WS(' ',NULLIF(JSON_UNQUOTE(JSON_EXTRACT(p.charinfo,'$.firstname')),'null'),
            NULLIF(JSON_UNQUOTE(JSON_EXTRACT(p.charinfo,'$.lastname')),'null'))) AS icName,
        JSON_UNQUOTE(JSON_EXTRACT(p.charinfo,'$.gender')) AS gender,
        JSON_UNQUOTE(JSON_EXTRACT(p.metadata,'$.callsign')) AS playerSign,
        JSON_UNQUOTE(JSON_EXTRACT(p.metadata,'$.lsrPdBadge')) AS playerBadge,
        JSON_UNQUOTE(JSON_EXTRACT(p.metadata,'$.lsrPdStrikes')) AS strikes,
        m.callsign AS profileSign, m.badge_number AS profileBadge
    FROM players p LEFT JOIN mdt_profiles m ON BINARY m.citizenid = BINARY p.citizenid
    WHERE BINARY JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name')) IN (%s)
]]

local function onlineId(row)
    local player
    if GetResourceState('qbx_core') == 'started' then
        player = exports.qbx_core:GetPlayerByCitizenId(row.citizenId)
    elseif GetResourceState('qb-core') == 'started' then
        player = exports['qb-core']:GetCoreObject().Functions.GetPlayerByCitizenId(row.citizenId)
    end
    local data = player and player.PlayerData
    if not data or data.citizenid ~= row.citizenId or (tonumber(data.source) or 0) <= 0 then return end
    -- An in-flight role change may have reached the framework before the saved row.
    if not data.job or data.job.name ~= row.jobName then return nil, 'invalid_roster' end
    local id
    for _, value in ipairs(GetPlayerIdentifiers(data.source)) do
        local uid = value:match('^discord:(%d+)$')
        if uid and #uid >= 17 and #uid <= 20 then
            if id and id ~= uid then return end
            id = uid
        end
    end
    return id
end

local function field(value)
    if value == nil or value == 'null' or value == '' or value == 'N/A' then return nil end
    return tostring(value)
end

local function number(value, low, high)
    local n = tonumber(value)
    if n and n % 1 == 0 and n >= low and n <= high then return n end
end

local function snapshot()
    local jobs, ranks = mapping()
    if not jobs then return nil, 'mapping_missing' end
    local placeholders = ('?,'):rep(#jobs):sub(1, -2)
    local rows = MySQL.query.await(sql:format(placeholders), jobs)
    if type(rows) ~= 'table' then return nil, 'source_unavailable' end
    local officers, ids, signs, badges, members = {}, {}, {}, {}, {}
    for _, row in ipairs(rows) do
        local slot = ranks[row.jobName] and ranks[row.jobName][tonumber(row.gradeLevel)]
        if not slot then return nil, 'mapping_missing' end
        local id, name = row.citizenId, row.icName
        local sign, otherSign = field(row.playerSign), field(row.profileSign)
        sign = sign or otherSign
        local raw, other = field(row.playerBadge), field(row.profileBadge)
        local badge = number(raw or other, 1, 99999999)
        local strikes = number(field(row.strikes), 0, 3)
        if type(id) ~= 'string' or #id > 50 or not id:match('^[%w_-]+$') or ids[id:upper()]
            or type(name) ~= 'string' or not name:find('%S') or name:find('%c') or #name > 100
            or not sign or not sign:match('^%d%d%d$') or signs[sign] or (otherSign and sign ~= otherSign)
            or ((raw or other) and not badge) or (other and badge ~= tonumber(other)) or badges[badge]
            or (field(row.strikes) and not strikes) then return nil, 'invalid_roster' end

        local discord, issue = onlineId(row)
        if issue then return nil, issue end
        if discord and members[discord] then return nil, 'invalid_roster' end
        ids[id:upper()], signs[sign] = true, true
        if badge then badges[badge] = true end
        if discord then members[discord] = true end
        local sex = ({ ['0']='M', ['1']='F', male='M', female='F', m='M', f='F' })[tostring(row.gender):lower()]
        officers[#officers + 1] = {
            citizenId = id, icName = name, department = slot.department, rank = slot.rank,
            callsign = sign, badge = badge, strikes = strikes, sex = sex, discordId = discord
        }
    end
    return officers
end

local function payload()
    local ok, officers, issue = pcall(snapshot)
    if not ok then return '{"issue":"source_unavailable"}' end
    if not officers then return json.encode({ issue = issue }) end
    -- Empty Lua tables and absent fields must still encode as [] and null.
    local encoded = {}
    for i, officer in ipairs(officers) do
        local item = json.encode(officer)
        if not officer.badge then item = '{"badge":null,' .. item:sub(2) end
        encoded[i] = item
    end
    return '{"officers":[' .. table.concat(encoded, ',') .. ']}'
end

local function publish()
    local body = payload()
    local pending, finished = promise.new(), false
    local function finish(code)
        if finished then return end
        finished = true
        pending:resolve(code == 200)
    end
    SetTimeout(15000, function() finish(0) end)
    PerformHttpRequest(bridge .. '/roster', finish, 'POST', body, {
        ['Authorization'] = 'Bearer ' .. secret, ['Content-Type'] = 'application/json'
    }, { followLocation = false })
    return Citizen.Await(pending)
end

CreateThread(function()
    while LsrPd.enabled and GetConvarInt('lsr_pd_managed', 0) == 1 do
        local ok, sent = pcall(publish)
        Wait(ok and sent and 60000 or 30000)
    end
end)
