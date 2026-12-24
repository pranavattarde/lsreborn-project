# Optional Google Sheets backup for PD

The website database is the source of truth. Managers can record interview results, assign ranks and badges, and update the ten workbook tabs without a Google connection. The connector copies the latest imported live workbook to Google every five minutes when its version has changed. It never reads backup data into the website on startup.

## Configure a private destination

1. Keep `PD_WORKSPACE=website` and `PD_BACKUP_ENABLED=false` during website testing. The test copy cannot reach the live backup worker.
2. Create a new private Google spreadsheet for backups. The data includes Discord identifiers and dismissal records. Limit access to the intended managers and a dedicated Google service account with Editor access. The original workbook can remain read-only. Never use a publicly shared file for backups.
3. Enable Google Sheets API in the service account's project. In the backend, set `PD_SHEETS_WORKBOOK_ID` to the ID between `/d/` and `/edit` in the **destination** URL. Use exactly one of `PD_SHEETS_CREDENTIALS_FILE` (private service account JSON path outside the repository) or `PD_SHEETS_CREDENTIALS_JSON` (the entire JSON in the server secret store). Never expose credentials in the browser, Git or application logs. The optional SOP link uses the separate `PD_SOP_DOCUMENT_ID`.
4. Once the live workbook has been imported and reviewed, enable `PD_WORKSPACE=live` and `PD_BACKUP_ENABLED=true` on a single backend worker and restart. Turning on live mode also affects other integrations. Check their settings before making this change. Keep other workers' backup setting disabled. The worker checks the workbook on startup and every five minutes. Google applies a [batch atomically](https://developers.google.com/workspace/sheets/api/limits), though the preceding read cannot prevent another editor changing a cell during delivery.
5. Confirm the dashboard's verified backup version and timestamp. Check that the new tabs appear and that the original worksheets remain untouched. The website records a failed attempt and retries the latest unsaved version on the next pass. A temporary Google outage never blocks website changes.

## Layout and safeguards

Only the ten tabs below are managed, each with the prefix `LSR PD Backup - `. A new destination receives dedicated tabs automatically. Do not manually create, rename or repurpose them.

| Backup tab suffix | Google sheet ID |
| --- | --- |
| SASP | 1649000101 |
| LSPD | 1649000102 |
| BCSO | 1649000103 |
| Training Sheet | 1649000104 |
| FTD | 1649000105 |
| Chain of Command | 1649000106 |
| VEHICLE AUTHORIZATION | 1649000107 |
| `FIRE  RESIGN  REINSTATE` | 1649000108 |
| HEATMPUASD | 1649000109 |
| Uniform | 1649000110 |

Row 1 contains an ownership marker, source tab name, website workbook version and content fingerprint in columns A through D. Every source value appears in the original column **one row lower**. For example, SASP D9 becomes D10 in its backup. Values are literal strings, including long Discord IDs, leading zeros, flags and formula-like input. Formatting, formulas, comments, images and validation rules are outside this backup. The snapshot covers the ten workbook tabs only. Back up the website database independently to retain badge ownership, audit logs, MDT, jobs, shifts, requests and other records.

[Filtered reads](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/getByDataFilter) verify existing backup tabs before writing. A sheet ID or title collision, damaged ownership marker, newer version, or conflicting data at the same version stops the whole update. [Range writes](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request#UpdateCellsRequest) clear stale values within backup tabs when an officer is removed. The worker reads back and verifies the resulting cells. If Google accepted the write but the response was lost, the next run recognizes the verified version and avoids rewriting it.

When a conflict occurs, pause backups and inspect the dedicated destination. Preserve any unexpectedly edited tabs separately. Resolve the conflict only after comparing the destination with the current website data. Never rename original tabs to impersonate backup tabs. For recovery, work from an exported copy, exclude the metadata row and review identifiers and counts before any manual restore.

## Offline checks

Run `node --test test/pd-backup.test.js test/pd-sheets.test.js` from Backend. The tests simulate the Sheets transport. The older per-event adapter is available to injected regression tests only. The live module does not export its original-tab writer.
