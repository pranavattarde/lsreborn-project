const router = require('express').Router();
const { isAuthenticated } = require('../middleware/auth');
const db = require('../db');
const { transaction } = require('../operations');

// Keep rank numbers stable: existing waiting entries use these values.
const priorityOrder = ['staff', 'police', 'ems', 'premium', 'prime', 'elite', 'pro', 'starter', 'rookie', 'normal'];
const stepMs = 30_000;
const leaseMs = 300_000;
let timer;
let processing;

function eligibleQueues(user) {
    if (!user.inGuild) return [];
    if (user.isStaff || user.isAdmin) return priorityOrder;
    const roles = new Set(user.roles || []);
    const police = process.env.POLICE_ROLE_ID || process.env.SALE_ROLE_ID || process.env.SALES_ROLE_ID;
    return priorityOrder.filter(type => {
        if (type === 'staff') return false;
        if (type === 'normal') return user.isWhitelisted;
        const id = type === 'police' ? police : process.env[type.toUpperCase() + '_ROLE_ID'];
        return id && roles.has(id);
    });
}

router.initialize = async () => {
    // The FiveM server reads priority_queue in milliseconds. Only committed leases go here.
    const engine = db.isPostgres ? '' : ' ENGINE=InnoDB';
    await db.query(`CREATE TABLE IF NOT EXISTS priority_queue (
        discord_id VARCHAR(255) PRIMARY KEY, expiry_timestamp BIGINT NOT NULL
    )${engine}`);
    if (db.isPostgres) {
        await db.query(`CREATE TABLE IF NOT EXISTS queue_waiting (
            discord_id VARCHAR(32) PRIMARY KEY,
            priority SMALLINT NOT NULL,
            joined_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
        )`);
        await db.query('CREATE INDEX IF NOT EXISTS queue_order ON queue_waiting (priority, joined_at, discord_id)');
    } else {
        await db.query(`CREATE TABLE IF NOT EXISTS queue_waiting (
            discord_id VARCHAR(32) PRIMARY KEY,
            priority TINYINT UNSIGNED NOT NULL,
            joined_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
            INDEX queue_order (priority, joined_at, discord_id)
        ) ENGINE=InnoDB`);
    }
    await db.query(`CREATE TABLE IF NOT EXISTS queue_clock (
        id SMALLINT PRIMARY KEY, next_grant BIGINT NOT NULL
    )${engine}`);
    await db.query(db.isPostgres
        ? 'INSERT INTO queue_clock (id, next_grant) VALUES (1, 0) ON CONFLICT (id) DO NOTHING'
        : 'INSERT IGNORE INTO queue_clock (id, next_grant) VALUES (1, 0)');
    // A single lock across workers protects the cadence even during rolling restarts.
    if (!timer) {
        timer = setInterval(() => {
            if (processing) return;
            processing = router.processQueue()
                .catch(err => console.warn('[QUEUE] Grant deferred', err.code || 'database unavailable'))
                .finally(() => { processing = null; });
        }, stepMs);
        timer.unref();
    }
};

router.stop = async () => {
    clearInterval(timer);
    timer = null;
    await processing;
};

router.processQueue = () => transaction(async conn => {
    const [[clock]] = await conn.query('SELECT next_grant FROM queue_clock WHERE id = 1 FOR UPDATE');
    const now = Date.now();
    if (!clock || Number(clock.next_grant) > now) return;
    const [[next]] = await conn.query(`SELECT discord_id FROM queue_waiting
        ORDER BY priority, joined_at, discord_id LIMIT 1 FOR UPDATE`);
    if (!next) return;
    const expiry = now + leaseMs;
    const update = db.isPostgres ? 'ON CONFLICT (discord_id) DO UPDATE SET' : 'ON DUPLICATE KEY UPDATE';
    await conn.query(`INSERT INTO priority_queue (discord_id, expiry_timestamp) VALUES (?, ?)
        ${update} expiry_timestamp = ?`, [next.discord_id, expiry, expiry]);
    await conn.query('DELETE FROM queue_waiting WHERE discord_id = ?', [next.discord_id]);
    await conn.query('UPDATE queue_clock SET next_grant = ? WHERE id = 1', [now + stepMs]);
});

router.use(isAuthenticated);

router.get('/status', async (req, res) => {
    const userId = req.user.id;
    // Read position and lease in one snapshot, including any higher-priority tiers ahead.
    const [[row]] = await db.query(`SELECT w.priority, p.expiry_timestamp,
        (SELECT COUNT(*) FROM queue_waiting q WHERE
            (q.priority, q.joined_at, q.discord_id) <= (w.priority, w.joined_at, w.discord_id)) AS position,
        (SELECT COUNT(*) FROM queue_waiting) AS total
        FROM (SELECT 1) me
        LEFT JOIN queue_waiting w ON w.discord_id = ?
        LEFT JOIN priority_queue p ON p.discord_id = ?`, [userId, userId]);
    const eligible = eligibleQueues(req.user);
    const ready = Number(row.expiry_timestamp) > Date.now() && eligible.length > 0;
    const inQueue = row.priority != null;
    res.json({
        inQueue, eligible, ready,
        expiresAt: ready ? Number(row.expiry_timestamp) : null,
        type: inQueue ? priorityOrder[row.priority] : null,
        position: Number(row.position), total: Number(row.total)
    });
});

router.post('/join', async (req, res) => {
    const { queueType } = req.body || {};
    if (!eligibleQueues(req.user).includes(queueType)) {
        return res.status(403).json({ message: 'You are not eligible for this queue.' });
    }
    const { id, username } = req.user;
    const rank = priorityOrder.indexOf(queueType);
    // Serialize joins with admissions. Retries of the same tier preserve position.
    const joined = await transaction(async conn => {
        await conn.query('SELECT next_grant FROM queue_clock WHERE id = 1 FOR UPDATE');
        const [[lease]] = await conn.query('SELECT expiry_timestamp FROM priority_queue WHERE discord_id = ?', [id]);
        if (lease && Number(lease.expiry_timestamp) > Date.now()) return false;
        if (db.isPostgres) {
            await conn.query('INSERT INTO discord_users (discord_id, username) VALUES (?, ?) ON CONFLICT (discord_id) DO NOTHING',
                [id, username || '']);
            await conn.query(`INSERT INTO queue_waiting (discord_id, priority) VALUES (?, ?)
                ON CONFLICT (discord_id) DO UPDATE SET joined_at = EXCLUDED.joined_at, priority = EXCLUDED.priority
                WHERE queue_waiting.priority <> EXCLUDED.priority`, [id, rank]);
        } else {
            await conn.query('INSERT IGNORE INTO discord_users (discord_id, username) VALUES (?, ?)', [id, username || '']);
            await conn.query(`INSERT INTO queue_waiting (discord_id, priority) VALUES (?, ?)
                ON DUPLICATE KEY UPDATE joined_at = IF(priority = ?, joined_at, CURRENT_TIMESTAMP(6)), priority = ?`,
                [id, rank, rank, rank]);
        }
        return true;
    });
    res.json({ message: joined ? `Joined ${queueType} queue.` : 'Your connection slot is already ready.' });
});

router.post('/leave', async (req, res) => {
    await db.query('DELETE FROM queue_waiting WHERE discord_id = ?', [req.user.id]);
    res.json({ message: 'Left the waiting queue.' });
});

module.exports = router;
