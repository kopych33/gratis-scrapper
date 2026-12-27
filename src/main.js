const { readFileSync, writeFileSync, existsSync } = require('fs');

try { process.loadEnvFile('.env'); } catch {}

const { CHAT_ID, BOT_API } = process.env;
const DB_FILE = 'db.json';
const KEEP_DAYS = 7; // forget IDs that haven't shown up in the results for this long (ad is gone)
const POSTCODE = '1335GE';
const DISTANCE_METERS = 12000;

// The search API refuses a search without a category, so check every top-level category.
// Left out: Vacatures (167), Diensten en Vakmensen (1098), Contacten en Berichten (378), Vakantie (856): ads, not free items.
const CATEGORIES = {
    1: 'Antiek en Kunst', 31: 'Audio, Tv en Foto', 91: "Auto's", 2600: 'Auto-onderdelen', 48: 'Auto diversen',
    201: 'Boeken', 289: 'Caravans en Kamperen', 1744: "Cd's en Dvd's", 322: 'Computers en Software',
    395: 'Dieren en Toebehoren', 239: 'Doe-het-zelf en Verbouw', 445: 'Fietsen en Brommers', 1099: 'Hobby en Vrije tijd',
    504: 'Huis en Inrichting', 1032: 'Huizen en Kamers', 565: "Kinderen en Baby's", 621: 'Kleding | Dames',
    1776: 'Kleding | Heren', 678: 'Motoren', 728: 'Muziek en Instrumenten', 1784: 'Postzegels en Munten',
    1826: 'Sieraden en Tassen', 356: 'Spelcomputers, Games', 784: 'Sport en Fitness', 820: 'Telecommunicatie',
    1984: 'Tickets en Kaartjes', 1847: 'Tuin en Terras', 895: 'Verzamelen', 976: 'Watersport en Boten',
    537: 'Witgoed en Apparatuur', 1085: 'Zakelijke goederen', 428: 'Diversen',
};

const searchUrl = (categoryId) => 'https://www.marktplaats.nl/lrp/api/search?' + new URLSearchParams({
    'attributeRanges[]': 'PriceCents:null:0',
    l1CategoryId: String(categoryId),
    distanceMeters: String(DISTANCE_METERS),
    postcode: POSTCODE,
    sortBy: 'SORT_INDEX', // newest first
    sortOrder: 'DECREASING',
    limit: '30', // API maximum
    offset: '0',
    viewOptions: 'list-view',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// db.json = { itemId: 'YYYY-MM-DD' last seen }. Day precision so db.json only changes on new listings / new day.
const loadDb = () => (existsSync(DB_FILE) ? JSON.parse(readFileSync(DB_FILE, 'utf8')) : null);
const saveDb = (db) => {
    const cutoff = Date.now() - KEEP_DAYS * 864e5;
    for (const id in db) if (new Date(db[id]).getTime() < cutoff) delete db[id];
    const sorted = Object.fromEntries(Object.entries(db).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(DB_FILE, JSON.stringify(sorted, null, 2) + '\n');
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function sendTelegram(l, category) {
    const url = `https://www.marktplaats.nl${l.vipUrl}`;
    const where = [l.location?.cityName, l.location?.distanceMeters != null && `${(l.location.distanceMeters / 1000).toFixed(0)} km`]
        .filter(Boolean).join(', ');
    const text = `🆓 <b>${esc(l.title)}</b>\n🏷 ${esc(category)}\n📍 ${esc(where)}\n${url}`;
    for (let attempt = 0; attempt < 3; attempt++) {
        const res = await fetch(`https://api.telegram.org/bot${BOT_API}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML' }),
        });
        const json = await res.json();
        if (json.ok) return;
        const wait = json.parameters?.retry_after; // Telegram rate limit (~20 messages/min in a channel)
        if (!wait) throw new Error(`Telegram: ${json.description}`);
        await sleep((wait + 1) * 1000);
    }
    throw new Error('Telegram: still rate limited');
}

async function fetchCategory(id) {
    const res = await fetch(searchUrl(id), { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' } });
    if (res.status === 204) return []; // nothing in range
    if (!res.ok) throw new Error(`Marktplaats HTTP ${res.status}`);
    return (await res.json()).listings || [];
}

async function check() {
    const loaded = loadDb();
    const firstRun = !loaded;
    const db = loaded || {};
    const today = new Date().toISOString().slice(0, 10);
    let sent = 0, failed = 0;

    for (const [id, name] of Object.entries(CATEGORIES)) {
        let listings;
        try {
            listings = await fetchCategory(id);
        } catch (e) {
            failed++;
            console.error(`${name}: ${e.message}`); // skip this category, try again next run
            continue;
        }
        // Oldest first, so Telegram shows them in posting order
        for (const l of listings.reverse()) {
            // €0 search also returns 'Bieden vanaf €0' (MIN_BID), mostly shop ads: only send real giveaways
            if (!(l.itemId in db) && !firstRun && l.priceInfo?.priceType === 'FREE') {
                await sendTelegram(l, name); // throws -> not saved -> retried next run
                console.log(`Sent ${l.itemId} [${name}] ${l.title}`);
                sent++;
                db[l.itemId] = today;
                saveDb(db); // so a later Telegram error can't cause a duplicate next run
                await sleep(1500);
            }
            db[l.itemId] = today;
        }
        saveDb(db);
        await sleep(300 + Math.random() * 400); // be gentle with Marktplaats
    }
    saveDb(db);
    if (firstRun) console.log(`New db: seeded ${Object.keys(db).length} existing listings without sending`);
    else console.log(`Done: ${sent} sent, ${failed} categories failed`);
    if (failed === Object.keys(CATEGORIES).length) throw new Error('Every category failed');
}

(async () => {
    if (!CHAT_ID || !BOT_API) {
        console.error('Missing CHAT_ID / BOT_API env vars');
        process.exit(1);
    }
    await check();
})().catch((e) => { console.error(e); process.exit(1); });
