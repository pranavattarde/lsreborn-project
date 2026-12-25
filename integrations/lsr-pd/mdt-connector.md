# Game-host MDT connector

Run **one** connector on the MySQL host. The connector polls the live LSReborn backend over outbound HTTPS and calls the [MDT router](../../Backend/pd/mdt/index.js) on an ephemeral, authenticated loopback port. MySQL, the local port and database credentials stay on the game host. The website receives the requested MDT results. This process handles MDT requests only. The FiveM resource handles personnel changes and roster snapshots separately.

## Standalone Node 22 setup

1. Use Node 22.13 or newer. Keep this file layout with the matching Backend package files and the `Backend/pd/mdt` source. Run `npm ci --prefix Backend --omit=dev` from the repository root to install the locked dependencies.
2. Configure the game-host service with the server-only settings below. Use a secret manager or a private environment file outside the checkout. Keep all values out of client resources, source control and logs.
3. With the matching bridge enabled on the website, start `node integrations/lsr-pd/mdt-connector.cjs` from the root. The destination is fixed to `https://lsreborn-backend.onrender.com/api/pd/bridge/mdt/`. The connector follows no redirects. Do not run it alongside the embedded FiveM connector.
4. Verify the website can read MDT records for a mapped, active police character and refuses unmapped accounts. Verify the schema and test writes on isolated staging data before opting into writes. Restart after changing any setting.

| Setting | Game-host value |
| --- | --- |
| `PD_BRIDGE_SECRET` | Same server-only bearer key as the backend. Generate at least 32 random bytes and use a printable encoding without whitespace. |
| `PD_MDT_ACTORS_JSON` | JSON object mapping each approved manager's Discord ID string to one unique, verified citizen ID string. |
| `PD_MDT_JOBS_JSON` | JSON array of exact approved active police job names. The router checks the current character job on each request. |
| `PD_MDT_WRITES` | Read-only by default. Only the literal string `true` enables eligible create and edit operations. |
| `PD_MDT_DB_HOST`, `PD_MDT_DB_PORT` | Use `127.0.0.1`, `::1` or `localhost` (mapped to IPv4 loopback). The port defaults to 3306. |
| `PD_MDT_DB_USER`, `PD_MDT_DB_PASSWORD`, `PD_MDT_DB_NAME` | Dedicated non-root MySQL account and game schema. See the [table grants](README.md#2-connect-the-mdt). |
| `PD_MDT_DB_SERVER_PUBLIC_KEY` | Optional pinned MySQL authentication public key if the local server requires it. |
| `PD_MDT_CONNECTION_FILE` | Optional private file replacing the five host, port, user, password and database settings. Supply one semicolon-separated connection value or a single quoted `set mysql_connection_string` directive. |

The file parser recognizes server or host, port, database, user ID or user, password and optional UTF-8 charset `utf8mb4`. Duplicate keys, extra options and multi-line configurations are rejected. Use separate environment settings if the password contains semicolons or significant leading or trailing whitespace. Do not point this option at a complete server configuration.

## Embedded use

The server-only wrapper can call `await startConnector(env)` and call the returned async stop function on shutdown. An explicitly approved alternative is to pass `{ connectionString }` as the second argument with `env.LSR_USE_SERVER_DB === '1'`. This opts into the existing server's semicolon-formatted local game account, including any elevated privileges it already has. Prefer the dedicated account. Never replicate the convar, copy its value to the website or log it.

## Delivery and checks

The connector polls about once per second, handles one job at a time and waits five seconds after bridge errors. Keep both server clocks synchronized. It skips expired jobs and remembers the last 1,024 attempted IDs in memory. A late result (HTTP 410) or a lost response may follow a committed write. Refresh the record and check the game audit log before submitting again. There is no automatic write retry. Stopping the connector leaves existing records intact.

Run `node --test integrations/lsr-pd/test/mdt-connector.test.cjs` for loopback tests with a simulated bridge and game database. A passing test does not verify the live backend, database schema or FiveM runtime.
