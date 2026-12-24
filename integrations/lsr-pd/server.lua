-- This receiver makes outbound HTTPS requests only. It neither receives
-- network events from clients nor exposes a server listener.
local base = GetConvar('lsr_pd_api', ''):gsub('/+$', '')
local secret = GetConvar('lsr_pd_bridge_secret', '')
if not LsrPd.enabled or GetConvarInt('lsr_pd_managed', 0) ~= 1 then
    print('[lsr-pd] Disabled. Configure approved job mappings before enabling.')
    return
end
if not base:match('^https://[%w.-]+:?%d*/api/pd/bridge$') or #secret < 32 or secret:find('%s') then
    print('[lsr-pd] Invalid server-only bridge URL or key. Polling disabled.')
    return
end

local function post(path, body)
    local pending = promise.new()
    local finished = false
    local function finish(code, response)
        if finished then return end
        finished = true
        pending:resolve({code = code, response = response})
    end
    SetTimeout(15000, function() finish(0) end)
    PerformHttpRequest(base .. path, finish, 'POST', body, {
        ['Authorization'] = 'Bearer ' .. secret,
        ['Content-Type'] = 'application/json',
        ['Accept'] = 'application/json'
    }, { followLocation = false })
    local result = Citizen.Await(pending)
    if result.code ~= 200 then return nil end
    if path == '/ack' then return true end
    local ok, data = pcall(json.decode, result.response or '')
    return ok and type(data) == 'table' and data or nil
end

local function lookup(cid, qbx, qb)
    if qbx then return exports.qbx_core:GetPlayerByCitizenId(cid) end
    return qb.Functions.GetPlayerByCitizenId(cid)
end

local function verify(e, qbx, qb)
    local player = lookup(e.citizenId, qbx, qb)
    local data = player and player.PlayerData
    if not data or not data.source then return nil, 'offline' end
    if data.citizenid ~= e.citizenId then return nil, 'identity_mismatch' end
    for _, identifier in ipairs(GetPlayerIdentifiers(data.source)) do
        if identifier == 'discord:' .. e.discordId then return player end
    end
    return nil, 'identity_mismatch'
end

local function present(s, limit)
    return type(s) == 'string' and #s > 0 and #s <= limit and not s:find('%c')
end

local function integer(n, minimum, maximum)
    return type(n) == 'number' and n % 1 == 0 and n >= minimum and n <= maximum
end

local actions = {appoint = true, transfer = true, strike = true, fire = true}

local function validate(e)
    return actions[e.action] and present(e.discordId, 20) and #e.discordId >= 17 and e.discordId:match('^%d+$')
        and present(e.citizenId, 64) and e.citizenId:match('^[%w_-]+$')
        and present(e.department, 100) and present(e.rank, 100)
        and present(e.callsign, 32) and e.callsign:match('^[%w.-]+$')
        and integer(e.badge, 1, 99999999) and integer(e.strikes, 0, 3)
end

local function gradeOf(job)
    return tonumber(type(job.grade) == 'table' and job.grade.level or job.grade)
end

local function managed(job)
    for _, dept in pairs(LsrPd.departments) do
        if job == dept.job then return true end
    end
    return false
end

local function canApply(e, d, job, grade)
    local current = d.job or {}
    local metadata = d.metadata or {}
    if metadata.lsrPdBadge and tonumber(metadata.lsrPdBadge) ~= e.badge then return 'badge_conflict' end
    if d.jobs then
        for name in pairs(d.jobs) do
            if managed(name) and name ~= current.name then return 'job_conflict' end
        end
    end
    local same = current.name == job and gradeOf(current) == grade
    local previous = tostring(metadata.callsign or '')
    local sameSign = previous == e.callsign or previous == '' or previous == 'N/A'
    if e.action == 'appoint' then
        if not (LsrPd.replaceable[current.name] or (same and sameSign)) then return 'job_conflict' end
    elseif e.action == 'transfer' then
        if not managed(current.name) or (not metadata.lsrPdBadge and not same) then return 'job_conflict' end
    elseif e.action == 'fire' and current.name == 'unemployed'
        and tonumber(metadata.lsrPdBadge) == e.badge and previous == '' then
        -- Retry after a saved termination and lost acknowledgement.
        return nil
    elseif not same or not sameSign then
        return 'job_conflict'
    end
end

local function reservation(e)
    local own = MySQL.single.await('SELECT badge_number FROM mdt_profiles WHERE citizenid = ?', {e.citizenId})
    local existing = own and tonumber(own.badge_number)
    if (existing and existing > 0 and existing ~= e.badge) or (e.badge < 1015 and existing ~= e.badge) then
        return 'badge_conflict'
    end
    local duplicate = MySQL.scalar.await('SELECT 1 FROM mdt_profiles WHERE citizenid <> ? AND badge_number = ? LIMIT 1',
        {e.citizenId, tostring(e.badge)})
    if duplicate then return 'badge_conflict' end
    if e.action == 'fire' then return end
    local owner = MySQL.scalar.await('SELECT 1 FROM mdt_profiles WHERE citizenid <> ? AND callsign = ? LIMIT 1',
        {e.citizenId, e.callsign})
    if owner then return 'callsign_conflict' end
    local other = MySQL.scalar.await([[
        SELECT 1 FROM players WHERE citizenid <> ?
        AND JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.callsign')) = ? LIMIT 1
    ]], {e.citizenId, e.callsign})
    if other then return 'callsign_conflict' end
end

local function saveProfile(e, fullname, job)
    local cid = e.citizenId
    local existing = MySQL.scalar.await('SELECT id FROM mdt_profiles WHERE citizenid=?', { cid })
    if not existing then
        MySQL.insert.await('INSERT INTO mdt_profiles (citizenid,fullname,badge_number) VALUES (?,?,?)',
            {cid, fullname, tostring(e.badge)})
    end
    if e.action == 'fire' then
        MySQL.update.await([[
            UPDATE mdt_profiles SET callsign=NULL, badge_number=?, `rank`=NULL, department=NULL
            WHERE citizenid=?
        ]], {tostring(e.badge), cid})
    else
        MySQL.update.await([[
            UPDATE mdt_profiles SET callsign=?, badge_number=?, `rank`=?, department=?
            WHERE citizenid=?
        ]], {e.callsign, tostring(e.badge), e.rank, job, cid})
    end
end

local function refreshRosters(qbx, qb)
    for _, src in ipairs(GetPlayers()) do
        local id = tonumber(src)
        local unit
        if qbx then unit = exports.qbx_core:GetPlayer(id)
        else unit = qb.Functions.GetPlayer(id) end
        if unit and unit.PlayerData and unit.PlayerData.job and managed(unit.PlayerData.job.name) then
            TriggerClientEvent('lsr-pd:refreshRoster', id)
        end
    end
end

local function apply(e)
    if not validate(e) then return 'invalid_payload' end
    -- Resource KVP survives restarts. A lost ACK cannot redo an older action
    -- after another employee has taken the released callsign.
    local receipt = 'applied:' .. e.id
    local fingerprint = table.concat({e.action,e.citizenId,e.discordId,e.department,e.rank,
        e.callsign,tostring(e.badge),tostring(e.strikes)}, '\31')
    local prior = GetResourceKvpString(receipt)
    if prior then return prior == fingerprint and 'applied' or 'invalid_payload' end
    if GetResourceState('ps-multijob') == 'started' then return 'multiple_jobs' end
    local qbx = GetResourceState('qbx_core') == 'started'
    if not qbx and GetResourceState('qb-core') ~= 'started' then return 'disabled' end
    local qb
    if not qbx then qb = exports['qb-core']:GetCoreObject() end
    local dept = LsrPd.departments[e.department]
    local grade = dept and dept.grades[e.rank]
    if not dept or not integer(grade, 0, 999) or not present(dept.job, 64)
        or dept.job == 'unemployed' then return 'mapping_missing' end
    local job = dept.job
    local definition = qbx and exports.qbx_core:GetJobs()[job] or (qb and qb.Shared.Jobs[job])
    if not definition or not (definition.grades[grade] or definition.grades[tostring(grade)]) then
        return 'mapping_missing'
    end
    local player, err = verify(e, qbx, qb)
    if not player then return err end
    local problem = reservation(e)
    if problem then return problem end
    -- The SQL calls above yielded. Resolve character, Discord ID and current
    -- job again immediately before accessing the live framework.
    player, err = verify(e, qbx, qb)
    if not player then return err end
    local d = player.PlayerData
    problem = canApply(e, d, job, grade)
    if problem then return problem end
    local fire = e.action == 'fire'
    local desiredJob, desiredGrade = fire and 'unemployed' or job, fire and 0 or grade
    local callsign = fire and '' or e.callsign
    local src = d.source
    if d.job.name ~= desiredJob or gradeOf(d.job) ~= desiredGrade then
        if qbx then
            exports.qbx_core:SetJob(src, desiredJob, desiredGrade)
        else
            if not player.Functions.SetJob(desiredJob, desiredGrade) then return 'job_update_failed' end
        end
    end
    player, err = verify(e, qbx, qb)
    if not player then return err end
    d = player.PlayerData
    if src ~= d.source or d.job.name ~= desiredJob or gradeOf(d.job) ~= desiredGrade then
        return 'job_update_failed'
    end
    for key, value in pairs({callsign = callsign, lsrPdBadge = e.badge, lsrPdStrikes = e.strikes,
        lsrPdRank = fire and '' or e.rank, lsrPdDepartment = fire and '' or e.department}) do
        if qbx then exports.qbx_core:SetMetadata(src, key, value)
        else player.Functions.SetMetaData(key, value) end
    end
    if qbx then exports.qbx_core:Save(src) else player.Functions.Save() end
    -- Framework saves may be asynchronous. Never ACK a merely requested save.
    for attempt = 1, 12 do
        Wait(150)
        local saved = MySQL.scalar.await([[
            SELECT 1 FROM players WHERE citizenid = ?
              AND JSON_UNQUOTE(JSON_EXTRACT(job,'$.name')) = ?
              AND JSON_UNQUOTE(JSON_EXTRACT(job,'$.grade.level')) = ?
              AND JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.callsign')) = ?
              AND JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.lsrPdBadge')) = ?
              AND JSON_UNQUOTE(JSON_EXTRACT(metadata,'$.lsrPdStrikes')) = ?
        ]], {e.citizenId, desiredJob, tostring(desiredGrade), callsign, tostring(e.badge), tostring(e.strikes)})
        if saved then
            local info = d.charinfo or {}
            saveProfile(e, (info.firstname or '') .. ' ' .. (info.lastname or ''), job)
            local profile = MySQL.single.await([[
                SELECT callsign, badge_number, `rank` AS gradeName, department FROM mdt_profiles WHERE citizenid = ?
            ]], {e.citizenId})
            if not profile or tonumber(profile.badge_number) ~= e.badge or (profile.callsign or '') ~= callsign
                or (not fire and (profile.gradeName ~= e.rank or profile.department ~= job))
                or (fire and (profile.gradeName or profile.department)) then return 'job_update_failed' end
            local target = verify(e, qbx, qb)
            if target and target.PlayerData.source == src then
                TriggerClientEvent('ps-mdt:client:updateCallsign', src, callsign)
            end
            SetResourceKvp(receipt, fingerprint)
            pcall(refreshRosters, qbx, qb)
            return 'applied'
        end
    end
    return 'job_update_failed'
end

local function cycle()
    local data = post('/pull', '{}')
    if not data or type(data.items) ~= 'table' then return false end
    for i, e in ipairs(data.items) do
        if i > 10 then break end
        if type(e) == 'table' and present(e.id, 24) and #e.id == 24 and e.id:match('^[a-f0-9]+$') then
            local ok, code = pcall(apply, e)
            if not ok then code = 'unexpected' end
            local sent = post('/ack', json.encode({ id=e.id, ok=code == 'applied', code=code }))
            if not sent then return false end
        end
    end
    return true
end

CreateThread(function()
    local degraded = false
    while true do
        local ok, success = pcall(cycle)
        if not ok or not success then
            if not degraded then print('[lsr-pd] Bridge unreachable or not configured. Retrying.') end
            degraded = true
            Wait(30000)
        else
            if degraded then print('[lsr-pd] Bridge connected.') end
            degraded = false
            Wait(5000)
        end
    end
end)
