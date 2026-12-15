const mysql = require('mysql2/promise');
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const host = process.env.DB_HOST?.trim();
const loopback = ['localhost', '127.0.0.1', '::1'].includes(host);
const local = loopback && process.env.NODE_ENV !== 'production' && process.env.DB_LOCAL_PLAINTEXT === 'true';
function trustedCA() {
    const inline = process.env.DB_SSL_CA?.replace(/\\n/g, '\n');
    if (inline) return inline;
    try {
        return fs.readFileSync(process.env.DB_SSL_CA_PATH || path.join(__dirname, 'ca.pem'), 'utf8');
    } catch {
        console.warn('Database CA file unavailable. Only system-trusted certificates will be accepted.');
        return undefined;
    }
}
const settings = {
    host, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    ssl: local ? undefined : { ca: trustedCA(), rejectUnauthorized: true }
};
if (process.env.DB_ENGINE === 'postgres') {
    module.exports = require('./postgres')({
        ...settings, port: Number(process.env.DB_PORT || 5432), ssl: settings.ssl || false
    });
} else {
    module.exports = mysql.createPool({
        ...settings, ssl: settings.ssl && { ...settings.ssl, verifyIdentity: true },
        waitForConnections: true, connectionLimit: 5, maxIdle: 2, idleTimeout: 30000,
        queueLimit: 256, connectTimeout: 6000, enableKeepAlive: true, timezone: 'Z',
        charset: 'utf8mb4'
    });
}
