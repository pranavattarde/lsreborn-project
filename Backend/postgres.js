const { Pool, types } = require('pg');

// Keep the existing JSON contract when PostgreSQL folds unquoted column names.
const applicationFields = new Map([
    'discordId', 'characterName', 'characterAge', 'isPremium', 'submittedAt', 'irlName', 'irlAge'
].map(name => [name.toLowerCase(), name]));

function rowsOf(result) {
    for (const field of result.fields) {
        const name = applicationFields.get(field.name);
        if (!name) continue;
        for (const row of result.rows) {
            row[name] = row[field.name];
            delete row[field.name];
        }
    }
    return result.rows;
}

// The shared SQL uses ? exclusively for value parameters. No value is put in SQL.
async function query(run, statement, values = []) {
    const sql = typeof statement === 'string' ? statement : statement.sql;
    let n = 0;
    const text = sql.replace(/\?/g, () => '$' + (++n));
    if (n !== values.length) throw new Error('Database parameter count mismatch');
    const result = await run({ text, values, query_timeout: statement.timeout || 15000 });
    if (result.command === 'SELECT') return [rowsOf(result)];
    return [{ affectedRows: result.rowCount, insertId: result.rows[0]?.id }];
}

function databaseError(error, fallbackCode) {
    error.isDatabaseError = true;
    if (!error.code && fallbackCode) error.code = fallbackCode;
    return error;
}

module.exports = function postgres(settings) {
    const pool = new Pool({
        ...settings, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 8000,
        keepAlive: true, statement_timeout: 12000, idle_in_transaction_session_timeout: 15000,
        query_timeout: 15000, // Also bounds BEGIN, COMMIT and ROLLBACK on a stalled socket.
        options: '-c timezone=UTC',
        types: {
            getTypeParser(oid, format) {
                if (oid === types.builtins.INT8 && format !== 'binary') return value =>
                    Number.isSafeInteger(Number(value)) ? Number(value) : value;
                return types.getTypeParser(oid, format);
            }
        }
    });
    // pg-pool removes its idle error listener while a client is checked out.
    // Even an awaited query can emit a separate 'error' on a socket failure.
    // Install once, before the first checkout, including transactions that wait
    // between statements for an external service.
    const broken = new WeakMap();
    pool.on('connect', client => {
        client.on('error', error => broken.set(client, databaseError(error, '08006')));
    });
    pool.on('error', error => console.warn('Database connection closed', error.code || 'unavailable'));
    async function getConnection() {
        if (pool.waitingCount >= 256) throw databaseError(new Error('Queue limit reached.'), '53300');
        let client;
        try { client = await pool.connect(); }
        catch (error) {
            const busy = error.message === 'timeout exceeded when trying to connect';
            throw databaseError(error, busy ? '53300' : '08006');
        }
        let released = false;
        function release(destroy = false) {
            if (released) return;
            released = true;
            client.release(destroy || broken.has(client));
        }
        async function run(statement) {
            if (released) throw new Error('Connection has already been released.');
            if (broken.has(client)) throw broken.get(client);
            try { return await client.query(statement); }
            catch (error) {
                // A driver read timeout can leave SQL running. Discard this
                // socket rather than queue a rollback or a different user's
                // query behind it. Never replay an ambiguous write.
                const timeout = error.message === 'Query read timeout';
                const failure = databaseError(error, timeout ? '57014' : undefined);
                if (timeout || error.severity === 'FATAL' || /^(08|57P0|25P03|EPIPE|ECONNRESET|ETIMEDOUT)/.test(error.code)) {
                    broken.set(client, failure);
                }
                throw failure;
            }
        }
        return {
            query: (sql, values) => query(run, sql, values),
            beginTransaction: () => run('BEGIN'),
            commit: () => run('COMMIT'),
            rollback: () => run('ROLLBACK'),
            destroy: () => release(true), release
        };
    }
    return {
        isPostgres: true, getConnection,
        async query(sql, values) {
            const conn = await getConnection();
            try { return await conn.query(sql, values); }
            finally { conn.release(); }
        },
        end: () => pool.end()
    };
};
