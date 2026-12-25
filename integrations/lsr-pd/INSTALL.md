# LSReborn PD connection

The private release pairs one trusted FiveM host with the website. Install it only on the LSReborn game server. The host initiates HTTPS requests to the website. No inbound MySQL port or password transfer to the website is required.

## Game host

1. Back up the current ps-mdt installation and game database. Confirm a recent server build with Node 22, oxmysql, ps-mdt and QBCore or Qbox. Confirm the installed ps-mdt schema includes the profile, audit, report and tag tables described in README.md. Do not overwrite ps-mdt with the incomplete source archive.
2. Copy the entire `lsr-pd` folder into the server's resources directory. Keep `lsr-pd-private.cfg` next to server.cfg, outside resources. It contains a private pairing key. Never use setr or sets for private settings. Never post this archive publicly.
3. Edit `lsr-pd/mapping.lua`. In managers, pair each website PD manager's Discord user ID with the exact citizen ID of their active police character. For each enabled department enter the actual framework job and an integer grade for each listed rank. Leave unsupported department jobs empty. Match the current server's grades exactly. The same job and grade cannot mean two ranks. Set enabled to true.
4. Review the private configuration. Its explicit lsr_pd_use_server_db setting reads the server's existing local semicolon-format mysql_connection_string. Prefer a dedicated least-privilege connection specified by a server-only lsr_pd_mdt_connection override. Rotate exposed credentials on the game host first. The site does not receive either connection string.
5. Add `exec lsr-pd-private.cfg` to server.cfg after the framework, oxmysql and ps-mdt have started. The private file includes `ensure lsr-pd`. Execute the same exec command in the server console to load it now. This activates personnel sync. Leave mdtWrites off for initial checks.
6. Sign in as a mapped manager. Check /pd#roster for a recent update and /pd#mdt against a known record. Confirm the 95-position layout and existing badge ownership. Invalid or stale snapshots block assignments. After comparing against the game and testing a write in staging, set mdtWrites to true and run `restart lsr-pd` for MDT edits.

## Scope

- A roster snapshot arrives about once per minute. Unverified entries remain reserved. Correct grade conflicts, invalid or duplicate callsigns and badge conflicts at their source. Missing officers are never dismissed merely because they vanished from a snapshot. Use the website for releases. A job change may wait until the player is online with the linked Discord account and character.
- MDT requests run as the linked active police character. The site retains private copies of the roster and individual MDT records opened or saved via the website. These copies do not replace full game database backups. If a save times out, check the current game record before trying again.
- For native roster display changes and conflicting in-game editor restrictions, review the optional patch-ps-mdt.cjs workflow in README.md on a staging checkout. The connector runs separately.
- To suspend the connection, stop lsr-pd and remove the exec directive until ready. To revoke a lost pairing key, override PD_BRIDGE_SECRET on Render with a fresh random secret and replace the server-only value. Rebuild the resource from source with node integrations/lsr-pd/build.cjs after installing the frontend and backend dependencies. The build never generates a credential.
