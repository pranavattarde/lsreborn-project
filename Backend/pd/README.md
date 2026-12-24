# LSReborn police workspace

Open [/pd](https://lsreborn.in/pd) with the main community's PD management role. An administrator without this role cannot edit the roster. Writes recheck Discord membership and require the current workspace. Reload the portal after switching modes.

## Website testing

Use `PD_WORKSPACE=website`. This is the default. All managers use the same website database. Test MDT records, assignments, results, requests, shifts and preview messages persist across sessions in separate tables. Changes are never replayed against Discord, FiveM or the live roster.

1. Open Management, choose New test candidate, enter a character name and create the candidate. Leave Discord ID blank to generate a test identity. Appoint or decline the candidate. Approved real applications are also visible for practice. The regular application approval flow can still send a real interview invitation.
2. Open Roster and choose a department. Assign officer fills an open position. Edit officer corrects details or moves a linked officer to another available position. Confirm incomplete imported rows before assigning them. An existing badge follows the officer through transfer, termination and rehire. New badges begin at 1015. Another manager must change your own record.
3. Manage training, FTD, command, vehicle permissions, service history, specialist units and uniforms through the roster tabs. Export the private workbook snapshot from Roster. It includes sensitive personnel information. It does not include the MDT, audit log or every database table.
4. Use Operations to record shifts, file and review requests, check inactivity and inspect message previews. Review strikes or terminate service in Management. A third strike does not automatically terminate an officer.

## Switching to live operation

- Back up the website database. Keep the original, reviewed source snapshot private. Do not initialize live records from a test export. Test identity links and simulated badge assignments belong only to the website workspace.
- With the target database environment set in a trusted backend shell, set `PD_WORKSPACE=live` for the import process only. From Backend run `node pd/book.js /private/approved-roster.json`. It accepts the ten-tab JSON array or an object containing `tabs`. The optional `--open-lspd` clears LSPD assignment fields in the incoming copy before initialization. The command rejects an initialized workbook. It does not reset an existing database. For recovery use a full database backup including badge ownership, job state and decisions.
- Reconcile all occupied badges and historical reservations before enabling writes. Verify the snapshot against the game roster. Configure the [FiveM bridge and live MDT](../../integrations/lsr-pd/README.md), the main LSReborn bot's interview and response channels, and [LSR Government](../government/README.md). Configure [private Google backup](SHEETS.md) separately if desired.
- After testing in staging, switch the service to `PD_WORKSPACE=live` and restart. Confirm role checks, game acknowledgement, delivery history and backup revisions. Only live decisions queue external changes. Return to website mode to isolate new tests. Already delivered external actions are not reversed.
