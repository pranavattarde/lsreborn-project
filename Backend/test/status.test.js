const test = require('node:test');
const assert = require('node:assert/strict');

process.env.FIVEM_SERVER_URL = 'https://fivem.test/players.json';
process.env.FIVEM_DYNAMIC_URL = 'https://fivem.test/dynamic.json';
const fetchId = require.resolve('node-fetch');
const statusId = require.resolve('../routes/status');

// Use a fresh snapshot per test and dispatch directly through the Express router.
function status(players, dynamic) {
    const responses = new Map([
        [process.env.FIVEM_SERVER_URL, players],
        [process.env.FIVEM_DYNAMIC_URL, dynamic]
    ]);
    const fetch = async url => {
        const body = responses.get(url);
        return body === undefined ? new Response(null, { status: 503 }) : Response.json(body);
    };
    require.cache[fetchId] = { id: fetchId, filename: fetchId, loaded: true, exports: fetch };
    delete require.cache[statusId];
    const router = require('../routes/status');
    return new Promise((resolve, reject) => {
        router({ method: 'GET', url: '/' }, { json: resolve }, reject);
    });
}

test('FiveM reports the player count without guessing capacity when dynamic metadata is unavailable', async () => {
    assert.deepEqual(await status([{ id: 1 }, { id: 2 }]), { online: true, players: 2, maxPlayers: null });
});

test('FiveM distinguishes an empty server from an offline one and rejects invalid capacity', async () => {
    assert.deepEqual(await status([], { sv_maxclients: '0' }), { online: true, players: 0, maxPlayers: null });
});

test('FiveM counts listed players and uses the reported capacity', async () => {
    const result = await status({ players: [{ id: 3 }] }, { clients: 17, sv_maxclients: '96' });
    assert.deepEqual(result, { online: true, players: 1, maxPlayers: 96 });
});

test('FiveM reports offline if only dynamic metadata is available', async () => {
    const result = await status(undefined, { clients: 17, sv_maxclients: '96' });
    assert.deepEqual(result, { online: false, players: null, maxPlayers: null });
});
