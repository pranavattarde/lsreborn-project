# LSReborn PD live jobs

This optional server resource applies saved website job changes to characters who are already online. Offline characters load the database values when they next join. The website handles the reverse sync from saved game records.

## Installation

1. Confirm the website connector installed `lsr_pd_job_links` in the same database that FiveM uses. This resource expects LSReborn’s `players` and `save_jobs` tables.
2. Copy this folder to `resources/[local]/lsr-pd-live`. Only `fxmanifest.lua` and `server.lua` are required.
3. In `server.cfg`, put `ensure lsr-pd-live` after `oxmysql`, the active framework (`qb-core` or `qbx_core`) and the job manager. Use the existing database connection. No website credentials are needed.
4. To start without a restart, run `refresh` followed by `ensure lsr-pd-live` in the FiveM server console. Run only this receiver for website job changes. Leave the legacy `lsr-pd` bridge disabled.

The resource needs read access to character IDs, job data and metadata in `players`, police memberships in `save_jobs`, and pending rows in `lsr_pd_job_links`. It only writes acknowledgement fields in the link table directly. Job changes go through the framework.

## Verification

Use a staging character or an approved personnel change. Confirm the intended character is online, then check the current job, grade, callsign and permanent badge after the next three-second poll. A new appointment starts off duty. A promotion preserves the current duty state. A dismissal sets the character to unemployed, clears the callsign and retains the badge. The hook confirms matching saved data and marks the current web version as applied. Your job manager must preserve other jobs when it receives the framework job-change event.

The receiver skips unrelated jobs, character switches, stale versions, invalid grades and mismatched previous assignments. It does not replay changes predating startup against a different active state. Changes older than 90 seconds are left for review or character reload. If a change is deferred, check the server console for `[lsr-pd-live]`, compare the saved character and job rows with the active character and check the website roster before trying again. Avoid editing the acknowledgement counters by hand.

For the local, offline QB-Core and QBX tests, run `lua test/hook.lua` from this folder with Lua 5.4.
