-- Only observe committed changes from the website. There are no client events,
-- commands, network listeners or additional connection strings in this resource.
local window = [[
    l.web_version > l.applied_version
    AND l.updated_at BETWEEN CURRENT_TIMESTAMP - INTERVAL 90 SECOND AND CURRENT_TIMESTAMP
]]
local lookup = [[
    SELECT l.citizenid, l.grade, l.callsign, l.badge, l.previous_grade,
        l.previous_callsign, l.web_version, l.revision, UNIX_TIMESTAMP(l.updated_at) AS changed
    FROM lsr_pd_job_links l WHERE ]] .. window

-- Validate the saved job, permanent badge and single police membership both
-- before changing the active character and when confirming the framework save.
local guard = [[
    JOIN players p ON BINARY p.citizenid = BINARY l.citizenid
]]
local matches = [[
    WHERE l.citizenid = ? AND l.revision = ? AND l.web_version = ? AND ]] .. window .. [[
    AND JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.name')) = IF(l.grade IS NULL, 'unemployed','police')
    AND JSON_UNQUOTE(JSON_EXTRACT(p.job,'$.grade.level')) = CAST(COALESCE(l.grade,0) AS CHAR)
    AND BINARY JSON_UNQUOTE(JSON_EXTRACT(p.metadata,'$.callsign')) = BINARY COALESCE(l.callsign,'NO CALLSIGN')
    AND JSON_UNQUOTE(JSON_EXTRACT(p.metadata,'$.lsrPdBadge')) = CAST(l.badge AS CHAR)
    AND (SELECT COUNT(*) FROM save_jobs s WHERE BINARY s.cid=BINARY p.citizenid
        AND s.job='police') = IF(l.grade IS NULL,0,1)
    AND (l.grade IS NULL OR EXISTS (SELECT 1 FROM save_jobs s WHERE BINARY s.cid=BINARY p.citizenid
        AND s.job='police' AND s.grade=l.grade))
]]
local validate = 'SELECT 1 FROM lsr_pd_job_links l ' .. guard .. matches
local confirm = 'UPDATE lsr_pd_job_links l ' .. guard ..
    ' SET l.applied_version=l.web_version, l.updated_at=l.updated_at ' .. matches

local function framework()
    if GetResourceState('qbx_core') == 'started' then
        return {
            get = function(src) return exports.qbx_core:GetPlayer(src) end,
            jobs = exports.qbx_core:GetJobs(),
            job = function(src, _, name, level) return exports.qbx_core:SetJob(src, name, level) end,
            duty = function(src, _, value) exports.qbx_core:SetJobDuty(src, value) end,
            meta = function(src, _, key, value) exports.qbx_core:SetMetadata(src, key, value) end,
            save = function(src) exports.qbx_core:Save(src) end
        }
    end
    if GetResourceState('qb-core') == 'started' then
        local qb = exports['qb-core']:GetCoreObject()
        return {
            get = qb.Functions.GetPlayer, jobs = qb.Shared.Jobs,
            job = function(_, player, name, level) return player.Functions.SetJob(name, level) end,
            duty = function(_, player, value) player.Functions.SetJobDuty(value) end,
            meta = function(_, player, key, value) player.Functions.SetMetaData(key, value) end,
            save = function(_, player) player.Functions.Save() end
        }
    end
end

local function sameCharacter(core, src, cid)
    local player = core.get(src)
    local data = player and player.PlayerData
    if not data or data.citizenid ~= cid or tonumber(data.source) ~= src then return end
    return player, data
end

local function gradeOf(job)
    return tonumber(type(job.grade)=='table' and job.grade.level or job.grade)
end

local function sign(value)
    local raw = tostring(value or ''):upper()
    if raw == 'NO CALLSIGN' or raw == 'N/A' then return '' end
    return raw:match('^PD%-?(%d%d%d)$') or raw
end

local function apply(core, src, row, started)
    local cid, badge = row.citizenid, tonumber(row.badge)
    local fire = row.grade == nil
    local job = fire and 'unemployed' or 'police'
    local grade = fire and 0 or tonumber(row.grade)
    local call = fire and 'NO CALLSIGN' or row.callsign
    if (fire and row.callsign ~= nil) or (not fire and not tostring(call):match('^%d%d%d$'))
        or not badge or badge <= 0 or badge % 1 ~= 0 or not grade or grade < 0 or grade % 1 ~= 0 then
        return 'invalid'
    end
    local definition = core.jobs[job]
    if not definition or not (definition.grades[grade] or definition.grades[tostring(grade)]) then return 'grade' end
    local args = {cid, row.revision, row.web_version}
    if not MySQL.scalar.await(validate,args) then return 'changed' end
    local player, data = sameCharacter(core, src, cid)
    if not player then return 'offline' end
    local current, meta = data.job or {}, data.metadata or {}
    if meta.lsrPdBadge and tonumber(meta.lsrPdBadge) ~= badge then return 'badge' end
    local function target(d)
        return d and d.job and d.job.name == job and gradeOf(d.job) == grade
    end
    local function complete(d)
        return target(d) and d.metadata and d.metadata.callsign == call and tonumber(d.metadata.lsrPdBadge) == badge
    end
    if not complete(data) then
        -- A fresh process must never replay a queued promotion from before it
        -- started. A new login already loaded the intended saved values.
        if tonumber(row.changed) <= started then return 'stale' end
        local previous = tonumber(row.previous_grade)
        if previous then
            if current.name ~= 'police' or gradeOf(current) ~= previous or not row.previous_callsign
                or sign(meta.callsign) ~= sign(row.previous_callsign) then return 'conflict' end
        elseif fire or current.name ~= 'unemployed' or gradeOf(current) ~= 0 or sign(meta.callsign) ~= '' then
            return 'conflict'
        end
        -- QBX may retain secondary jobs. Never replace a separate police
        -- membership or change an unrelated primary job.
        if data.jobs and data.jobs.police ~= nil and current.name ~= 'police' then return 'multi' end
        if not target(data) then
            local duty = previous ~= nil and current.onduty == true
            if core.job(src, player, job, grade) == false then return 'set_job' end
            player, data = sameCharacter(core, src, cid)
            if not target(data) then return 'switched' end
            if not fire and data.job.onduty ~= duty then core.duty(src,player,duty) end
        end
        for _, item in ipairs({{'callsign',call},{'lsrPdBadge',badge}}) do
            player, data = sameCharacter(core, src, cid)
            if not target(data) then return 'switched' end
            core.meta(src,player,item[1],item[2])
        end
        player, data = sameCharacter(core, src, cid)
        if not complete(data) then return 'metadata' end
        core.save(src, player)
        Wait(500)
        player, data = sameCharacter(core, src, cid)
        if not complete(data) then return 'switched' end
    end
    if MySQL.update.await(confirm,args) ~= 1 then return 'changed' end
    return 'applied'
end

local function cycle(started)
    local core = framework()
    if not core then return 'framework' end
    local ids, sources = {}, {}
    for _, id in ipairs(GetPlayers()) do
        local src = tonumber(id)
        local player = src and core.get(src)
        local cid = player and player.PlayerData and player.PlayerData.citizenid
        if type(cid)=='string' and cid ~= '' and #cid <= 50 then
            if sources[cid] == nil then
                ids[#ids+1], sources[cid] = cid, src
            else
                sources[cid] = false
            end
        end
    end
    if #ids == 0 then return end
    local sql = lookup .. ' AND l.citizenid IN (' .. ('?,'):rep(#ids):sub(1,-2) .. ')'
    local rows = MySQL.query.await(sql, ids)
    local issue
    for _, row in ipairs(rows) do
        local src = sources[row.citizenid]
        if src then
            local ok, result = pcall(apply, core, src, row, started)
            if not ok then issue = 'framework or database'
            elseif result ~= 'applied' and result ~= 'offline' then issue = result end
        end
    end
    return issue
end

CreateThread(function()
    local started, lastIssue
    while true do
        local ok, issue = pcall(function()
            started = started or tonumber(MySQL.scalar.await('SELECT UNIX_TIMESTAMP()'))
            if not started then return 'clock' end
            return cycle(started)
        end)
        if not ok then issue = 'database or framework' end
        if issue and issue ~= lastIssue then print('[lsr-pd-live] Change deferred: ' .. issue) end
        lastIssue = issue
        Wait(ok and 3000 or 15000)
    end
end)
