# LSR Government | Police Department

Government is a separate Discord bot identity. It runs as a REST worker in the website backend and stores its own delivery records in the website database. Managers take action through the PD portal. The bot needs no public webhook endpoint, slash command registration, voice connection or additional hosting.

**Website testing** stays inside the website database. Leave `PD_WORKSPACE=website` and `LSR_GOV_ENABLED=false`. Managers can inspect message previews without a token. Changing modes does not copy or broadcast test records. The existing main LSReborn bot continues to handle its regular community workflows separately.

## The Government server owner

1. Create **LSR Government** at the [Discord Developer Portal](https://discord.com/developers/applications). Add the bot to the Government server using [guild installation](https://docs.discord.com/developers/quick-start/getting-started). Use the bot scope. Do not reuse the main website bot or grant Administrator.
2. Grant View Channel, Send Messages, Embed Links, Manage Roles and Manage Nicknames. Allow the first three only where the bot posts. Place its role above the PD roles and officers it manages. See [Discord role hierarchy](https://docs.discord.com/developers/topics/permissions#permission-hierarchy) and [guild member operations](https://docs.discord.com/developers/resources/guild#modify-guild-member).
3. Supply the bot user ID, Government guild ID, three channel IDs and role IDs to the website operator. **Set the bot token in the backend secret manager only.** Never paste the token into chat, client code, a spreadsheet or Git.
4. Keep command permissions separate from automatic rank assignments. Create a general PD officer role, a role per department and a unique role per listed department/rank combination. The bot never grants a management role, a Discord-managed integration role or roles with administrative permissions. Grant command access manually to the people you trust.
5. Configure three ordinary text channels. Explicitly deny View Channel to `@everyone` on all three. Permit the bot and trusted command roles. Permit the general PD role on onboarding alone. The bot refuses extra View Channel grants, including grants to individual users. Review existing guild administrators since Discord lets them see private channels. Do not grant command access to a rank role.

| Destination | Who should read it | What appears |
| --- | --- | --- |
| Onboarding | Active PD | Confirmed appointment, department, rank, callsign and badge |
| Management | PD command | Interview reminders, roster and onboarding updates, discipline, leave, promotions, transfers, appeals, inactivity and failed deliveries |
| Audit | PD command | Changes, officer references, duty updates and manager references |
| Officer DM | The affected Government member | Strike updates and request outcomes, without reasons or appeal text |

## Backend configuration

Use string IDs everywhere. Replace every placeholder before enabling a live installation. The [rank template](roles.example.json) contains every roster rank. The same name in two departments needs different role IDs. Assignments missing a role mapping are held for review.

```dotenv
PD_WORKSPACE=website
LSR_GOV_ENABLED=false
LSR_GOV_BOT_ID=
LSR_GOV_BOT_TOKEN=
LSR_GOV_GUILD_ID=
LSR_GOV_REMINDER_MINUTES=15
LSR_GOV_CHANNELS_JSON={"onboarding":"<id>","management":"<id>","audit":"<id>"}
LSR_GOV_ROLES_JSON={"management":["<id>"],"officer":"<id>","departments":{"LSPD":"<id>"},"ranks":{"LSPD":{"Officer":"<id>","Corporal":"<id>"}}}
```

Only after reviewing the main game integration, validating all roles and testing on separate staging services should the operator set `PD_WORKSPACE=live`, set `LSR_GOV_ENABLED=true` and restart. The Government guild and token must differ from those used by the community bot. The worker verifies bot identity, channel guild and visibility before posting. Configuration status alone does not verify Discord access. Changing the bot or guild isolates outstanding work for the old identity.

## What to test

- Approve a new PD interview with a future IST time. Command should receive one reminder at the configured lead time. An earlier confirmed outcome cancels the reminder. Pre-existing approvals are not backfilled.
- Once FiveM acknowledges the appointment, verify that the officer receives their three roles and a nickname formatted as `[270] Character Name`. Confirm unrelated roles survive. Onboarding follows successful role synchronization. Transfers reconcile the same roles. A missing Government member retries for approximately one day.
- Issue a strike, review an appeal, process leave and record duty. Check command and audit notices and the affected officer's DM. If DMs are closed, handle the private notice manually. No reasons, application answers or game character IDs are sent.
- Dismiss the officer. Managed roles are removed without waiting for FiveM login. A saved previous nickname is restored only if the current nickname still matches the bot's last assignment. Unrelated roles stay intact. Verify revocation in Government if the bot cannot reach Discord.

## Delivery checks

Each event is stored with its assignments in SQL and processed by one leased worker per bot and guild. An unavailable dependency stays pending. A permission error or missing mapping blocks the job. Correct it and retry the original blocked delivery. Review **unconfirmed** posts directly in Discord before any manual action. [Message nonces](https://docs.discord.com/developers/resources/message#create-message) only cover a short interval. The worker respects [Discord retry delays](https://docs.discord.com/developers/topics/rate-limits#exceeding-a-rate-limit). If the command channel itself is inaccessible, review delivery history on the site.

Run `node --test test/government.test.js` from Backend. The optional integration test requires a fresh disposable loopback database named `lsr_pd_test`, `LSR_GOV_TEST_PORT`, `LSR_PD_TEST_ENGINE` (mysql or postgres), `LSR_PD_TEST_USER` and `LSR_PD_TEST_PASSWORD`. The test intercepts all Discord requests.
