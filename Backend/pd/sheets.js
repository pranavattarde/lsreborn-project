'use strict';

const { readFileSync } = require('node:fs');
const { createHash, randomInt } = require('node:crypto');
const { JWT } = require('google-auth-library');

const workbook = () => process.env.PD_SHEETS_WORKBOOK_ID?.trim() || '';
const validBook = id => /^[a-zA-Z0-9_-]{16,150}$/.test(id);
const HISTORY = 1323495180;
const LOG = 'LSR PD Sync';
const receiptHeader = ['Event ID', 'Fingerprint'];
const columns = { icName: 5, sex: 4, discordId: 8, badge: 7, status: 9 };
const maps = {
    SASP: { id: 1844339016, icName: 2, sex: 7, discordId: 6, badge: 8, status: 4 },
    LSPD: { id: 102021746, ...columns },
    BCSO: { id: 2037936784, ...columns }
};
const fields = 'sheets(properties(sheetId,title),data(startRow,startColumn,rowData(values(userEnteredValue,formattedValue,note,dataValidation))))';
const clean = x => String(x ?? '').trim();
const normal = x => clean(x).replace(/[^a-z0-9]/gi, '').toUpperCase();
const badgeNumber = x => /^[1-9]\d*$/.test(clean(x)) && Number.isSafeInteger(Number(x)) ? Number(x) : null;
const text = cell => clean(cell?.userEnteredValue?.stringValue ?? cell?.formattedValue ?? cell?.userEnteredValue?.numberValue);
const formula = cell => cell?.userEnteredValue?.formulaValue !== undefined ||
    (cell?.userEnteredValue == null && !!cell?.formattedValue);
const occupied = cell => !!(cell?.userEnteredValue || cell?.formattedValue || cell?.note);
const strikeNote = /^LSR PD strikes: ([0-3])$/;

function error(status, code, message) {
    return Object.assign(new Error(message), { code, status, publicMessage: message });
}
function check(ok, message = 'The roster changed. Review the sheet before retrying.') {
    if (!ok) throw error(409, 'PD_SHEET_CONFLICT', message);
}
function credentials(env) {
    const raw = env.PD_SHEETS_CREDENTIALS_JSON?.trim();
    const file = env.PD_SHEETS_CREDENTIALS_FILE?.trim();
    if (Boolean(raw) === Boolean(file)) return null;
    try {
        const c = JSON.parse(raw || readFileSync(file, 'utf8'));
        if (c.type === 'service_account' && typeof c.client_email === 'string' && c.client_email.endsWith('.gserviceaccount.com') &&
            typeof c.private_key === 'string' && c.private_key.startsWith('-----BEGIN PRIVATE KEY-----')) {
            // Never accept endpoints or credential types from the secret.
            return { email: c.client_email, key: c.private_key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] };
        }
    } catch { /* Never include secrets or file paths in an exception. */ }
    return null;
}
function configured() { return validBook(workbook()) && !!credentials(process.env); }

let signer;
async function google(method, body) {
    const book = workbook();
    if (!validBook(book)) throw error(503, 'PD_SHEET_CONFIG', 'The roster workbook is not configured.');
    if (!signer) {
        const options = credentials(process.env);
        if (!options) throw error(503, 'PD_SHEET_CONFIG', 'The roster service account is not configured.');
        signer = new JWT(options);
    }
    const suffix = method === 'metadata' ? '?fields=sheets(properties(sheetId,title,sheetType,gridProperties(rowCount,columnCount)))' :
        method === 'grid' ? ':getByDataFilter?fields=' + encodeURIComponent(fields) : ':batchUpdate';
    try {
        const { token } = await signer.getAccessToken();
        if (!token) throw new Error();
        const response = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + book + suffix, {
            method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000), redirect: 'error'
        });
        if (!response.ok) {
            await response.body?.cancel();
            throw new Error();
        }
        return await response.json();
    } catch {
        throw error(503, 'PD_SHEET_UNAVAILABLE', 'Google Sheets did not confirm the request. Check service access and retry.');
    }
}

function unpack(sheet, title) {
    check(sheet?.properties?.title?.trim() === title && sheet.data?.length === 1, 'A roster tab is missing or has changed.');
    const [data] = sheet.data;
    check(!data.startRow && !data.startColumn);
    return (data.rowData || []).map(row => row.values || []);
}

function headerMatches(row, spec) {
    return Object.entries(spec).every(([col, value]) => normal(text(row[col])) === normal(value));
}

function parseRoster(tabs) {
    const slots = [], callsigns = new Map();
    for (const department of Object.keys(maps)) {
        const map = maps[department], rows = tabs.get(map.id);
        let foundHeader = false, count = 0;
        for (const [i, cells] of rows.entries()) {
            const rank = text(cells[1]), callsign = text(cells[3]);
            // Check every D cell, even incomplete rows outside the active roster.
            if (/^\d+$/.test(callsign)) {
                const key = String(Number(callsign));
                callsigns.set(key, (callsigns.get(key) || 0) + 1);
            }
            if (normal(rank) === 'RANK') {
                check(headerMatches(cells, {
                    3: 'Callsign', [map.sex]: 'Sex', [map.icName]: 'Name', [map.discordId]: 'Discord ID',
                    [map.badge]: department === 'SASP' ? 'Badge' : 'Badge No',
                    [map.status]: department === 'SASP' ? 'Active' : 'Status'
                }), 'Roster columns changed. Check the department headers.');
                foundHeader = true;
                continue;
            }
            const status = normal(text(cells[map.status]));
            const deputy = department === 'SASP' && i === 8 && rank === 'Deputy Commissioner';
            if (!foundHeader || !rank || (!callsign && !status && !deputy)) continue;
            const icName = text(cells[map.icName]), discordId = text(cells[map.discordId]);
            const rawBadge = text(cells[map.badge]), badge = badgeNumber(rawBadge), sex = text(cells[map.sex]);
            const strikes = Number(strikeNote.exec(cells[map.icName]?.note)?.[1] || 0);
            const active = !!(icName || rawBadge || discordId);
            // Vacancies in the template may have M and/or Active already filled.
            const reserved = !!(
                !['', 'ACTIVE', 'ACITVE', ...(!active ? ['OPEN', 'VACANT'] : [])].includes(status) ||
                (sex && !['M', 'F'].includes(sex)) || (rawBadge && !badge) ||
                (active && (!icName || !badge || /^\d+$/.test(icName))) || (!active && strikes) ||
                (callsign && !/^\d+$/.test(callsign)) || formula(cells[3]) || formula(cells[1]) ||
                ['icName', 'sex', 'discordId', 'badge', 'status'].some(key => {
                    const cell = cells[map[key]];
                    return formula(cell) || (cell?.note && (key !== 'icName' || !strikeNote.test(cell.note))) ||
                        (cell?.userEnteredValue?.stringValue && !text(cell)) ||
                        (key === 'discordId' && cell?.userEnteredValue?.numberValue != null);
                }) || cells.some((cell, index) => index !== 1 && index !== 3 &&
                    ![map.icName, map.badge, map.sex, map.status, map.discordId].includes(index) && occupied(cell))
            );
            slots.push({ department, rank, callsign: callsign || null, row: i + 1, icName, discordId, badge,
                rawBadge, sex, strikes, reserved });
            count++;
        }
        check(count > 0, 'A roster tab has no recognizable positions.');
    }
    for (const slot of slots) {
        if (slot.department === 'SASP' && slot.rank === 'Deputy Commissioner' && slot.row === 9 &&
            !slot.callsign && !callsigns.has('101') && !occupied(tabs.get(maps.SASP.id)[8][3])) {
            slot.callsign = '101';
            slot.assignedCallsign = true;
        }
        if (!slot.callsign || callsigns.get(String(Number(slot.callsign))) > 1) slot.reserved = true;
    }
    const history = tabs.get(HISTORY);
    check(headerMatches(history[2] || [], {
        1: 'Officer Name', 2: 'Badge Number', 3: 'Discord', 4: 'Reason', 5: 'Status',
        6: 'Date', 7: 'Accepting Officer', 8: 'Reinstate', 9: 'Reinstate Date'
    }), 'The fire history columns changed.');
    slots.historyBadges = [...new Set(history.slice(3).map(row => badgeNumber(text(row[2]))).filter(Boolean))];
    return slots;
}

async function snapshot(request, logId) {
    const specs = Object.entries(maps).map(([name, map]) => [map.id, name, 15]);
    specs.push([HISTORY, 'FIRE / RESIGN / REINSTATE', 10]);
    if (logId != null) specs.push([logId, LOG, 2]);
    const data = await request('grid', { dataFilters: specs.map(([sheetId, , endColumnIndex]) =>
        ({ gridRange: { sheetId, startColumnIndex: 0, startRowIndex: 0, endColumnIndex } })) });
    const tabs = new Map(specs.map(([id, title]) =>
        [id, unpack(data.sheets?.find(s => s.properties?.sheetId === id), title)]));
    const receipts = logId == null ? [] : tabs.get(logId);
    if (logId != null) check(receiptHeader.every((h, i) => text(receipts[0]?.[i]) === h), 'Check the PD sync receipt tab.');
    return { slots: parseRoster(tabs), history: tabs.get(HISTORY).slice(3), tabs, receipts };
}

// Field masks deliberately omit formats, validation, merged cells and unrelated columns.
// Explicit string values keep 18+ digit identifiers intact and cannot become formulas.
function value(input) {
    if (input === '' || input == null) return {};
    return { userEnteredValue: typeof input === 'number' ? { numberValue: input } : { stringValue: String(input) } };
}
function update(sheetId, row, columnIndex, cell, mask = 'userEnteredValue') {
    return { updateCells: { start: { sheetId, rowIndex: row - 1, columnIndex }, rows: [{ values: [cell] }], fields: mask } };
}
function append(sheetId, entries) {
    return { appendCells: { sheetId, rows: [{ values: entries.map(value) }], fields: 'userEnteredValue' } };
}
function locate(slots, ref) {
    const slot = slots.find(s => s.department === ref.department && s.row === Number(ref.row));
    check(slot && !slot.reserved && slot.rank === ref.rank && slot.callsign === clean(ref.callsign),
        'The selected rank or callsign is no longer safe to update.');
    return slot;
}

function plan(book, event) {
    const { slots, history, tabs } = book;
    const { action, previous, discordId, icName, badge, sex, strikes } = event;
    const appoint = action === 'appoint', transfer = action === 'transfer', fire = action === 'fire';
    check(appoint || transfer || fire || action === 'link' || action === 'strike', 'Unsupported roster action.');
    check(/^\d{17,20}$/.test(discordId) && typeof discordId === 'string' &&
        typeof icName === 'string' && clean(icName) && !/^\d+$/.test(clean(icName)) && badgeNumber(badge) && Number.isInteger(strikes) &&
        strikes >= 0 && strikes <= 3, 'Check officer details before syncing.');
    const destination = locate(slots, event);
    const source = appoint ? null : locate(slots, previous || event);
    if (source) {
        const before = previous || event;
        check(source.icName === clean(before.icName) && source.icName === clean(icName) &&
            source.discordId === clean(before.discordId) && source.sex === clean(before.sex) &&
            source.badge === Number(before.badge) && source.badge === Number(badge),
            'The original officer details changed on the sheet.');
        check((action === 'link' && !/^\d+$/.test(source.discordId)) || source.discordId === discordId,
            'A numeric Discord identity cannot be replaced.');
        check(transfer ? source !== destination : source === destination);
        if (before.strikes != null && previous) check(source.strikes === Number(before.strikes));
        if (action === 'strike') check(strikes > source.strikes, 'The strike count already changed.');
        else if (!fire) check(strikes === source.strikes, 'The strike count changed on the sheet.');
    }
    check(!slots.some(s => s !== source && (s.badge === Number(badge) || s.discordId === discordId)),
        'This badge or Discord ID already occupies another position.');
    if (appoint || transfer) {
        check(!destination.icName && !destination.discordId && !destination.badge && ['M', 'F'].includes(sex),
            'This position has already been occupied or the sex field is invalid.');
        if (appoint) {
            check(!slots.some(s => s.icName.toLowerCase() === clean(icName).toLowerCase()),
                'This character name already appears on the roster.');
            check(!history.some(row => badgeNumber(text(row[2])) === Number(badge) && text(row[3]) !== discordId),
                'This badge belongs to someone else in the historical record.');
        }
    }

    const requests = [];
    function cell(slot, key, input) {
        const map = maps[slot.department];
        requests.push(update(map.id, slot.row, map[key], value(input)));
    }
    function strikeCount(slot, n) {
        const map = maps[slot.department];
        requests.push(update(map.id, slot.row, map.icName, n ? { note: 'LSR PD strikes: ' + n } : {}, 'note'));
    }
    for (const slot of new Set([source, destination])) {
        if (slot?.assignedCallsign) requests.push(update(maps.SASP.id, 9, 3, value('101')));
    }
    if (fire || transfer) {
        for (const key of ['icName', 'discordId', 'badge', 'sex', 'status']) cell(source, key, null);
        strikeCount(source, 0);
    }
    if (appoint || transfer) {
        cell(destination, 'icName', icName);
        cell(destination, 'discordId', discordId);
        cell(destination, 'badge', Number(badge));
        cell(destination, 'sex', sex);
        const map = maps[destination.department], status = tabs.get(map.id)[destination.row - 1][map.status];
        const allowed = status?.dataValidation?.condition?.values?.map(row => row.userEnteredValue);
        const active = allowed?.find(s => normal(s) === 'ACTIVE') || allowed?.find(s => normal(s) === 'ACITVE') ||
            (destination.department === 'LSPD' ? 'ACTIVE' : 'Active');
        cell(destination, 'status', active);
        strikeCount(destination, strikes);
    } else if (fire) {
        check(clean(event.reason) && /^\d{17,20}$/.test(event.actorId) && Number.isFinite(Date.parse(event.createdAt)),
            'Check the termination reason, actor and timestamp.');
        // Append beyond all existing entries, including partially completed rows.
        // I/J (reinstatement) are never written.
        const date = new Date(event.createdAt).toISOString().slice(0, 10);
        requests.push(append(HISTORY, [null, icName, Number(badge), discordId, event.reason, 'FIRED', date, event.actorId]));
    } else if (action === 'strike') strikeCount(destination, strikes);
    else cell(destination, 'discordId', discordId);
    return requests;
}

function receiptSeen(book, event, fingerprint) {
    const matches = book.receipts.filter(row => text(row[0]) === event.id);
    check(matches.length <= 1 && (!matches.length || text(matches[0][1]) === fingerprint),
        'Check the PD sync receipt for this event.');
    return matches.length === 1;
}

function verify(book, event) {
    const { action, previous, discordId, icName, badge, strikes } = event;
    const target = locate(book.slots, event);
    if (action !== 'fire') {
        check(target.discordId === discordId && target.icName === clean(icName) && target.badge === Number(badge)
            && target.strikes === strikes && target.sex === clean(event.sex), 'The roster did not retain this officer update.');
    }
    if (action === 'transfer' || action === 'fire') {
        const cleared = locate(book.slots, previous || event);
        check(!cleared.icName && !cleared.discordId && !cleared.badge && !cleared.strikes, 'The previous roster position is not clear.');
    }
    if (action === 'fire') check(book.history.some(row => text(row[1]) === clean(icName) &&
        badgeNumber(text(row[2])) === Number(badge) && text(row[3]) === discordId &&
        text(row[4]) === clean(event.reason) && text(row[5]) === 'FIRED' && text(row[7]) === clean(event.actorId)),
    'The termination history could not be verified.');
}

// One-way backups have their own namespace. Never adopt an original tab,
// even if a user renames it to look like a backup or copies its first row.
const backupNames = ['SASP','LSPD','BCSO','Training Sheet','FTD','Chain of Command','VEHICLE AUTHORIZATION',
    'FIRE  RESIGN  REINSTATE','HEATMPUASD','Uniform'];
const backupMarker = 'LSReborn PD • website backup v1';
const conflict = 'The PD backup tab does not match its registered ID, title or ownership marker.';
const validSize = (height,width) => Number.isInteger(height) && height > 0 && height <= 12000 &&
    Number.isInteger(width) && width >= 4 && width <= 128 && height * width <= 500000;

function backupPlan(book) {
    check(book?.websiteOnly === false && book.imported && Number.isSafeInteger(book.version) && book.version > 0,
        'Only an imported live workbook can be backed up.');
    check(Array.isArray(book.tabs) && book.tabs.length === backupNames.length, 'Expected all ten PD tabs.');
    return backupNames.map((name,i) => {
        const tab = book.tabs[i], index = new Map();
        check(tab?.name === name && Array.isArray(tab.rows), 'Check the order and names of the PD tabs.');
        let width=4, height=1;
        for (const { n, values } of tab.rows) {
            check(Number.isInteger(n) && n >= 1 && n < 12000 && !index.has(n) &&
                values && typeof values==='object' && !Array.isArray(values), 'Invalid PD backup row.');
            const cells=[];
            for (const [key,item] of Object.entries(values)) {
                check(/^[A-Z]{1,2}$/.test(key) && typeof item==='string' && item.length<=50000,
                    'Expected literal string values and spreadsheet column names.');
                const col = [...key].reduce((acc,c) => acc*26+c.charCodeAt(0)-64,0);
                check(col<=128, 'Invalid PD backup column.');
                width=Math.max(width,col);
                while (cells.length<col) cells.push({});
                cells[col-1]=value(item);
            }
            index.set(n,cells);
            height=Math.max(height,n+1);
        }
        check(validSize(height,width),'The PD backup is too large for a single safe snapshot.');
        const rows=Array.from({length:height},(_,n)=>({values:index.get(n)||[]}));
        const digest=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
        rows[0]={values:[backupMarker,name,String(book.version),digest].map(value)};
        return {sheetId:1649000101+i,title:'LSR PD Backup - '+name,name,width,height,rows,digest};
    });
}

async function backupSnapshot(request, book) {
    const plans=backupPlan(book);
    const {sheets}=await request('metadata');
    check(Array.isArray(sheets),conflict);
    const present=[];
    for (const p of plans) {
        const matches=sheets.filter(({properties:s})=>s?.sheetId===p.sheetId ||
            s?.title?.trim().toLowerCase()===p.title.toLowerCase());
        if(!matches.length)continue;
        const s=matches[0].properties;
        check(matches.length===1 && s.sheetId===p.sheetId && s.title===p.title && s.sheetType==='GRID',conflict);
        const {rowCount,columnCount}=s.gridProperties || {};
        check(validSize(rowCount,columnCount),conflict);
        p.old=s.gridProperties;
        p.height=Math.max(rowCount,p.height);
        p.width=Math.max(columnCount,p.width);
        check(validSize(p.height,p.width),conflict);
        present.push(p);
    }
    async function verify(targets, after) {
        if(!targets.length)return;
        const result=await request('grid',{dataFilters:targets.map(p=>({gridRange:{sheetId:p.sheetId,
            startRowIndex:0,startColumnIndex:0,endRowIndex:after?p.height:p.old.rowCount,
            endColumnIndex:after?p.width:p.old.columnCount}}))});
        check(result.sheets?.length===targets.length,conflict);
        for (const p of targets) {
            const found=result.sheets.find(s=>s.properties?.sheetId===p.sheetId);
            check(found?.properties?.title===p.title,conflict);
            const rows=unpack(found,p.title);
            const header=rows[0]?.map(cell=>cell?.userEnteredValue?.stringValue);
            check(header?.[0]===backupMarker && header[1]===p.name && /^[1-9]\d*$/.test(header[2]) &&
                Number(header[2])<=book.version && /^[a-f0-9]{64}$/.test(header[3]),conflict);
            if (!after && Number(header[2])<book.version)continue;
            check(header[2]===String(book.version) && header[3]===p.digest,conflict);
            // A lost HTTP response can leave a successful snapshot in place.
            // Verify all assigned cells and blanks before accepting a retry.
            for(let n=0;n<Math.max(p.rows.length,rows.length);n++) {
                const actual=rows[n]||[], expected=p.rows[n]?.values||[];
                for(let k=0;k<Math.max(actual.length,expected.length);k++){
                    const cell=actual[k]?.userEnteredValue;
                    check(!cell || typeof cell.stringValue==='string',conflict);
                    check((cell?.stringValue||'')===(expected[k]?.userEnteredValue?.stringValue||''),conflict);
                }
            }
            p.verified=true;
        }
    }
    await verify(present,false);
    const requests=[];
    for (const p of plans.filter(p=>!p.verified)) {
        const {sheetId,title,rows}=p;
        const gridProperties={rowCount:p.height,columnCount:p.width};
        if(!p.old)requests.push({addSheet:{properties:{sheetId,title,gridProperties}}});
        else if(p.height!==p.old.rowCount || p.width!==p.old.columnCount){
            requests.push({updateSheetProperties:{properties:{sheetId,gridProperties},
                fields:'gridProperties.rowCount,gridProperties.columnCount'}});
        }
        // Explicit range clears old trailing cells if an assignment was removed.
        requests.push({updateCells:{range:{sheetId,startRowIndex:0,startColumnIndex:0,
            endRowIndex:p.height,endColumnIndex:p.width},rows,fields:'userEnteredValue'}});
    }
    if(requests.length) {
        await request('batchUpdate',{requests});
        await verify(plans,true);
    }
    return {version:book.version,tabs:plans.length,alreadyApplied:!requests.length};
}

function createSheets(request) {
    async function send(event) {
        check(typeof event?.id === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(event.id), 'Invalid roster event ID.');
        const fingerprint = createHash('sha256').update(JSON.stringify([
            event.action, event.department, event.row, event.rank, event.callsign, event.badge, event.icName,
            event.discordId, event.sex, event.strikes, event.createdAt, event.actorId, event.reason,
            event.previous?.department, event.previous?.row
        ])).digest('hex');
        const { sheets } = await request('metadata');
        check(Array.isArray(sheets));
        const log = sheets.find(s => s.properties.title === LOG);
        const book = await snapshot(request, log?.properties.sheetId);
        if (receiptSeen(book, event, fingerprint)) return { alreadyApplied: true };

        const requests = plan(book, event);
        const logId = log ? log.properties.sheetId : randomInt(1, 2147483647);
        if (!log) {
            check(!sheets.some(s => s.properties.sheetId === logId));
            requests.push({ addSheet: { properties: { title: LOG, sheetId: logId, hidden: true,
                gridProperties: { columnCount: 2, rowCount: 1000 } } } });
            requests.push(append(logId, receiptHeader));
        }
        requests.push(append(logId, [event.id, fingerprint]));
        await request('batchUpdate', { requests });
        const fresh = await snapshot(request, logId);
        check(receiptSeen(fresh, event, fingerprint), 'The roster event receipt could not be verified.');
        verify(fresh, event);
        return { alreadyApplied: false };
    }
    // Serialize local dispatch. Database workers must also avoid overlapping writes from other replicas.
    let pending = Promise.resolve();
    return {
        backup(book) {
            const result=pending.then(()=>backupSnapshot(request,book));
            pending=result.catch(()=>{});
            return result;
        },
        readRoster: async () => (await snapshot(request)).slots,
        writeEvent(event) {
            const result = pending.then(() => send(event));
            pending = result.catch(() => {});
            return result;
        }
    };
}

const real=createSheets(google);
// The historical change-by-change writer is retained for offline adapter
// regression tests only. No live path can write to the original roster.
async function backup(book) {
    if (process.env.PD_WORKSPACE!=='live' || process.env.PD_BACKUP_ENABLED!=='true' || !configured()) {
        throw error(503,'PD_SHEET_CONFIG','The live backup is not configured.');
    }
    return real.backup(book);
}
module.exports = { configured, backup, readRoster:real.readRoster, createSheets };
