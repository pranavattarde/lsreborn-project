-- Server only. Transcribe exact approved department and rank labels and
-- their existing framework job names and numeric grade levels here.
-- No default grants, no client-side events and no key in this file.
LsrPd = {
    enabled = false,
    -- Use only confirmed manager Discord IDs and their exact in-game citizen IDs.
    managers = {
        -- ["DISCORD_USER_ID"] = "CITIZEN_ID",
    },
    mdtWrites = false,
    departments = {
        -- Replace empty jobs and false with verified server codes and numeric grades.
        SASP = { job = "", grades = {
            ["SASP Commissioner"] = false,
            ["Deputy Commissioner"] = false,
            ["Trooper"] = false,
        } },
        LSPD = { job = "", grades = {
            ["Chief of LSPD"] = false,
            ["Assistant Chief of LSPD"] = false,
            ["Deputy Chief of LSPD"] = false,
            ["Commander"] = false,
            ["Captain"] = false,
            ["Lieutenant"] = false,
            ["Head Sergeant"] = false,
            ["Sergeant"] = false,
            ["Corporal"] = false,
            ["Senior Officer"] = false,
            ["Officer"] = false,
        } },
        BCSO = { job = "", grades = {
            ["Sheriff"] = false,
            ["Under Sheriff"] = false,
            ["Deputy Under Sheriff"] = false,
            ["Sheriff Commander"] = false,
            ["Colonel"] = false,
            ["Major"] = false,
            ["Head Sergeant"] = false,
            ["Sergeant"] = false,
            ["Corporal"] = false,
            ["Senior Deputy"] = false,
            ["Deputy"] = false,
        } },
    },
    -- Never replace an unrelated active job unintentionally.
    replaceable = { unemployed = true }
}

-- Pass only police job names and server-side actor mappings to the MDT worker.
-- Neither player identifiers nor connection details are replicated to clients.
if LsrPd.enabled and GetConvarInt('lsr_pd_managed',0)==1 then
    local jobs, seen = {}, {}
    for _, dept in pairs(LsrPd.departments) do
        if dept.job ~= '' and not seen[dept.job] then
            jobs[#jobs+1] = dept.job
            seen[dept.job] = true
        end
    end
    SetConvar('lsr_pd_mdt_jobs', json.encode(jobs))
    SetConvar('lsr_pd_mdt_actors', json.encode(LsrPd.managers))
    SetConvar('lsr_pd_mdt_writes', LsrPd.mdtWrites and 'true' or 'false')
    SetConvar('lsr_pd_mdt_enabled', '1')
else
    SetConvar('lsr_pd_mdt_enabled', '0')
end
