const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const postgres = require('../postgres');

test('a checked-out PostgreSQL disconnect fails the transaction and discards the client', async () => {
    const clients = [];
    class FakeClient extends EventEmitter {
        constructor() {
            super();
            this._queryable = true;
            this.statements = [];
            clients.push(this);
        }
        connect(callback) { queueMicrotask(() => callback(null)); }
        end(callback) { queueMicrotask(callback); }
        async query(statement) {
            this.statements.push(typeof statement === 'string' ? statement : statement.text);
            return { command: 'SELECT', fields: [], rows: [{ ok: true }] };
        }
    }
    const db = postgres({ Client: FakeClient });
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const disconnect = new Error('Connection terminated unexpectedly');
        assert.doesNotThrow(() => clients[0].emit('error', disconnect));
        await assert.rejects(connection.commit(), error => error === disconnect);
        await assert.rejects(connection.rollback(), error => error === disconnect);
        assert.deepEqual(clients[0].statements, ['BEGIN']);
        connection.release();
        connection.release();
        assert.deepEqual(await db.query('SELECT 1'), [[{ ok: true }]]);
        assert.equal(clients.length, 2);
    } finally {
        connection.destroy();
        await db.end();
    }
});
