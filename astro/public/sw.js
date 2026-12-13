// Game on Paper's service worker ('pwa', NM-0385). components/PwaInstall.astro registers it for a viewer the flag is on
// for, and so does the game header's alert bell ('web-push', components/game/PushFollow.astro), which needs 'pwa' too. Plain script, no build step: test/pwa.test.ts runs it against a fake worker scope.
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
// how long a page with a kept final waits on a stalled network before the copy is shown. Above the 15-20 s an uncached
// final takes to render (the edge misses after a purge, when its content may have changed), so a working network
// always answers first; a page with no copy waits as long as the browser would.
const STALL_MS = 30_000;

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

/**
 * Keeps a copy as the newest entry and drops the oldest past `max` (Cache keys come back in insertion order, and a put
 * replaces an entry by appending it). The old copy goes only once the new one is in: a failed write leaves it.
 */
async function keep(name, req, res, max) {
    const cache = await caches.open(name);
    await cache.put(req, res);
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map((k) => cache.delete(k)));
}

/** A copy is a convenience: keeping it never holds up or fails the answer (a full quota, a `Vary: *` response). */
function keepBehind(event, name, req, res, max) {
    event.waitUntil(keep(name, req, res, max).catch(() => undefined));
}

/** Cache Storage can fail (a full or disabled store, a private window): a read that fails is a miss. */
async function lookup(name, req, options) {
    try {
        return await (await caches.open(name)).match(req, options);
    } catch {
        return undefined;
    }
}

/**
 * What a page's answer means for its copy, called before the body is read (the clone). A marked final is kept or
 * replaced. A page that is gone (404, 410) drops it. Anything else leaves it: an unmarked answer is not a verdict on
 * the copy (a final stays final, and a failed read can answer 200, the "Game Not Found" page).
 */
function record(event, req, res) {
    if (res.status === 404 || res.status === 410) {
        event.waitUntil(caches.open(PAGE_CACHE).then((c) => c.delete(req, { ignoreVary: true })).catch(() => undefined));
        return;
    }
    if (res.ok && res.headers.get(OFFLINE_HEADER) === 'final') keepBehind(event, PAGE_CACHE, req, res.clone(), MAX_PAGES);
}

const stall = () => new Promise((resolve) => setTimeout(resolve, STALL_MS));

async function page(req, event) {
    const network = Promise.resolve(event.preloadResponse).then((r) => r ?? fetch(req));
    // the copy follows the network's answer, even one that comes after a kept copy was shown
    event.waitUntil(network.then((res) => record(event, req, res), () => undefined));
    const kept = await lookup(PAGE_CACHE, req, { ignoreVary: true });
    let res;
    try {
        res = kept ? await Promise.race([network, stall()]) : await network;
    } catch {
        return kept ?? (await lookup(SHELL_CACHE, OFFLINE_URL)) ?? Response.error();
    }
    // a stalled network, or a server error while a settled final is kept: the copy (a 404 and the like stand)
    if (!res || (res.status >= 500 && kept)) return kept;
    return res;
}

async function cacheFirst(req, event) {
    const kept = await lookup(STATIC_CACHE, req);
    if (kept) return kept;
    const res = await fetch(req);
    if (res.ok) keepBehind(event, STATIC_CACHE, req, res.clone(), MAX_STATIC);
    return res;
}

async function refreshBehind(req, event) {
    // the offline page's icon is precached in the shell, so it shows offline before any refresh kept it
    const kept = (await lookup(STATIC_CACHE, req)) ?? (await lookup(SHELL_CACHE, req));
    const fresh = fetch(req).then((res) => {
        if (res.ok) keepBehind(event, STATIC_CACHE, req, res.clone(), MAX_STATIC);
        return res;
    });
    if (kept) { event.waitUntil(fresh.catch(() => undefined)); return kept; }
    return fresh;
}

// 'web-push' (src/utils/webPush.ts): a final-score alert. The payload is { title, body, url, tag } from the cron; the tag
// is the game's, so a repeat replaces the notification instead of adding one. Every push shows a notification (browsers
// require it), and a payload that cannot be read still shows the site's name.
const ICON = '/assets/img/web-app-manifest-192x192.png';

self.addEventListener('push', (event) => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
    if (!data || typeof data !== 'object') data = {};  // a body of `null`, a number or a string parses without throwing
    const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : undefined);
    const options = { icon: ICON, body: text(data.body, 200), data: { url: text(data.url, 200) } };
    const tag = text(data.tag, 64);
    if (tag) options.tag = tag;
    event.waitUntil(self.registration.showNotification(text(data.title, 120) || 'Game on Paper', options));
});

// A tap opens the game (only ever a page of this site) in a window already on it, else a new one.
self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    let target = new URL('/', self.location.origin);
    try {
        const url = new URL(event.notification.data?.url || '/', self.location.origin);
        if (url.origin === self.location.origin) target = url;
    } catch { /* the home page */ }
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) => {
        const same = open.find((c) => c.url === target.href);
        return same ? same.focus() : self.clients.openWindow(target.href);
    }));
});
