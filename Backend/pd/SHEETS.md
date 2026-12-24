# Police roster connection

Set `PD_SHEETS_WORKBOOK_ID` to the ID between `/d/` and `/edit` in the roster URL. Use `PD_SOP_DOCUMENT_ID` for the optional SOP link shown only to authorized managers. Keep both in the backend environment. No credentials belong in the browser, repository, event payloads or logs.

## Setup

1. Enable Google Sheets API in the intended Google Cloud project. Create a dedicated service account and share only the roster with its service account email as Editor. It needs permission to edit the assignment cells, append history, and create a hidden receipt tab.
2. Restrict link sharing. The roster contains Discord identifiers and dismissal reasons. The website's PD role check cannot restrict a separate public Sheet.
3. Set exactly one backend secret. Prefer `PD_SHEETS_CREDENTIALS_FILE` pointing to a private service account JSON file outside the repository. Alternatively set `PD_SHEETS_CREDENTIALS_JSON` to the entire JSON secret. Restart the backend after changing or rotating credentials.
4. Keep one dispatch worker active for this workbook. Protect the managed ranges from other writers and avoid concurrent manual edits. Reserve direct owner edits for maintenance while dispatch is paused. A [Sheets batch](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/batchUpdate) commits its requests atomically, but another editor can still change a cell between the preceding read and that commit.
5. Verify a read first. Run the following from `Backend` with the secret already available to the process. It prints counts only. Configuration detection checks secret structure. A successful read verifies read access. The first authorized personnel change verifies write access.

```sh
node -e "require('./pd/sheets').readRoster().then(rows => console.log(rows.length, 'positions,', rows.historyBadges.length, 'historical badges')).catch(e => { console.error(e.code); process.exitCode = 1 })"
```

## Mappings

The connector uses [filtered grid reads](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/getByDataFilter), verifies tab IDs, titles and column labels, and derives positions from rows under the rank headers. Rows use the numbers printed in Sheets. Repeated headers and section labels do not count as positions.

| Tab | Rank | Callsign | IC name | Sex | Badge | Discord ID | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| SASP | B | D | C | H | I | G | E |
| LSPD | B | D | F | E | H | I | J |
| BCSO | B | D | F | E | H | I | J |

- The SASP Deputy Commissioner at row 9 can use 101 if D9 is empty and no other department D cell already uses it. The first event using that slot records 101 in D9 in the same batch. Reading alone never changes the Sheet.
- Assignment updates only the officer fields. Rank and callsign stay in place upon transfer or dismissal. The source position becomes vacant. Existing formatting, validations, merged cells and unit columns are left in place. Formula-backed, incomplete, ambiguous, suspended or annotated positions require manual review.
- A link replaces a confirmed legacy text handle or empty Discord cell with the verified Discord ID, or retains the same numeric ID. The game citizen ID stays out of the workbook.
- Strikes are stored as a count in the officer name cell's note. A transfer moves that count. Private disciplinary notes stay out of the workbook.
- A dismissal appends IC name, badge, Discord ID, reason, `FIRED`, UTC date and accepting manager Discord ID to B–H of `FIRE / RESIGN / REINSTATE`. The connector leaves prefilled rows and reinstatement fields intact. Historical badges in C are also reserved during badge allocation. For a rehire the same officer may retain their own badge.

## Delivery and recovery

Each write reads the current rows and checks the expected source identity, status, rank, callsign, destination vacancy and badge ownership. The first write creates a hidden `LSR PD Sync` tab with event IDs and fingerprints only. Keep that tab intact. Its receipt is committed in the same batch as roster and history changes, followed by a verification read. A retry using the same event ID and payload checks the receipt before writing. It cannot replay an old appointment over a newer transfer or dismissal.

If `PD_SHEET_CONFLICT` appears, compare the affected row and history against the pending change. Pause dispatch while resolving any conflicting edits. Retry the original event after reconciling the sheet. For `PD_SHEET_UNAVAILABLE`, verify API access, permissions, and rate limits before retrying. A missing network acknowledgment does not prove the write failed. Do not delete receipts or create a replacement event to retry a delivery.

Run the offline adapter tests from `Backend` with `node --test test/pd-sheets.test.js`. They inject a simulated Sheets transport and use synthetic identities.
