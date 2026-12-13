// Game on Paper's service worker ('pwa', NM-0385). components/PwaInstall.astro registers it for a viewer the flag is on
// for; nothing else does. Plain script, no build step: test/pwa.test.ts runs it against a fake worker scope.
//
// Pages are network first, so a page is never served from here while the network answers: a live game is always
// fetched. A copy is kept only of a page the server marked as a settled final (the X-GOP-Offline header,
// src/utils/pwa.ts) and is read only when the network fails; any other page then gets public/offline.html. Hashed static
// files are kept for good (a change is a new name), images and fonts are served from the copy and refreshed behind it.
// Only same-origin GETs are handled: every other request (a game page's JSON, the live polls) goes to the network as
// if there were no worker, and the signed-in, billing, admin and API paths are never touched at all. A page is kept
// only when the server says so, and it never says so for a per-viewer render (admin, Plus, Pro), so no copy here holds
// anything personal. To retire the worker, ship a sw.js that unregisters itself: browsers re-check it at least daily.

const VERSION = 'v1';
// the offline page and its icon, never trimmed
const SHELL_CACHE = `gop-shell-${VERSION}`;
const STATIC_CACHE = `gop-static-${VERSION}`;
const PAGE_CACHE = `gop-pages-${VERSION}`;
// public/offline.html: Workers Static Assets answers /offline.html with a 307 to /offline
const OFFLINE_URL = '/offline';
const OFFLINE_HEADER = 'X-GOP-Offline';
const PRECACHE = [OFFLINE_URL, '/assets/img/web-app-manifest-192x192.png'];
// how many final game pages and static files are kept; the oldest go first
const MAX_PAGES = 40;
const MAX_STATIC = 300;

// never read or kept: per-viewer pages, sign-in, billing, the admin tools and the APIs (also under /preview)
const NEVER = /^\/(preview\/)?(account|billing|pro|plus|admin|api)(\/|$)/;
// content-hashed: a change is a new URL (public/_headers: immutable)
const IMMUTABLE = /^\/(_astro|assets\/(css-v|js-v))\//;
// fixed names that change in place: serve the copy, refresh it behind
const REFRESHED = /^\/assets\/(img|fonts)\//;

self.addEventListener('install', (event) => {
    // copies made from the body: a redirected response cannot answer a navigation
    event.waitUntil(caches.open(SHELL_CACHE)
        .then((c) => Promise.all(PRECACHE.map(async (u) => {
            const res = await fetch(u);
            if (!res.ok) throw new Error(`precache ${u}: HTTP ${res.status}`);
            await c.put(u, new Response(await res.blob(), { status: 200, headers: { 'content-type': res.headers.get('content-type') ?? '' } }));
        })))
        .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
    // navigation preload: a page's request leaves while the worker starts, not after
    event.waitUntil(Promise.resolve(self.registration?.navigationPreload?.enable()).catch(() => undefined));
    event.waitUntil(caches.keys()
        .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gop-') && ![SHELL_CACHE, STATIC_CACHE, PAGE_CACHE].includes(k)).map((k) => caches.delete(k))))
        .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);
    if (url.origin !== self.location.origin || NEVER.test(url.pathname)) return;
    if (req.mode === 'navigate') event.respondWith(page(req, event));
    else if (IMMUTABLE.test(url.pathname)) event.respondWith(cacheFirst(req, event));
    else if (REFRESHED.test(url.pathname)) event.respondWith(refreshBehind(req, event));
});

/** Keeps a copy as the newest entry and drops the oldest past `max` (Cache keys come back in insertion order). */
async function keep(name, req, res, max) {
    const cache = await caches.open(name);
    await cache.delete(req);
    await cache.put(req, res);
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => cache.delete(k)));
}

/** A copy is a convenience: keeping it never holds up or fails the answer (a full quota, a `Vary: *` response). */
function keepBehind(event, name, req, res, max) {
    event.waitUntil(keep(name, req, res, max).catch(() => undefined));
}

async function page(req, event) {
    let res;
    try {
        res = (await event.preloadResponse) ?? await fetch(req);
    } catch {
        const kept = await (await caches.open(PAGE_CACHE)).match(req, { ignoreVary: true });
        return kept ?? (await caches.match(OFFLINE_URL)) ?? Response.error();
    }
    if (res.ok && res.headers.get(OFFLINE_HEADER) === 'final') keepBehind(event, PAGE_CACHE, req, res.clone(), MAX_PAGES);
    return res;
}

async function cacheFirst(req, event) {
    const kept = await (await caches.open(STATIC_CACHE)).match(req);
    if (kept) return kept;
    const res = await fetch(req);
    if (res.ok) keepBehind(event, STATIC_CACHE, req, res.clone(), MAX_STATIC);
    return res;
}

async function refreshBehind(req, event) {
    const kept = await (await caches.open(STATIC_CACHE)).match(req);
    const fresh = fetch(req).then((res) => {
        if (res.ok) keepBehind(event, STATIC_CACHE, req, res.clone(), MAX_STATIC);
        return res;
    });
    if (kept) { event.waitUntil(fresh.catch(() => undefined)); return kept; }
    return fresh;
}
