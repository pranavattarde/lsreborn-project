const mysql = require('mysql2/promise');
const fs = require('node:fs');
const path = require('node:path');
// Integration fixtures supply their own connection settings and must never
// pick up the production socket path or credentials from the local file.
if (process.env.NODE_ENV !== 'test') {
    require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
}

const host = process.env.DB_HOST?.trim();
const loopback = ['localhost', '127.0.0.1', '::1'].includes(host);
const local = loopback && ['development', 'test'].includes(process.env.NODE_ENV)
    && process.env.DB_LOCAL_PLAINTEXT === 'true';
const engine = (process.env.DB_ENGINE || 'mysql').trim().toLowerCase();
const socketPath = process.env.DB_SOCKET_PATH?.trim();
if (socketPath && (engine !== 'mysql' || (host && !loopback) || process.platform === 'win32' || local
    || !path.posix.isAbsolute(socketPath) || socketPath.startsWith('//') || socketPath.includes('\\')
    || socketPath.split('/').includes('..') || socketPath.includes('\0'))) {
    throw new Error('DB_SOCKET_PATH requires a local MySQL server and an absolute Unix socket path.');
}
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
    ...(socketPath ? { socketPath } : { host, port: Number(process.env.DB_PORT || 3306) }),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    ssl: socketPath || local ? undefined : { ca: trustedCA(), rejectUnauthorized: true }
};
if (engine === 'postgres' || engine === 'postgresql') {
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
