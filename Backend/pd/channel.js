'use strict';
const { createHmac, timingSafeEqual, randomBytes } = require('node:crypto');
const context = 'lsreborn-pd-site-v1';
const deriveKey = fingerprint => createHmac('sha256', fingerprint).update(context).digest();
const tag = (key, bytes) => createHmac('sha256',key).update(bytes).digest();
function sign(key, op, payload, now = Date.now()) {
    const body = JSON.stringify({ op, payload, now, nonce: randomBytes(16).toString('hex') });
    return { body, signature: tag(key,body).toString('hex') };
}
function verifier(key) {
    const seen = new Map();
    return (raw, signature, clock = Date.now()) => {
        if (!Buffer.isBuffer(raw) || !/^[0-9a-f]{64}$/.test(signature || '') ||
            !timingSafeEqual(tag(key,raw), Buffer.from(signature,'hex'))) return null;
        let data;
        try { data = JSON.parse(raw.toString()); } catch { return null; }
        if (!Number.isSafeInteger(data?.now) || Math.abs(clock - data.now)>60000 ||
            !/^[0-9a-f]{32}$/.test(data.nonce) || seen.has(data.nonce)) return null;
        for (const [id,end] of seen) if (end < clock) seen.delete(id);
        if (seen.size >= 12000) return null;
        seen.set(data.nonce, data.now + 60000);
        return data;
    };
}
module.exports = { deriveKey, sign, verifier };
