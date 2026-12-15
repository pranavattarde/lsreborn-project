const db = require('./db');

function adminOnly(req, res, next) {
    if (req.user.isAdmin) return next();
    return res.status(403).json({ message: 'Administrator access required.' });
}

async function transaction(work) {
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        const result = await work(conn);
        await conn.commit();
        return result;
    } catch (error) {
        try { await conn.rollback(); } catch { conn.destroy(); }
        throw error;
    } finally {
        conn.release();
    }
}

module.exports = { adminOnly, transaction };
