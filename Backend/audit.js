// Keep audit records small and avoid storing answers or rejection notes.
async function initializeAudit(db) {
    await db.query(`CREATE TABLE IF NOT EXISTS staff_audit (
        id ${db.isPostgres ? 'BIGSERIAL' : 'BIGINT UNSIGNED AUTO_INCREMENT'} PRIMARY KEY,
        actor_id VARCHAR(32) NOT NULL,
        action_text VARCHAR(255) NOT NULL,
        created_at ${db.isPostgres ? 'TIMESTAMPTZ' : 'TIMESTAMP'} DEFAULT CURRENT_TIMESTAMP
    )${db.isPostgres ? '' : ' ENGINE=InnoDB'}`);
}

async function recordAudit(connection, userId, action) {
    await connection.query('INSERT INTO staff_audit (actor_id, action_text) VALUES (?, ?)', [userId, action]);
}

module.exports = { initializeAudit, recordAudit };
