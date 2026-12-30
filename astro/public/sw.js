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
// Pin both checked-in files. Update their SHA-256 digests when either file
// changes (LF for offline.html). An interrupted update cannot mix versions.
const PAGE_SHA = '2432148dd8549d250d8c3b956c07ff721bea2f7ede0a8895081fe65dcff9b066';
const ICON_SHA = '8928f3a514863d40db04d520d68583c9ea98c8c93147ffa8d5f4c35e006bb07f';
const SHELL_CACHE = `gop-shell-${PAGE_SHA}-${ICON_SHA}`;
const STATIC_CACHE = `gop-static-${VERSION}`;
const PAGE_CACHE = `gop-pages-${VERSION}`;
// public/offline.html: Workers Static Assets answers /offline.html with a 307 to /offline
const OFFLINE_URL = '/offline';
const OFFLINE_HEADER = 'X-GOP-Offline';
const OFFLINE_ICON = '/assets/img/web-app-manifest-192x192.png';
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

// A successful status alone can be an edge interstitial. Check both responses
// before changing the shell that the previous worker can still be using.
async function shellAsset(path) {
    // A damaged entry may still be fresh in the separate HTTP cache.
    return checkedShellAsset(path, await fetch(path, { redirect: 'error', cache: 'reload' }));
}

async function checkedShellAsset(path, res) {
    const type = res.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (res.status !== 200 || res.headers.has('cf-mitigated') ||
        type !== (path === OFFLINE_URL ? 'text/html' : 'image/png')) {
        throw new Error(`precache ${path}: unexpected response (HTTP ${res.status})`);
    }
    const body = await res.blob();
    const bytes = path === OFFLINE_URL
        ? await new Response((await body.text()).replaceAll('\r\n', '\n')).arrayBuffer()
        : await body.arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
    if (hex !== (path === OFFLINE_URL ? PAGE_SHA : ICON_SHA)) throw new Error(`precache ${path}: digest mismatch`);
    return new Response(body, { headers: { 'content-type': res.headers.get('content-type') } });
}

self.addEventListener('install', (event) => {
    event.waitUntil(Promise.all([shellAsset(OFFLINE_URL), shellAsset(OFFLINE_ICON)])
        .then(async ([page, icon]) => {
            const cache = await caches.open(SHELL_CACHE);
            await Promise.all([cache.put(OFFLINE_URL, page), cache.put(OFFLINE_ICON, icon)]);
        })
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
    else if (url.pathname === OFFLINE_ICON) event.respondWith(refreshIcon(event));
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

function privateResponse(res) {
    return /(?:^|,)\s*(private|no-store)\b/i.test(res.headers.get('cache-control') ?? '');
}

function reusableFinal(res) {
    return res?.status === 200 && !res.redirected && !res.headers.has('cf-mitigated')
        && res.headers.get(OFFLINE_HEADER) === 'final'
        && /^text\/html(?:;|$)/i.test(res.headers.get('content-type') ?? '') && !privateResponse(res);
}

/**
 * What a page's answer means for its copy, called before the body is read (the clone). A marked final is kept or
 * replaced. A page that is gone (404, 410) drops it. Anything else leaves it: an unmarked answer is not a verdict on
 * the copy (a final stays final, and a failed read can answer 200, the "Game Not Found" page).
 */
function record(event, req, res) {
    // Even a redirected 404 says nothing about the original URL.
    if (res.redirected) return;
    if (res.status === 404 || res.status === 410) {
        event.waitUntil(caches.open(PAGE_CACHE).then((c) => c.delete(req, { ignoreVary: true })).catch(() => undefined));
        return;
    }
    if (!reusableFinal(res)) return;
    keepBehind(event, PAGE_CACHE, req, res.clone(), MAX_PAGES);
}

const stall = () => new Promise((resolve) => setTimeout(resolve, STALL_MS));

// A hung cache read must not strand a navigation fallback or prevent
// the network request for a page asset. Only bound the storage read.
async function fallbackRead(read) {
    let timer;
    try {
        const deadline = new Promise(resolve => { timer = setTimeout(resolve, 3000); });
        return await Promise.race([read, deadline]);
    } finally {
        clearTimeout(timer);
    }
}

async function page(req, event) {
    // Preload is only an optimization. Its rejection must not strand an
    // online reader on a saved score. HTTP errors are still real answers.
    const network = Promise.resolve(event.preloadResponse).catch(() => undefined).then((r) => r ?? fetch(req));
    // the copy follows the network's answer, even one that comes after a kept copy was shown
    event.waitUntil(network.then((res) => record(event, req, res), () => undefined));
    // An older worker's entry may no longer meet the conditions for an offline final.
    const copy = lookup(PAGE_CACHE, req, { ignoreVary: true }).then(res => reusableFinal(res) ? res : undefined);
    // A slow Cache Storage read must not delay a successful online navigation
    // (or an authoritative 404/410). Only wait for a copy when it could help.
    try {
        const first = await Promise.race([network, copy.then(() => undefined)]);
        if (first && first.status < 500) return first;
        if (first) return (await fallbackRead(copy)) ?? first;
        const kept = await copy;
        if (!kept) return await network;
        const response = await Promise.race([network, stall()]);
        return !response || response.status >= 500 ? kept : response;
    } catch {
        return (await fallbackRead(copy)) ?? (await readShell(OFFLINE_URL)) ?? Response.error();
    }
}

// An edge challenge can be a 200 document even for a hashed script.
// Check existing entries too so older workers' mistakes heal on the next
// valid response without clearing the user's offline finals.
function reusableAsset(res) {
    return res?.status === 200 && !res.redirected && !res.headers.has('cf-mitigated')
        && !/^(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i.test(res.headers.get('content-type') ?? '')
        && !privateResponse(res);
}

async function cacheFirst(req, event) {
    // assetUrl.ts can supply a one-hour substitute for a missing old
    // CSS/JS hash. Cache Storage does not enforce its expiry. Leave
    // substitutes in the HTTP cache, both on upgrade and on new reads.
    const versioned = new URL(req.url).pathname.startsWith('/assets/');
    const permanent = res => reusableAsset(res) && (!versioned ||
        /(?:^|,)\s*immutable\s*(?:,|$)/i.test(res.headers.get('cache-control') ?? ''));
    const kept = await fallbackRead(lookup(STATIC_CACHE, req));
    if (permanent(kept)) return kept;
    const res = await fetch(req);
    if (permanent(res)) keepBehind(event, STATIC_CACHE, req, res.clone(), MAX_STATIC);
    return res;
}

// A challenge or failed transfer still has to wait for a usable copy.
// A valid response can beat a slow storage read.
async function firstUsableAsset(kept, fresh) {
    const first = await Promise.race([kept, fresh.then(res => reusableAsset(res) ? res : kept, () => kept)]);
    return reusableAsset(first) ? first : fresh;
}

// A restored shell can contain a damaged page as well as a damaged icon.
// Include verification in the same deadline as the cache read.
function readShell(path) {
    return fallbackRead(lookup(SHELL_CACHE, path)
        .then(res => res && checkedShellAsset(path, res))
        .catch(() => undefined));
}

// Only shellAsset can supply a new icon: an edge interstitial must
// never replace the install-time digest-checked copy.
function refreshIcon(event) {
    // The origin shares Cache Storage. Verify bytes from a restored or
    // damaged shell before letting that response win on reconnect.
    const kept = readShell(OFFLINE_ICON);
    const fresh = shellAsset(OFFLINE_ICON);
    event.waitUntil(fresh.then(res => {
        const copy = res.clone();
        return caches.open(SHELL_CACHE).then(cache => cache.put(OFFLINE_ICON, copy));
    }).catch(() => undefined));
    return firstUsableAsset(kept, fresh);
}

async function refreshBehind(req, event) {
    // Images and fonts always revalidate. Start that request immediately:
    // a stalled storage read must not cost an online reader the full timeout.
    const kept = fallbackRead(lookup(STATIC_CACHE, req));
    const fresh = fetch(req);
    event.waitUntil(fresh.then(res => {
        if (reusableAsset(res)) return keep(STATIC_CACHE, req, res.clone(), MAX_STATIC);
    }).catch(() => undefined));
    return firstUsableAsset(kept, fresh);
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
    const tag = event.notification.tag || '';
    const game = /^final-(cfb|nfl)-(\d{6,12})$/.exec(tag);
    if (game) {
        // Use the identity that replaced prior alerts for this game, even
        // when an older payload lost its URL or named a different game.
        target.pathname = (game[1] === 'nfl' ? '/nfl' : '') + '/game/' + game[2];
    } else if (!tag.startsWith('final-')) {
        try {
            const url = new URL(event.notification.data?.url || '/', self.location.origin);
            // Follow alerts also link to player and team pages. Never focus an account or admin action.
            if (url.origin === self.location.origin && url.protocol === target.protocol
                && !url.username && !url.password && !NEVER.test(url.pathname)) target = url;
        } catch { /* the home page */ }
    }
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).catch(() => []).then(async (open) => {
        // A game already visible on a section beats a hidden duplicate.
        // In split screen keep the reader in the focused window, then
        // break ties with the exact page. Never change queries or focus
        // an embedding page, and respect any explicit destination fragment.
        // Final tags identify a canonical game. Astro serves it with or
        // without one trailing slash. Keep follow links strictly literal.
        const matching = open.filter(client => {
            if (client.frameType === 'nested' || typeof client.url !== 'string') return false;
            const page = client.url.split('#', 1)[0];
            return client.url === target.href || page === target.href || (game && page === target.href + '/');
        });
        matching.sort((a, b) => Number(b.visibilityState === 'visible') - Number(a.visibilityState === 'visible') ||
            Number(b.focused === true) - Number(a.focused === true) ||
            Number(b.url === target.href) - Number(a.url === target.href));
        for (const client of matching) {
            try { return await client.focus(); } catch { /* the tab closed after matchAll */ }
        }
        return self.clients.openWindow(target.href);
    }));
});
