'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const postgres = require('../postgres');

// Exercise the real pg-pool checkout, error-listener and release behavior
// without opening a socket or importing application database settings.
function fixture(t) {
    const clients = [];
    class Client extends EventEmitter {
        constructor(settings) {
            super();
            this.timeout = settings.query_timeout;
            this.statements = [];
            this._queryable = true;
            clients.push(this);
        }
        connect(done) { done(); }
        end(done) { this.closed = true; done(); }
        async query(statement) {
            this.statements.push(statement);
            if (this.failure) throw this.failure;
            return { command: 'SELECT', fields: [], rows: [{ ok: 1 }] };
        }
    }
    const db = postgres({ Client });
    t.after(() => db.end());
    return { db, clients };
}

test('a socket failure during a checked-out transaction cannot crash the process or poison the next session', async t => {
    const { db, clients } = fixture(t);
    const conn = await db.getConnection();
    const client = clients[0];
    try {
        await conn.beginTransaction();
        assert.ok(client.timeout > 0);
        client.emit('error', new Error('Connection terminated unexpectedly'));
        await assert.rejects(conn.commit(), { code: '08006', isDatabaseError: true });
        await assert.rejects(conn.rollback(), { code: '08006' });
        assert.deepEqual(client.statements, ['BEGIN']);
    } finally {
        conn.destroy();
        conn.release();
    }
    assert.equal(client.closed, true);
    assert.deepEqual(await db.query('SELECT 1'), [[{ ok: 1 }]]);
    assert.equal(clients.length, 2);
});

test('active socket errors are isolated and a failed operation is never replayed', async t => {
    const { db, clients } = fixture(t);
    const conn = await db.getConnection();
    const client = clients[0];
    try {
        client.query = async statement => {
            client.statements.push(statement);
            const failure = Object.assign(new Error('socket closed'), { code: 'ECONNRESET' });
            client.emit('error', failure);
            throw failure;
        };
        await assert.rejects(conn.query('UPDATE sample SET value = ?', [1]), {
            code: 'ECONNRESET', isDatabaseError: true
        });
    } finally {
        conn.release();
    }
    assert.equal(client.closed, true);
    assert.equal(client.statements.length, 1);
    await db.query('SELECT 1');
    assert.equal(clients.length, 2);
});

test('a stalled socket is discarded, while ordinary constraint errors can roll back', async t => {
    const { db, clients } = fixture(t);
    const conn = await db.getConnection();
    const client = clients[0];
    try {
        client.failure = Object.assign(new Error('conflict'), { code: '23505' });
        await assert.rejects(conn.query('INSERT INTO sample VALUES (?)', [1]), { code: '23505' });
        client.failure = null;
        await conn.rollback();
    } finally {
        conn.release();
    }
    client.failure = new Error('Query read timeout');
    await assert.rejects(db.query('SELECT 1'), { code: '57014', isDatabaseError: true });
    assert.equal(client.closed, true);
    await db.query('SELECT 1');
    assert.equal(clients.length, 2);
});

test('concurrent requests recover the pool slot after a disconnect without accumulating listeners', async t => {
    const { db, clients } = fixture(t);
    const leases = await Promise.all(Array.from({ length: 5 }, () => db.getConnection()));
    const queued = Array.from({ length: 50 }, () => db.query('SELECT 1'));
    try {
        clients[0].emit('error', Object.assign(new Error('idle transaction expired'), { code: '25P03' }));
        leases[0].release();
        const results = await Promise.all(queued);
        assert.equal(results.length, 50);
        assert.equal(clients.length, 6);
        assert.equal(clients[0].closed, true);
        assert.equal(clients[5].listenerCount('error'), 2); // Adapter plus pg-pool idle handler.
    } finally {
        for (const conn of leases) conn.release();
    }
});
