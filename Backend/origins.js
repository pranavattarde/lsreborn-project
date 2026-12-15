function parseOrigin(value) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const url = new URL(value.trim());
        if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (url.protocol === 'https:' || (local && url.protocol === 'http:')) return url.origin;
    } catch {
        // Misconfigured entries must not expand access.
    }
    return null;
}

function getAllowedOrigins() {
    const primary = process.env.FRONTEND_URL?.trim()
        || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:5173');
    const others = (process.env.FRONTEND_ORIGINS || '').split(',');
    return [...new Set([primary, ...others].map(parseOrigin).filter(Boolean))];
}

module.exports = { getAllowedOrigins, parseOrigin };
