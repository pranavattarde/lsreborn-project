const router = require('express').Router();
const fetch = require('node-fetch');
const db = require('../db');
const { isAuthenticated } = require('../middleware/auth');
const { adminOnly, transaction } = require('../operations');
const { recordAudit } = require('../audit');

router.initialize = () => db.query(`CREATE TABLE IF NOT EXISTS active_streams (
    id ${db.isPostgres ? 'SERIAL' : 'INT AUTO_INCREMENT'} PRIMARY KEY,
    video_id VARCHAR(100) NOT NULL UNIQUE,
    title VARCHAR(255),
    channel_title VARCHAR(255),
    created_at ${db.isPostgres ? 'TIMESTAMPTZ' : 'TIMESTAMP'} DEFAULT CURRENT_TIMESTAMP
)${db.isPostgres ? '' : ' ENGINE=InnoDB'}`);

// Share one refresh per data source. Pin edits do not spend YouTube search quota.
function cached(load, ttl) {
    let current;
    return {
        get() {
            if (!current || Date.now() >= current.expiry) {
                const entry = { expiry: Infinity };
                entry.promise = load().then(items => {
                    entry.expiry = Date.now() + ttl;
                    return { items, unavailable: false };
                }).catch(() => {
                    entry.expiry = Date.now() + Math.min(ttl, 60000);
                    return { items: [], unavailable: true };
                });
                current = entry;
            }
            return current.promise;
        },
        clear() { current = null; }
    };
}

function validId(id) {
    return typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id);
}

function videoIdFrom(input) {
    if (typeof input !== 'string' || input.length > 1500) return null;
    const value = input.trim();
    if (validId(value)) return value;
    if (!URL.canParse(value)) return null;
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return null;
    const [, type, pathId] = url.pathname.split('/');
    if (url.hostname === 'youtu.be') return validId(type) ? type : null;
    if (!['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(url.hostname)) return null;
    const id = type === 'watch' ? url.searchParams.get('v') : ['embed', 'live', 'shorts', 'v'].includes(type) ? pathId : null;
    return validId(id) ? id : null;
}

function tagged(title, description) {
    return /(?:^|[^\p{L}\p{N}_])#lsr(?:eborn)?(?![\p{L}\p{N}_])/iu.test(`${title} ${description}`);
}

function video(id, title, channel, isLive) {
    return {
        id, title: String(title || 'Pinned video').slice(0, 255),
        channelTitle: String(channel || 'Community creator').slice(0, 255),
        pinned: !isLive, isLive,
        thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
        videoUrl: `https://www.youtube.com/watch?v=${id}`,
        embedUrl: `https://www.youtube.com/embed/${id}?autoplay=1`
    };
}

async function upstream(url, html = false) {
    const response = await fetch(url, {
        size: html ? 2500000 : 300000, signal: AbortSignal.timeout(5500), redirect: 'error'
    });
    if (!response.ok) throw new Error('YouTube unavailable');
    return html ? response.text() : response.json();
}

async function apiDiscovery() {
    const query = new URLSearchParams({
        part: 'snippet', eventType: 'live', type: 'video', q: '#lsr|#lsreborn',
        maxResults: '30', key: process.env.YOUTUBE_API_KEY
    });
    const data = await upstream('https://www.googleapis.com/youtube/v3/search?' + query);
    return data.items.filter(item => validId(item.id?.videoId) && tagged(item.snippet?.title, item.snippet?.description))
        .map(item => video(item.id.videoId, item.snippet.title, item.snippet.channelTitle, true));
}

// Retain public search when no API key is configured. Only use a video's visible
// title or description for hashtag matching, never unrelated page metadata.
async function searchPage(query) {
    const html = await upstream('https://www.youtube.com/results?search_query=' + encodeURIComponent(query) + '&sp=CAMSAkAB', true);
    const json = html.match(/ytInitialData\s*=\s*(\{.+?\});<\/script>/)?.[1];
    if (!json) throw new Error('Search data unavailable');
    const stack = [JSON.parse(json)];
    const results = [];
    let examined = 0;
    while (stack.length && examined++ < 60000) {
        const node = stack.pop();
        if (!node || typeof node !== 'object') continue;
        const v = node.videoRenderer;
        if (v && validId(v.videoId)) {
            const title = v.title?.runs?.map(run => run.text).join('') || '';
            const desc = v.descriptionSnippet?.runs?.map(run => run.text).join('') || '';
            const live = v.badges?.some(b => b.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW')
                || v.thumbnailOverlays?.some(o => o.thumbnailOverlayTimeStatusRenderer?.style === 'LIVE');
            if (live && tagged(title, desc)) {
                const owner = v.ownerText?.runs?.[0]?.text || v.shortBylineText?.runs?.[0]?.text;
                results.push(video(v.videoId, title, owner, true));
            }
        } else {
            for (const child of Object.values(node)) if (child && typeof child === 'object') stack.push(child);
        }
    }
    return results;
}

async function publicDiscovery() {
    const searches = await Promise.allSettled(['#lsr', '#lsreborn'].map(searchPage));
    const successful = searches.filter(result => result.status === 'fulfilled');
    if (!successful.length) throw new Error('YouTube search unavailable');
    return successful.flatMap(result => result.value);
}

const discovery = process.env.YOUTUBE_API_KEY
    ? cached(apiDiscovery, 30 * 60000)
    : cached(publicDiscovery, 120000);
const pins = cached(async () => {
    const [rows] = await db.query('SELECT video_id, title, channel_title FROM active_streams ORDER BY id DESC');
    return rows.filter(row => validId(row.video_id)).map(row => video(row.video_id, row.title, row.channel_title, false));
}, 15000);

router.get('/', async (req, res) => {
    const [manual, live] = await Promise.all([pins.get(), discovery.get()]);
    const streams = new Map(manual.items.map(item => [item.id, item]));
    for (const item of live.items) streams.set(item.id, { ...item, pinned: Boolean(streams.get(item.id)?.pinned) });
    res.json({
        success: true, count: streams.size, streams: [...streams.values()],
        discoveryUnavailable: live.unavailable, pinsUnavailable: manual.unavailable
    });
});

router.post('/pin', isAuthenticated, adminOnly, async (req, res) => {
    const id = videoIdFrom(req.body?.video_url);
    if (!id) return res.status(400).json({ message: 'Enter a YouTube video link or ID.' });
    let info;
    try {
        const url = new URLSearchParams({ url: 'https://www.youtube.com/watch?v=' + id, format: 'json' });
        const details = await upstream('https://www.youtube.com/oembed?' + url);
        if (!details.title) throw new Error('Missing video title');
        info = video(id, details.title, details.author_name, false);
    } catch {
        return res.status(502).json({ message: 'Could not verify this video. Check that it is public and try again.' });
    }
    await transaction(async conn => {
        const update = db.isPostgres ? 'ON CONFLICT (video_id) DO UPDATE SET' : 'ON DUPLICATE KEY UPDATE';
        await conn.query(`INSERT INTO active_streams (video_id, title, channel_title) VALUES (?, ?, ?)
            ${update} title=?, channel_title=?`,
            [id, info.title, info.channelTitle, info.title, info.channelTitle]);
        await recordAudit(conn, req.user.id, 'Pinned YouTube video ' + id);
    });
    pins.clear();
    res.json({ success: true, stream: info });
});

router.delete('/pin/:videoId', isAuthenticated, adminOnly, async (req, res) => {
    const id = req.params.videoId;
    if (!validId(id)) return res.status(400).json({ message: 'Invalid video ID.' });
    const removed = await transaction(async conn => {
        const [result] = await conn.query('DELETE FROM active_streams WHERE video_id = ?', [id]);
        if (result.affectedRows) await recordAudit(conn, req.user.id, 'Unpinned YouTube video ' + id);
        return result.affectedRows;
    });
    pins.clear();
    if (!removed) return res.status(404).json({ message: 'That video is no longer pinned.' });
    res.json({ success: true });
});

module.exports = router;
