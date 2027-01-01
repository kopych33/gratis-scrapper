const { readFileSync, writeFileSync, existsSync } = require('fs');

try { process.loadEnvFile('.env'); } catch {}

const CHAT_ID = process.env.BIKES_CHAT_ID;
const BOT_API = process.env.BIKES_BOT_API;
const POLL_SECONDS = Number(process.env.POLL_SECONDS) || 0; // 0 = run once (GitHub Actions), >0 = keep polling
const MAX_MINUTES = Number(process.env.MAX_MINUTES) || Infinity; // stop polling after this (GitHub jobs die at 6h)
const DB_FILE = 'db-bikes.json';
const KEEP_DAYS = 7; // forget IDs that haven't shown up in the results for this long (ad is gone)

const PAGE = 30; // API maximum per request
const PAGES = 4; // some ads only show up in search hours or days after posting, below the newest 30

const searchUrl = (params, offset) => 'https://www.marktplaats.nl/lrp/api/search?' + new URLSearchParams({
    'attributeRanges[]': 'PriceCents:null:0',
    distanceMeters: '25000',
    postcode: '1362JJ',
    sortBy: 'SORT_INDEX', // newest first
    sortOrder: 'DECREASING',
    limit: String(PAGE),
    offset: String(offset),
    viewOptions: 'list-view',
    ...params,
});

async function search(params, pages) {
    const found = new Map(); // by ID: an ad can shift to the next page between two requests
    for (let i = 0; i < pages; i++) {
        const res = await fetch(searchUrl(params, i * PAGE), { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
        if (res.status === 204) break; // no results
        if (!res.ok) throw new Error(`Marktplaats HTTP ${res.status}`);
        const { listings = [] } = await res.json();
        for (const l of listings) if (!found.has(l.itemId)) found.set(l.itemId, l);
        if (listings.length < PAGE) break;
    }
    return [...found.values()];
}

// db.json = { itemId: 'YYYY-MM-DD' last seen }. Day precision so db.json only changes on new listings / new day. Old format (plain array) is dropped: those ads are long gone.
const loadDb = () => {
    if (!existsSync(DB_FILE)) return null;
    const data = JSON.parse(readFileSync(DB_FILE, 'utf8'));
    return Array.isArray(data) ? null : data;
};
const saveDb = (db) => {
    const cutoff = Date.now() - KEEP_DAYS * 864e5;
    for (const id in db) if (new Date(db[id]).getTime() < cutoff) delete db[id];
    writeFileSync(DB_FILE, JSON.stringify(db, null, 2) + '\n');
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function sendTelegram(l) {
    const url = `https://www.marktplaats.nl${l.vipUrl}`;
    const where = [l.location?.cityName, l.location?.distanceMeters != null && `${(l.location.distanceMeters / 1000).toFixed(0)} km`]
        .filter(Boolean).join(', ');
    const text = `🚲 <b>${esc(l.title)}</b>\n📍 ${esc(where)}\n${url}`;
    const res = await fetch(`https://api.telegram.org/bot${BOT_API}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML' }),
    });
    const json = await res.json();
    if (!json.ok) throw new Error(`Telegram: ${json.description}`);
}

async function check() {
    const loaded = loadDb();
    const firstRun = !loaded;
    const db = loaded || {};
    const today = new Date().toISOString().slice(0, 10);

    const searches = [
        await search({ l1CategoryId: '445' }, PAGES), // Fietsen en Brommers
        // Bikes posted in another category (e.g. Diversen). The search also matches descriptions, so check the title.
        (await search({ query: 'fiets' }, 1)).filter((l) => /fiets/i.test(l.title)),
    ];

    for (const listings of searches) {
        // Unseen ads below the last one we know are old ads that moved up because others were removed: save, don't send
        const lastKnown = listings.findLastIndex((l) => l.itemId in db);
        // Oldest first, so Telegram shows them in posting order
        for (let i = listings.length - 1; i >= 0; i--) {
            const l = listings[i];
            // €0 search also returns 'Bieden vanaf €0' (MIN_BID), mostly shop ads: only send real giveaways
            if (!(l.itemId in db) && !firstRun && i < lastKnown && l.priceInfo?.priceType === 'FREE') {
                await sendTelegram(l); // throws -> not saved -> retried next run
                console.log(`Sent ${l.itemId} ${l.title}`);
            }
            db[l.itemId] = today;
            saveDb(db);
        }
    }
    saveDb(db);
    if (firstRun) console.log(`New/old-format db: seeded ${Object.keys(db).length} existing listings without sending`);
}

(async () => {
    if (!CHAT_ID || !BOT_API) {
        console.error('Missing BIKES_CHAT_ID / BIKES_BOT_API env vars');
        process.exit(1);
    }
    if (!POLL_SECONDS) return check();
    console.log(`Polling every ~${POLL_SECONDS}s`);
    const stopAt = Date.now() + MAX_MINUTES * 60e3;
    while (Date.now() < stopAt) {
        try { await check(); } catch (e) { console.error(new Date().toISOString(), e.message); }
        // +-20% jitter so requests don't look robotic
        await new Promise((r) => setTimeout(r, POLL_SECONDS * 1000 * (0.8 + Math.random() * 0.4)));
    }
})().catch((e) => { console.error(e); process.exit(1); });
