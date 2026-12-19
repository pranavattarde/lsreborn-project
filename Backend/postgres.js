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
async function query(client, statement, values = []) {
    const sql = typeof statement === 'string' ? statement : statement.sql;
    let n = 0;
    const text = sql.replace(/\?/g, () => '$' + (++n));
    if (n !== values.length) throw new Error('Database parameter count mismatch');
    const result = await client.query({ text, values, query_timeout: statement.timeout || 15000 });
    if (result.command === 'SELECT') return [rowsOf(result)];
    return [{ affectedRows: result.rowCount, insertId: result.rows[0]?.id }];
}

module.exports = function postgres(settings) {
    const pool = new Pool({
        ...settings, max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 8000,
        keepAlive: true, statement_timeout: 12000, idle_in_transaction_session_timeout: 15000,
        options: '-c timezone=UTC',
        types: {
            getTypeParser(oid, format) {
                if (oid === types.builtins.INT8 && format !== 'binary') return value =>
                    Number.isSafeInteger(Number(value)) ? Number(value) : value;
                return types.getTypeParser(oid, format);
            }
        }
    });
    // A dropped idle connection must not terminate the web process.
    pool.on('error', error => console.warn('Database connection closed', error.code || 'unavailable'));
    async function getConnection() {
        if (pool.waitingCount >= 256) throw new Error('Queue limit reached.');
        const client = await pool.connect();
        let released = false;
        let connectionError;
        // pg-pool handles errors only while this client is back in the pool.
        function onClientError(error) {
            if (connectionError) return;
            connectionError = error;
            console.warn('Checked-out database connection closed', error.code || 'unavailable');
        }
        client.on('error', onClientError);
        async function run(operation) {
            if (connectionError) throw connectionError;
            if (released) throw new Error('Database connection already released');
            return operation();
        }
        function release(destroy = false) {
            if (released) return;
            released = true;
            try {
                client.release(connectionError || destroy);
            } finally {
                client.removeListener('error', onClientError);
            }
        }
        return {
            query: (sql, values) => run(() => query(client, sql, values)),
            beginTransaction: () => run(() => client.query('BEGIN')),
            commit: () => run(() => client.query('COMMIT')),
            rollback: () => run(() => client.query('ROLLBACK')),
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
