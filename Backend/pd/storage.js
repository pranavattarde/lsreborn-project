'use strict';

const db = require('../db');
const { transaction } = require('../operations');
const { recordAudit } = require('../audit');
const { decision, roster, nextBadge, requireThat } = require('./personnel');

const suffix = db.isPostgres ? '' : ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4';
async function initialize() {
    await db.query(`CREATE TABLE IF NOT EXISTS pd_registry (
        id INT PRIMARY KEY, revision INT NOT NULL, next_badge INT NOT NULL
    )${suffix}`);
    await db.query(`INSERT ${db.isPostgres ? '' : 'IGNORE '}INTO pd_registry (id,revision,next_badge)
        VALUES (1,0,1015) ${db.isPostgres ? 'ON CONFLICT (id) DO NOTHING' : ''}`);
    // A discharged officer keeps this row permanently. NULL releases the live slot.
    await db.query(`CREATE TABLE IF NOT EXISTS pd_officers (
        discord_id VARCHAR(20) PRIMARY KEY, citizen_id VARCHAR(50) UNIQUE NOT NULL,
        badge INT UNIQUE NOT NULL, callsign VARCHAR(12) UNIQUE, department VARCHAR(12),
        rank_name VARCHAR(100), ic_name VARCHAR(255) NOT NULL, sex VARCHAR(16), strikes SMALLINT NOT NULL
    )${suffix}`);
    await db.query(`CREATE TABLE IF NOT EXISTS pd_decisions (
        seq_no INT PRIMARY KEY, event_id CHAR(24) NOT NULL UNIQUE, application_id INT UNIQUE,
        payload TEXT NOT NULL
    )${suffix}`);
    await db.query(`CREATE TABLE IF NOT EXISTS pd_delivery (
        event_id CHAR(24) NOT NULL, destination VARCHAR(10) NOT NULL,
        state VARCHAR(10) NOT NULL, attempts INT NOT NULL, due_ms BIGINT NOT NULL,
        issue VARCHAR(60), PRIMARY KEY (event_id,destination),
        FOREIGN KEY (event_id) REFERENCES pd_decisions(event_id)
    )${suffix}`);
}

const one = async (conn, sql, args = []) => (await conn.query(sql, args))[0][0];
const registry = (conn, lock = false) => one(conn, 'SELECT * FROM pd_registry WHERE id=1' + (lock ? ' FOR UPDATE' : ''));
async function records(conn) {
    const [people] = await conn.query('SELECT * FROM pd_officers');
    const [outstanding] = await conn.query(`SELECT e.payload FROM pd_decisions e WHERE EXISTS (
        SELECT 1 FROM pd_delivery d WHERE d.event_id=e.event_id AND d.destination IN ('game','sheet') AND d.state <> 'sent')`);
    const officers = people.map(p => ({
        discordId:p.discord_id, citizenId:p.citizen_id, badge:p.badge, icName:p.ic_name,
        sex:p.sex, strikes:p.strikes, callsign:p.callsign, department:p.department, rank:p.rank_name,
    }));
    return { officers, pending: outstanding.map(e => JSON.parse(e.payload)) };
}

async function directory(actor, rows, sync) {
    const { officers, pending } = await records(db);
    const { next_badge } = await registry(db);
    const [apps] = await db.query(`SELECT a.id,a.discord_id,a.character_name,a.submitted_at FROM pd_applications a
        WHERE a.status='approved' AND a.discord_id<>? AND NOT EXISTS
        (SELECT 1 FROM pd_decisions d WHERE d.application_id=a.id) ORDER BY a.id DESC`, [actor]);
    const [recent] = await db.query(`SELECT e.payload, d.destination, d.state, d.issue FROM
        (SELECT seq_no,event_id,payload FROM pd_decisions p WHERE EXISTS
          (SELECT 1 FROM pd_delivery t WHERE t.event_id=p.event_id AND t.state<>'sent')
          OR seq_no > (SELECT revision-100 FROM pd_registry WHERE id=1)) e
        JOIN pd_delivery d ON d.event_id=e.event_id ORDER BY e.seq_no DESC`);
    const log = new Map();
    for (const row of recent) {
        const { previous, citizenId, ...event } = JSON.parse(row.payload);
        if (!log.has(event.id)) log.set(event.id, { ...event, delivery:{}, issues:{} });
        const entry = log.get(event.id);
        entry.delivery[row.destination] = row.state;
        if (row.issue) entry.issues[row.destination] = row.issue;
    }
    const history = [...log.values()];
    return {
        slots: roster(rows, officers, pending),
        applications:apps.map(a => ({id:a.id, discordId:a.discord_id, icName:a.character_name, submittedAt:a.submitted_at})),
        nextBadge: rows ? nextBadge(rows, officers, next_badge) : null,
        sync: { ...sync, pending:history.filter(e => Object.values(e.delivery).some(s => s !== 'sent')).length },
        history,
    };
}
async function saveOfficer(conn, e, officers) {
    const fired = e.action === 'fire';
    const values = [fired ? null : e.callsign, fired ? null : e.department, fired ? null : e.rank,
        e.icName, e.sex, e.strikes, e.discordId];
    if (officers.some(o => o.discordId === e.discordId)) {
        await conn.query(`UPDATE pd_officers SET callsign=?, department=?, rank_name=?, ic_name=?, sex=?, strikes=?
            WHERE discord_id=?`, values);
    } else {
        await conn.query(`INSERT INTO pd_officers (callsign,department,rank_name,ic_name,sex,strikes,discord_id,citizen_id,badge)
            VALUES (?,?,?,?,?,?,?,?,?)`, [...values, e.citizenId, e.badge]);
    }
}

// Never hold a SQL lock during a network read. Compare the revision observed
// BEFORE the fresh Sheets read with the locked revision to reject stale writers.
async function commit({ actorId, applicationId, action, subject, body }, readFresh) {
    const before = await registry(db);
    const rows = action === 'decline' ? null : await readFresh();
    return transaction(async conn => {
        const locked = await registry(conn, true);
        requireThat(locked.revision === before.revision, 'Another manager just changed the roster. Refresh and try again.');
        let application;
        if (applicationId) {
            application = await one(conn, 'SELECT id,discord_id,character_name,status,interview_delivery,interview_retry_at FROM pd_applications WHERE id=? FOR UPDATE', [applicationId]);
            requireThat(!await one(conn, 'SELECT event_id FROM pd_decisions WHERE application_id=?', [applicationId]),
                'This application already has an interview result.');
        }
        const { officers, pending } = await records(conn);
        const event = decision({ actorId, subject, application, body, action, officers, pending, rows, cursor:locked.next_badge });
        if (application) {
            // Either cancel the invitation before its final send, or wait
            // for a bounded in-flight POST. A stale POST is never replayed.
            const posting = application.interview_delivery === 'posting';
            requireThat(!posting || Number(application.interview_retry_at) <= Date.now(),
                'Discord is posting this interview invitation. Retry the result in 15 seconds.');
            if (posting || ['pending','sending'].includes(application.interview_delivery)) {
                await conn.query('UPDATE pd_applications SET interview_delivery=?, interview_retry_at=0 WHERE id=?',
                    [posting ? 'unconfirmed' : 'superseded', applicationId]);
            }
        }
        const revision = locked.revision + 1;
        if (action !== 'decline') await saveOfficer(conn, event, officers);
        await conn.query('UPDATE pd_registry SET revision=?,next_badge=? WHERE id=1',
            [revision, action === 'appoint' ? Math.max(locked.next_badge, event.badge + 1) : locked.next_badge]);
        await conn.query('INSERT INTO pd_decisions (seq_no,event_id,application_id,payload) VALUES (?,?,?,?)',
            [revision, event.id, event.applicationId, JSON.stringify(event)]);
        const destinations = action === 'decline' ? ['discord'] : ['sheet', 'game'];
        if (['appoint', 'fire'].includes(action)) destinations.push('discord');
        for (const target of destinations) {
            await conn.query("INSERT INTO pd_delivery (event_id,destination,state,attempts,due_ms) VALUES (?,?,'pending',0,0)", [event.id,target]);
        }
        await recordAudit(conn, actorId, 'PD ' + action + ' ' + event.id + ' for ' + event.discordId);
        return event;
    });
}

async function retry(id, actorId) {
    return transaction(async conn => {
        const [result] = await conn.query(`UPDATE pd_delivery SET state='pending', attempts=0, issue=NULL, due_ms=0
            WHERE event_id=? AND state='blocked'`, [id]);
        requireThat(result.affectedRows, 'No blocked deliveries to retry.');
        await recordAudit(conn, actorId, 'PD sync retry ' + id);
    });
}

module.exports = { initialize, commit, directory, retry };
