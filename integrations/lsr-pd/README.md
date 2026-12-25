# Connect the PD portal to ps-mdt 3.1.3

The prebuilt outbound resource works with local MySQL on a separate host. Follow [the server installation checklist](INSTALL.md) for that setup. The direct database option below remains available to operators with private networking.

The website uses two independent connections. The MDT reads and writes the same MySQL or MariaDB tables as ps-mdt. The game server pulls personnel changes over HTTPS so the running QB framework controls jobs, metadata and save timing. Both integrations are disabled until configured. Start with a staging copy of the game database, matching game resources and a separate PD test environment.

## 1. Check the installed server

The supplied archive includes Lua and Svelte source, but lacks the SQL migrations, `config.lua`, `web/package.json` and `web/dist` required for an installation. Keep the existing installation. Obtain a complete trusted checkout matching the installed version with its known build toolchain. Do not run dependencies from the uploaded archive. Confirm the following with the game operator.

- The actual framework, active police job names, matching numeric grade levels, and ps-mdt police job configuration. Standard single-job QBCore and Qbox are implemented. The receiver blocks ps-multijob and characters with an additional police job pending an installation-specific reconciliation policy.
- The live schema without player data, including InnoDB support, unique callsigns, unique citizen IDs, nullable released fields and column sizes. The integration reads `players` and `player_vehicles`. The game writes `players` through the framework. The game-side profile needs `mdt_profiles(citizenid, fullname, callsign, badge_number, rank, department)`. Ensure the unassigned callsign, rank and department can be NULL. Cross-check existing badges and callsigns before connecting. A pre-1015 badge is accepted only for an officer who already has that badge in their game profile.
- A verified Discord ID and exact in-game citizen ID for every web manager. Each manager maps to one unique character. Keep credentials and generated bridge keys in server configuration only. A PD management role is also required on the website. Revoke the mapping when a manager leaves.
- The [website roster and optional backup](../../Backend/pd/README.md). Reconcile legacy officers before enabling new appointments. The game receives no application answers, interview reasoning or staff notes.

## 2. Connect the MDT

Configure **only the backend**. Use a separate least-privilege game database account through a private connection. Do not expose MySQL to the public internet. Avoid reusing the web application database user.

| Setting | Value |
| --- | --- |
| `PD_MDT_DB_HOST`, `PD_MDT_DB_PORT` | Verified MySQL hostname and TLS port. Defaults to 3306. |
| `PD_MDT_DB_USER`, `PD_MDT_DB_PASSWORD`, `PD_MDT_DB_NAME` | Dedicated credentials and existing game schema |
| `PD_MDT_DB_CA` | Trusted PEM certificate chain for a private CA, with actual line breaks or escaped newlines. Publicly trusted certificates can use system trust. |
| `PD_MDT_DB_SOCKET` | Optional absolute Unix socket path in place of host and port |
| `PD_MDT_DB_LOCAL` | Only set to `true` for a local loopback server or a managed private tunnel ending on loopback. Network hosts require verified TLS. |
| `PD_MDT_DB_SERVER_PUBLIC_KEY` | Pinned MySQL authentication public PEM if required on the local connection |
| `PD_MDT_ACTORS_JSON` | JSON object mapping Discord ID strings to exact verified citizen ID strings |
| `PD_MDT_JOBS_JSON` | JSON array of trusted active police job names, matching `players.job.name` |
| `PD_MDT_WRITES` | Keep false during initial schema validation. Set to `true` only after write tests pass on staging. |

Grant SELECT on the following tables, restricted to the required columns where supported. The SQL projections in [catalog.js](../../Backend/pd/mdt/catalog.js) and [store.js](../../Backend/pd/mdt/store.js) show the precise fields. The service never creates or migrates game tables.

- `players`, `player_vehicles`, `mdt_profiles`, `mdt_tags`, `mdt_reports`, `mdt_reports_restrictions`, `mdt_reports_tags`, `mdt_reports_involved`, `mdt_reports_charges`, `mdt_report_vehicles`, `mdt_reports_evidence`, `mdt_reports_warrants`
- `mdt_cases`, `mdt_case_officers`, `mdt_case_notes`, `mdt_evidence_items`, `mdt_evidence_custody`, `mdt_bolos`, `mdt_weapons`, `mdt_penal_codes`, `mdt_bulletins`, `mdt_sop_sections`, `mdt_sop_categories`

For write mode, grant INSERT and UPDATE on `mdt_reports`, `mdt_cases`, `mdt_bolos`, `mdt_evidence_items`, `mdt_bulletins` and `mdt_profiles` only for the fields written by store.js. Grant INSERT on `mdt_reports_restrictions`, `mdt_reports_tags`, `mdt_evidence_custody` and `mdt_audit_logs`. Grant UPDATE of `player_vehicles.mdt_vehicle_information`. No web account needs DELETE, DDL or permission to change player jobs. MySQL versions before 8.0.22 may impose additional locking-read requirements. Check the installed engine before enabling writes.

### What syncs

The eleven searchable modules use live game records. Reports, cases, BOLOs, evidence and dashboard bulletins support creation and editing. Report addenda preserve the author, linked data and native rich text. The web editor refuses unsupported Yjs data. New reports require an installed police or shared report tag. Citizen and vehicle edits are limited to notes. Active warrants, penal codes, weapons and department SOPs are read-only. Native dispatch, cameras, live collaboration, fines, warrants, custody transfers and sentencing stay inside FiveM. The web service does not assume full NUI permissions or impersonate a connected officer.

A write succeeds only after its audit record and database transaction commit. A stale browser edit returns 409. Refresh before retrying, especially if a connection was lost during creation. The game sees committed MDT changes when it next fetches the record. Existing open native editors and cached dashboard cards may need reopening or a refresh. Avoid editing the same record simultaneously in an unversioned in-game client.

## 3. Install the personnel receiver

1. On a clean staging checkout, run `node integrations/lsr-pd/patch-ps-mdt.cjs /path/to/ps-mdt`. The default is a dry run. Review the expected version and affected paths. Run again with `--apply` to create adjacent backups and patch the source. Rebuild the Svelte UI in the complete trusted game checkout, using its existing lockfile and standard build workflow. Review the diff before deploying the patched resource. The patch displays independent permanent badge numbers, department, rank and management-only strikes. While managed, the native PD roster write callbacks direct staff to the website to avoid conflicting assignments.
2. Install this directory as a separate FiveM resource named `lsr-pd`. Use the built folder containing `fxmanifest.lua`, `mapping.lua`, `server.lua`, `snapshot.lua` and `mdt.js`. Fill `mapping.lua` with the exact department/rank labels from the website and the matching job names and numeric grade levels from your installed framework. Never infer a grade from a callsign or row. Set `LsrPd.enabled` to true after validation. Keep the default replacement list unless management explicitly approves additional jobs.
3. Generate a random secret of at least 32 bytes with a secrets manager. Set backend `PD_BRIDGE_SECRET` to its encoded value. Configure the matching server-only convars below. Use `set`, never the replicated `setr` or public `sets`. The endpoint must be the **direct HTTPS API origin**. The current static site redirects API requests, and the receiver does not follow redirects with its bearer token.

```cfg
set lsr_pd_api "https://lsreborn-backend.onrender.com/api/pd/bridge"
set lsr_pd_bridge_secret "<same server-only value as PD_BRIDGE_SECRET>"
set lsr_pd_managed 1
ensure ps-mdt
ensure lsr-pd
```

4. Start one receiver per game database after the framework, oxmysql and ps-mdt. The receiver polls every five seconds, with a longer wait after network failures. It checks the character's exact citizen ID and connected Discord identifier before applying any job change. Both on-duty and off-duty officers must be online as the intended character. If Discord identity is unavailable, resolve the link and retry in Management. Offline appointments and terminations remain pending until the character connects. A queued termination is **not** immediate revocation of offline game permissions.
5. Confirm one staging appointment, transfer, strike and termination. Verify the active framework job, persisted `players.job`, metadata `callsign`, `lsrPdBadge`, `lsrPdRank`, `lsrPdDepartment`, `lsrPdStrikes`, the matching MDT profile, refreshed in-game roster, website roster and delivery status. A lost acknowledgement reuses a resource receipt. Back up the resource KVP state with the game. A framework save and profile write cannot share one SQL transaction. If a delivery blocks after a partial save, reconcile both records before retrying. Do not create another appointment.
6. For rollback, stop the receiver, pause new personnel operations, restore the reviewed pre-patch ps-mdt source and matching UI build, then reconcile pending deliveries with saved records. Preserve the portal's permanent badge history.

Framework references include [QBCore player data](https://docs.qbcore.org/qbcore-documentation/qb-core/player-data), [Qbox server exports](https://docs.qbox.re/resources/qbx_core/exports/server), [Qbox shared exports](https://docs.qbox.re/resources/qbx_core/exports/shared) and [FiveM HTTP requests](https://docs.fivem.net/docs/scripting-reference/runtimes/lua/functions/PerformHttpRequest/).

## Local verification

- From the repository root, run `node --test Backend/pd/mdt/mdt.test.js`. The optional MySQL exercise requires a dedicated empty loopback database named `lsr_mdt_scratch`, a scratch account named `mdtcheck` with permissions on only that database, and dedicated test variables `LSR_MDT_TEST_PORT` (non-default), `LSR_MDT_TEST_PASSWORD` and optional `LSR_MDT_TEST_PUBLIC_KEY`. It creates and drops its own fixture tables in the empty scratch database. Never supply production credentials.
- In this directory run `lua test/receiver.lua` with Lua 5.4. It simulates both framework APIs, checks duplicate delivery and conflicts, and performs no network calls. A live FiveM staging test remains necessary.
