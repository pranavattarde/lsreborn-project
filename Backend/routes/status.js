const router = require('express').Router();
const fetch = require('node-fetch');

const playersUrl = process.env.FIVEM_SERVER_URL || 'http://15.235.128.114:32120/players.json';
let snapshot;
let expiresAt = 0;
let pending;

async function getJson(url, timeout) {
    const response = await fetch(url, {
        signal: AbortSignal.timeout(timeout), size: 1024 * 1024, redirect: 'error'
    });
    if (!response.ok) throw new Error('FiveM status unavailable');
    return response.json();
}

async function getStatus() {
    try {
        const dynamicUrl = process.env.FIVEM_DYNAMIC_URL || new URL('dynamic.json', playersUrl).href;
        const [players, dynamic] = await Promise.all([
            getJson(playersUrl, 5000),
            getJson(dynamicUrl, 3000).catch(() => null)
        ]);
        const list = Array.isArray(players) ? players : players?.players;
        if (!Array.isArray(list)) throw new Error('Invalid player list');
        const max = Number(dynamic?.sv_maxclients);
        return { online: true, players: list.length, maxPlayers: Number.isInteger(max) && max > 0 ? max : null };
    } catch {
        return { online: false, players: null, maxPlayers: null };
    }
}

// A burst of home-page visits should only trigger one pair of upstream requests.
router.get('/', async (req, res) => {
    if (Date.now() >= expiresAt) {
        pending ??= getStatus().then(data => {
            snapshot = data;
            expiresAt = Date.now() + 10000;
        }).finally(() => { pending = null; });
        await pending;
    }
    res.json(snapshot);
});

module.exports = router;
