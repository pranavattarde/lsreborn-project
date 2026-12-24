-- Server only. Transcribe exact approved department and rank labels and
-- their existing framework job names and numeric grade levels here.
-- No default grants, no client-side events and no key in this file.
LsrPd = {
    enabled = false,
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
