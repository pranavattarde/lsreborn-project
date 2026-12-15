const router = require('express').Router();
const crypto = require('node:crypto');
const fetch = require('node-fetch');
const db = require('../db');
const { isAuthenticated } = require('../middleware/auth');
const { adminOnly, transaction } = require('../operations');
const { recordAudit } = require('../audit');

router.initialize = async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS catalog_items (
        id ${db.isPostgres ? 'SERIAL' : 'INT AUTO_INCREMENT'} PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        price_coins INT NOT NULL DEFAULT 0,
        currency VARCHAR(20) DEFAULT 'LSR_COINS',
        image_url VARCHAR(500) NOT NULL,
        category VARCHAR(50) DEFAULT 'General',
        created_at ${db.isPostgres ? 'TIMESTAMPTZ' : 'TIMESTAMP'} DEFAULT CURRENT_TIMESTAMP
    )${db.isPostgres ? '' : ' ENGINE=InnoDB'}`);
    if (db.isPostgres) {
        await db.query("ALTER TABLE catalog_items ADD COLUMN IF NOT EXISTS currency VARCHAR(20) DEFAULT 'LSR_COINS'");
        return;
    }
    const [columns] = await db.query("SHOW COLUMNS FROM catalog_items LIKE 'currency'");
    if (!columns.length) {
        try {
            await db.query("ALTER TABLE catalog_items ADD COLUMN currency VARCHAR(20) DEFAULT 'LSR_COINS'");
        } catch (error) {
            if (error.code !== 'ER_DUP_FIELDNAME') throw error;
        }
    }
};

function validImageUrl(value) {
    if (typeof value !== 'string' || value.length > 500 || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
}

function validImage(image) {
    if (typeof image !== 'string' || image.length > 7 * 1024 * 1024) return false;
    const parts = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
    if (!parts || parts[2].length % 4 !== 0) return false;
    const bytes = Buffer.from(parts[2], 'base64');
    if (bytes.length > 5 * 1024 * 1024 || bytes.length < 12) return false;
    if (parts[1] === 'png') return bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    if (parts[1] === 'jpeg') return bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
    return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
}

router.post('/upload', isAuthenticated, adminOnly, async (req, res) => {
    const { image } = req.body || {};
    if (!validImage(image)) return res.status(400).json({ message: 'Use a PNG, JPEG or WebP file up to 5 MiB.' });
    const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
    const apiKey = process.env.CLOUDINARY_API_KEY;
    const apiSecret = process.env.CLOUDINARY_API_SECRET;
    const preset = process.env.CLOUDINARY_UPLOAD_PRESET;
    const folder = process.env.CLOUDINARY_FOLDER || 'LSR';
    if (!cloudName || !(preset || (apiKey && apiSecret))) {
        return res.status(503).json({ message: 'Image uploads are not configured. Paste a hosted HTTPS image URL instead.' });
    }
    const body = new URLSearchParams({ file: image, folder });
    if (preset) {
        body.set('upload_preset', preset);
    } else {
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = crypto.createHash('sha1').update(`folder=${folder}&timestamp=${timestamp}${apiSecret}`).digest('hex');
        body.set('api_key', apiKey);
        body.set('timestamp', timestamp);
        body.set('signature', signature);
    }
    try {
        const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`, {
            method: 'POST', body, signal: AbortSignal.timeout(20000), size: 128 * 1024, redirect: 'error'
        });
        const data = await response.json();
        if (!response.ok || !validImageUrl(data.secure_url)) throw new Error('Upload rejected');
        res.json({ success: true, url: data.secure_url, public_id: data.public_id });
    } catch {
        res.status(502).json({ message: 'Image upload failed. Retry or paste a hosted image URL.' });
    }
});

router.get('/', async (req, res) => {
    const [rows] = await db.query('SELECT id, name, description, price_coins, currency, image_url, category FROM catalog_items ORDER BY id DESC');
    res.json(rows.map(row => validImageUrl(row.image_url) ? row : { ...row, image_url: '/dragon_logo.png' }));
});

function parseItem(body) {
    const { name, description = '', price_coins, currency = 'LSR_COINS', image_url, category = 'General' } = body || {};
    if (typeof name !== 'string' || !name.trim() || name.length > 255 ||
        typeof description !== 'string' || description.length > 10000 ||
        typeof category !== 'string' || category.length > 50 ||
        !validImageUrl(image_url) || !['INR', 'LSR_COINS'].includes(currency) ||
        !['number', 'string'].includes(typeof price_coins) || !/^\d{1,10}$/.test(String(price_coins)) ||
        Number(price_coins) > 2147483647) return null;
    return {
        name: name.trim(), description: description.trim(), price_coins: Number(price_coins),
        currency, image_url: image_url.trim(), category: category.trim() || 'General'
    };
}

router.use(isAuthenticated, adminOnly);
router.param('id', (req, res, next, id) => {
    if (!/^[1-9]\d{0,9}$/.test(id)) return res.status(400).json({ message: 'Invalid item ID.' });
    next();
});

async function mutate(req, res) {
    const { id } = req.params;
    const item = parseItem(req.body);
    if (!item) return res.status(400).json({ message: 'Check the name, HTTPS image URL, description, currency, category and whole-number price.' });
    const result = await transaction(async conn => {
        const values = [item.name, item.description, item.price_coins, item.currency, item.image_url, item.category];
        const [result] = id
            ? await conn.query('UPDATE catalog_items SET name=?, description=?, price_coins=?, currency=?, image_url=?, category=? WHERE id=?', [...values, id])
            : await conn.query(`INSERT INTO catalog_items (name, description, price_coins, currency, image_url, category)
                VALUES (?, ?, ?, ?, ?, ?)${db.isPostgres ? ' RETURNING id' : ''}`, values);
        if (result.affectedRows) await recordAudit(conn, req.user.id, `${id ? 'Updated' : 'Added'} catalogue item #${id || result.insertId}`);
        return result;
    });
    if (!result.affectedRows) return res.status(404).json({ message: 'Catalogue item not found.' });
    res.status(id ? 200 : 201).json({ success: true, item: { ...item, id: Number(id || result.insertId) } });
}

router.post('/', mutate);
router.put('/:id', mutate);
router.delete('/:id', async (req, res) => {
    const deleted = await transaction(async conn => {
        const [result] = await conn.query('DELETE FROM catalog_items WHERE id = ?', [req.params.id]);
        if (result.affectedRows) await recordAudit(conn, req.user.id, `Deleted catalogue item #${req.params.id}`);
        return result.affectedRows;
    });
    if (!deleted) return res.status(404).json({ message: 'Catalogue item not found.' });
    res.json({ success: true });
});

module.exports = router;
