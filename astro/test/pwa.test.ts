/**
 * 'pwa' (NM-0385): the server's offline mark (utils/pwa.ts) and public/sw.js, run in a fake worker scope (no browser):
 * a page is kept only when marked, a kept page is read only when the network fails, and the per-viewer paths, the APIs
 * and every non-navigation fetch (a game page's JSON, the live polls) never reach the worker's caches.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, test, vi } from 'vitest';
import { isPerViewerRender } from '../src/middleware';
import { isSettledFinal, markOfflineFinal, OFFLINE_HEADER } from '../src/utils/pwa';

const YEAR = 60 * 60 * 24 * 7 * 52;
const html = () => new Response('<p>page</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
const ON = { flagOverrides: { pwa: true } };

describe('isSettledFinal', () => {
    test("a final's full year only: any hold, a cleared decision or a non-final tag is not settled", () => {
        expect(isSettledFinal({ maxAge: YEAR, tags: ['game-completed', 'favorites-enabled'] })).toBe(true);
        expect(isSettledFinal({ maxAge: 60 * 60, tags: ['game-completed', 'nba'] })).toBe(false);   // a hold shortened it
        expect(isSettledFinal({ maxAge: 21600, tags: ['game-completed', 'nba'] })).toBe(false);     // a season window
        expect(isSettledFinal({ tags: [] })).toBe(false);                                            // cache.set(false)
        expect(isSettledFinal({ maxAge: YEAR, tags: ['nba'] })).toBe(false);
        expect(isSettledFinal(undefined)).toBe(false);
    });
});

describe('markOfflineFinal', () => {
    const final = { maxAge: YEAR, tags: ['game-completed'] };
    const mark = (locals: Record<string, unknown>, res = html(), options: any = final, path = '/game/401856682') => {
        const context = { locals: locals as unknown as App.Locals, cache: { options } };
        return markOfflineFinal(context, res, isPerViewerRender(context, new URL(`https://gameonpaper.com${path}`))).headers.get(OFFLINE_HEADER);
    };
    test('flag on, a settled final, a public render: marked', () => expect(mark(ON)).toBe('final'));
    test('flag off: untouched', () => expect(mark({})).toBeNull());
    test("never a per-viewer render (withPreviewCacheGuard's rule): admin, Plus, Pro, their paths", () => {
        expect(mark({ ...ON, adminAuthed: true })).toBeNull();
        expect(mark({ ...ON, plus: { email: 'a@b.c', tier: 'plus' } })).toBeNull();
        expect(mark({ ...ON, pro: { email: 'a@b.c' } })).toBeNull();
        for (const p of ['/account', '/billing/checkout', '/pro/auth', '/plus', '/admin', '/game/1?preview_key=x'])
            expect(isPerViewerRender({ locals: {} }, new URL(`https://gameonpaper.com${p}`)), p).toBe(true);
        expect(isPerViewerRender({ locals: {} }, new URL('https://gameonpaper.com/game/1'))).toBe(false);
    });
    test('never a held page, an error or a non-HTML answer', () => {
        expect(mark(ON, html(), { maxAge: 300, tags: ['game-completed'] })).toBeNull();
        expect(mark(ON, new Response('x', { status: 503, headers: { 'content-type': 'text/html' } }))).toBeNull();
        expect(mark(ON, new Response('{}', { headers: { 'content-type': 'application/json' } }))).toBeNull();
    });
});

// ---- public/sw.js in a fake worker scope ----

type Req = { url: string; method: string; mode?: string };
const ORIGIN = 'https://gameonpaper.com';
const keyOf = (r: Req | string): string => (typeof r === 'string' ? new URL(r, ORIGIN).href : r.url);

const failing = { put: false, open: false };
function fakeCaches() {
    const stores = new Map<string, Map<string, Response>>();
    const open = async (name: string) => {
        if (failing.open) throw new Error('SecurityError');
        if (!stores.has(name)) stores.set(name, new Map());
        const m = stores.get(name)!;
        return {
            match: async (r: Req | string) => m.get(keyOf(r))?.clone(),
            put: async (r: Req | string, res: Response) => { if (failing.put) throw new Error('QuotaExceededError'); m.delete(keyOf(r)); m.set(keyOf(r), res); },
            delete: async (r: Req | string) => m.delete(keyOf(r)),
            keys: async () => [...m.keys()].map((url) => ({ url })),
        };
    };
    return {
        stores,
        api: {
            open,
            keys: async () => [...stores.keys()],
            delete: async (n: string) => stores.delete(n),
            match: async (r: Req | string) => { for (const m of stores.values()) { const hit = m.get(keyOf(r)); if (hit) return hit.clone(); } },
        },
    };
}

const offline = readFileSync(new URL('../public/offline.html', import.meta.url), 'utf8');

test('offline retry works without script and connection hints never retry for the reader', () => {
    expect(offline).toContain('<a href="" onclick="if (location.hash) { event.preventDefault(); location.reload(); }">Try again</a>');
    expect(offline).toContain('<h1 aria-live="polite">');
    const heading = { textContent: "You're offline" };
    const listeners = new Map<string, (event?: { persisted: boolean }) => void>();
    const navigator = { onLine: true };
    vm.runInNewContext(offline.split('<script>')[1].split('</script>')[0], {
        document: { querySelector: () => heading }, navigator,
        window: { addEventListener: listeners.set.bind(listeners) },
    });
    listeners.get('online')!();
    expect(heading.textContent).toContain('Connection detected');
    listeners.get('offline')!();
    expect(heading.textContent).toBe("You're offline");
    listeners.get('pageshow')!({ persisted: true });
    expect(heading.textContent).toContain('Check your connection');
    navigator.onLine = false;
    listeners.get('pageshow')!({ persisted: true });
    expect(heading.textContent).toBe("You're offline");
});
const icon = readFileSync(new URL('../public/assets/img/web-app-manifest-192x192.png', import.meta.url));
async function worker(replacement?: { path: string; response: Response }) {
    const handlers: Record<string, (e: any) => void> = {};
    const net = vi.fn(async (r: Req | string): Promise<Response> => {
        if (replacement && keyOf(r).endsWith(replacement.path)) return replacement.response;
        if (keyOf(r).endsWith('/offline')) return new Response(offline, { headers: { 'content-type': 'text/html' } });
        if (keyOf(r).endsWith('/web-app-manifest-192x192.png')) return new Response(new Uint8Array(icon), { headers: { 'content-type': 'image/png' } });
        return new Response('img');
    });
    const { stores, api } = fakeCaches();
    const self = {
        location: { origin: ORIGIN },
        addEventListener: (type: string, fn: (e: any) => void) => { handlers[type] = fn; },
        skipWaiting: async () => undefined,
        clients: { claim: async () => undefined },
    };
    vm.runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'),
        { self, crypto: globalThis.crypto, caches: api, fetch: net, URL, Response, Promise, Math, Error, setTimeout, clearTimeout, console });
    const waits: Promise<unknown>[] = [];
    handlers.install({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    /** Undefined when the worker let it go to the network untouched. */
    const respond = (path: string, init: { mode?: string; method?: string; origin?: string; preloadResponse?: Promise<Response> } = {}) => {
        let answer: Promise<Response> | undefined;
        handlers.fetch({
            preloadResponse: init.preloadResponse,
            request: { url: (init.origin ?? ORIGIN) + path, method: init.method ?? 'GET', mode: init.mode },
            respondWith: (p: Promise<Response>) => { answer = p; },
            waitUntil: (p: Promise<unknown>) => waits.push(p),
        });
        return answer;
    };
    const get = async (...args: Parameters<typeof respond>) => {
        const res = await respond(...args);
        await Promise.all(waits);  // the copies are kept behind the answer
        return res;
    };
    return { net, stores, api, get, respond, settle: () => Promise.all(waits) };
}

function shell(stores: Map<string, Map<string, Response>>) {
    return [...stores].find(([key]) => key.startsWith('gop-shell-'))![1];
}

const nav = { mode: 'navigate' };
const finalPage = (body: string) => new Response(body, { headers: { 'content-type': 'text/html', [OFFLINE_HEADER]: 'final' } });
const down = () => Promise.reject(new TypeError('Failed to fetch'));

describe('public/sw.js', () => {
    test('redirects and private or non-HTML answers cannot replace a saved public final', async () => {
        const w = await worker();
        const path = '/game/401856682';
        w.net.mockImplementationOnce(async () => finalPage('settled'));
        await w.get(path, nav);
        for (const reason of ['private, max-age=600', 'max-age=0, no-store', 'redirect', 'redirect-404', 'json']) {
            const response = reason === 'redirect-404' ? new Response('other', { status: 404 }) : finalPage('other');
            if (reason.startsWith('redirect')) Object.defineProperty(response, 'redirected', { value: true });
            else if (reason === 'json') response.headers.set('content-type', 'application/json');
            else response.headers.set('cache-control', reason);
            w.net.mockImplementationOnce(async () => response);
            expect(await (await w.get(path, nav))!.text()).toBe('other');
            w.net.mockImplementationOnce(down);
            expect(await (await w.get(path, nav))!.text()).toBe('settled');
        }
    });

    test('a rejected navigation preload retries the network before replaying the saved final', async () => {
        const w = await worker();
        const path = '/game/401729745';
        await w.get(path, { ...nav, preloadResponse: Promise.resolve(finalPage('older')) });
        w.net.mockClear();
        w.net.mockImplementationOnce(async () => finalPage('refreshed'));
        expect(await (await w.get(path, { ...nav, preloadResponse: down() }))!.text()).toBe('refreshed');
        expect(w.net).toHaveBeenCalledTimes(1);
        w.net.mockImplementationOnce(down);
        expect(await (await w.get(path, { ...nav, preloadResponse: down() }))!.text()).toBe('refreshed');
        const gone = Promise.resolve(new Response('gone', { status: 410 }));
        expect((await w.get(path, { ...nav, preloadResponse: gone }))!.status).toBe(410);
        expect(w.net).toHaveBeenCalledTimes(2);
        w.net.mockImplementationOnce(down);
        expect(await (await w.get(path, nav))!.text()).toBe(offline);
    });

    test('a marked final is kept and read only when the network fails', async () => {
        const w = await worker();
        w.net.mockImplementationOnce(async () => finalPage('final v1'));
        expect(await (await w.get('/game/401856682', nav))!.text()).toBe('final v1');
        // online, the network answers again: never the copy
        w.net.mockImplementationOnce(async () => finalPage('final v2'));
        expect(await (await w.get('/game/401856682', nav))!.text()).toBe('final v2');
        w.net.mockImplementationOnce(down);
        expect(await (await w.get('/game/401856682', nav))!.text()).toBe('final v2');
    });

    test('an unmarked page (a live game) is never kept: offline it is the offline page', async () => {
        const w = await worker();
        w.net.mockImplementationOnce(async () => new Response('live', { headers: { 'content-type': 'text/html' } }));
        expect(await (await w.get('/game/401999999', nav))!.text()).toBe('live');
        expect([...(w.stores.get('gop-pages-v1')?.keys() ?? [])]).toEqual([]);
        w.net.mockImplementationOnce(down);
        expect(await (await w.get('/game/401999999', nav))!.text()).toBe(offline);
    });

    test('per-viewer paths, APIs, non-GETs, other origins and non-navigation fetches are left to the network', async () => {
        const w = await worker();
        for (const p of ['/account', '/account/delete', '/billing/checkout', '/pro/auth', '/plus', '/plus/x', '/admin',
            '/admin/access?admin_view=preview&tier=pro&frame=%2Fpro%2Fteams', '/admin/api/access-sources',
            '/preview/admin/access', '/api/x', '/preview/account', '/preview/plus/x'])
            expect(await w.get(p, nav), p).toBeUndefined();
        expect(await w.get('/game/1', { ...nav, method: 'POST' })).toBeUndefined();
        expect(await w.get('/game/1', { ...nav, origin: 'https://a.espncdn.com' })).toBeUndefined();
        expect(await w.get('/game/401856682/spans.json')).toBeUndefined();
        expect(await w.get('/nba/game/1/latest')).toBeUndefined();
        // a path that only starts with a never-list word is a page like any other
        w.net.mockImplementationOnce(async () => new Response('ok', { headers: { 'content-type': 'text/html' } }));
        expect(await w.get('/products', nav)).toBeDefined();
    });

    test('a copy that cannot be kept (a full quota) never fails or delays the answer', async () => {
        const w = await worker();
        failing.put = true;
        try {
            w.net.mockImplementationOnce(async () => finalPage('final'));
            expect(await (await w.get('/game/401856682', nav))!.text()).toBe('final');
            w.net.mockImplementationOnce(async () => new Response('js'));
            expect(await (await w.get('/_astro/app.abc123.js'))!.text()).toBe('js');
        } finally { failing.put = false; }
    });

    test('rejects edge challenges and invalid shell responses even on HTTP 200', async () => {
        for (const [path, body, headers] of [
            ['/offline', offline, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' }],
            ['/offline', '<title>Just a moment...</title>', { 'content-type': 'text/html' }],
            ['/web-app-manifest-192x192.png', 'not an icon', { 'content-type': 'image/png' }],
            ['/web-app-manifest-192x192.png', 'challenge', { 'content-type': 'text/html' }],
        ] as const) {
            await expect(worker({ path, response: new Response(body, { headers }) })).rejects.toThrow();
        }
    });

    test('an incomplete or wrong-sized PNG cannot replace the shell icon', async () => {
        const resized = new Uint8Array(icon);
        resized[19] = 32;
        for (const bytes of [resized, new Uint8Array(icon.subarray(0, -12))]) {
            const response = new Response(bytes, { headers: { 'content-type': 'image/png' } });
            await expect(worker({ path: '/web-app-manifest-192x192.png', response })).rejects.toThrow('digest mismatch');
        }
    });

    test('matching markers cannot mask modified contents', async () => {
        const changed = new Uint8Array(icon);
        changed[100] ^= 1;
        for (const [path, body, type] of [
            ['/offline', offline + '<p>Unexpected content</p>', 'text/html'],
            ['/web-app-manifest-192x192.png', changed, 'image/png'],
        ] as const) {
            const response = new Response(body, { headers: { 'content-type': type } });
            await expect(worker({ path, response })).rejects.toThrow('digest mismatch');
        }
    });

    test('a damaged fallback document is never served from a restored cache', async () => {
        const w = await worker();
        shell(w.stores).set(ORIGIN + '/offline', new Response(offline.slice(0, -30), { headers: { 'content-type': 'text/html' } }));
        w.net.mockImplementationOnce(down);
        expect((await w.get('/game/401729745', nav))!.type).toBe('error');
    });

    test('a damaged cached PNG cannot win on reconnect, and the repaired copy works offline', async () => {
        const w = await worker();
        const path = '/assets/img/web-app-manifest-192x192.png';
        const damaged = new Uint8Array(icon);
        damaged[50] ^= 1;
        shell(w.stores).set(ORIGIN + path, new Response(damaged, { headers: { 'content-type': 'image/png' } }));
        w.net.mockImplementationOnce(down);
        await expect(w.get(path)).rejects.toThrow();
        expect(Buffer.from(await (await w.get(path))!.arrayBuffer())).toEqual(icon);
        expect(w.net).toHaveBeenLastCalledWith(path, { redirect: 'error', cache: 'reload' });
        w.net.mockImplementationOnce(down);
        expect(Buffer.from(await (await w.get(path))!.arrayBuffer())).toEqual(icon);
    });

    test('a cache-busted request repairs a missing icon under the canonical key', async () => {
        const w = await worker();
        const path = '/assets/img/web-app-manifest-192x192.png';
        shell(w.stores).delete(ORIGIN + path);
        await w.get(path + '?build=2');
        expect(shell(w.stores).has(ORIGIN + path)).toBe(true);
        w.net.mockImplementationOnce(down);
        const offlineIcon = await w.get(path + '?build=3');
        expect(Buffer.from(await offlineIcon!.arrayBuffer())).toEqual(icon);
    });

    test('the offline page is kept as a plain 200 copy of /offline, not /offline.html (a 307 there)', async () => {
        const w = await worker();
        const kept = shell(w.stores).get(`${ORIGIN}/offline`)!;
        expect(kept.status).toBe(200);
        expect(kept.redirected).toBe(false);
        expect(kept.headers.get('content-type')).toBe('text/html');
    });

    test('a successful challenge or private response cannot poison the script cache', async () => {
        const w = await worker();
        const url = '/assets/js-v/pwa-install.1d6828e80a5f.js';
        const source = readFileSync(new URL('../public/assets/js/pwa-install.js', import.meta.url), 'utf8');
        // Simulate an HTML challenge persisted by the previous worker.
        await w.get('/_astro/app.abc123.js');
        const cache = [...w.stores].find(([key]) => key.startsWith('gop-static-'))![1];
        cache.set(ORIGIN + url, new Response(offline, { headers: { 'content-type': 'text/html ; charset=utf-8', 'cache-control': 'public, immutable' } }));
        for (const [header, value] of [['content-type', 'text/html; charset=utf-8'],
            ['cache-control', 'immutable, private'], ['cache-control', 'no-store, immutable']]) {
            w.net.mockImplementationOnce(async () => new Response(value, {
                headers: { 'cache-control': 'public, immutable', [header]: value },
            }));
            expect(await (await w.get(url))!.text()).toBe(value);
            expect(cache.get(ORIGIN + url)?.headers.get('content-type')).toBe('text/html ; charset=utf-8');
        }
        const temporary = () => new Response(source, {
            headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=3600' },
        });
        cache.set(ORIGIN + url, temporary());
        w.net.mockImplementationOnce(async () => temporary());
        const previous = cache.get(ORIGIN + url);
        w.net.mockClear();
        await w.get(url);
        expect(w.net).toHaveBeenCalledOnce();
        expect(cache.get(ORIGIN + url)).toBe(previous);
        w.net.mockImplementationOnce(async () => new Response(source, {
            headers: { 'content-type': 'text/javascript', 'cache-control': 'public, max-age=31536000, immutable' },
        }));
        expect(await (await w.get(url))!.text()).toBe(source);
        expect(await (await w.get(url))!.text()).toBe(source);
    });

    test('a 200 HTML response cannot replace a cached image during background refresh', async () => {
        const w = await worker();
        const url = '/assets/img/logo.png';
        w.net.mockImplementationOnce(async () => new Response(new Uint8Array(icon), { headers: { 'content-type': 'image/png' } }));
        await w.get(url);
        w.net.mockImplementationOnce(async () => new Response(offline, { headers: { 'content-type': 'text/html' } }));
        await w.get(url);
        w.net.mockImplementationOnce(down);
        expect((await w.get(url))!.headers.get('content-type')).toBe('image/png');
    });

    test('offline reads reject old private finals and edge challenges, then recover on a valid refresh', async () => {
        const w = await worker();
        const url = '/game/401729745';
        w.net.mockImplementationOnce(async () => finalPage('final'));
        await w.get(url, nav);
        const cache = [...w.stores].find(([name]) => name.startsWith('gop-pages-'))![1];
        for (const headers of [{ 'cache-control': 'private' }, { 'cf-mitigated': 'challenge' }]) {
            const previous = finalPage('final');
            for (const [name, value] of Object.entries(headers)) previous.headers.set(name, value);
            cache.set(ORIGIN + url, previous);
            w.net.mockImplementationOnce(down);
            expect(await (await w.get(url, nav))!.text()).toBe(offline);
        }
        w.net.mockImplementationOnce(async () => finalPage('refreshed'));
        await w.get(url, nav);
        w.net.mockImplementationOnce(down);
        expect(await (await w.get(url, nav))!.text()).toBe('refreshed');
    });

    test('hashed static files: fetched once, then from the copy', async () => {
        const w = await worker();
        w.net.mockClear();
        await w.get('/_astro/app.abc123.js');
        await w.get('/_astro/app.abc123.js');
        expect(w.net).toHaveBeenCalledTimes(1);
    });

    test('a server error shows the kept final; a 404 stands; no copy, the error stands', async () => {
        const w = await worker();
        w.net.mockImplementationOnce(async () => finalPage('final'));
        await w.get('/game/1', nav);
        w.net.mockImplementationOnce(async () => new Response('bad gateway', { status: 502 }));
        expect(await (await w.get('/game/1', nav))!.text()).toBe('final');
        w.net.mockImplementationOnce(async () => new Response('bad gateway', { status: 502 }));
        expect((await w.get('/game/2', nav))!.status).toBe(502);
        w.net.mockImplementationOnce(async () => new Response('gone', { status: 404 }));
        expect((await w.get('/game/1', nav))!.status).toBe(404);
    });

    test('an unmarked 200 (a failed read can answer one) leaves the copy; a page that is gone drops it', async () => {
        const w = await worker();
        w.net.mockImplementationOnce(async () => finalPage('final'));
        await w.get('/game/1', nav);
        w.net.mockImplementationOnce(async () => new Response('Game Not Found', { headers: { 'content-type': 'text/html' } }));
        expect(await (await w.get('/game/1', nav))!.text()).toBe('Game Not Found');
        w.net.mockImplementationOnce(down);
        expect(await (await w.get('/game/1', nav))!.text()).toBe('final');
        w.net.mockImplementationOnce(async () => new Response('gone', { status: 404, headers: { 'content-type': 'text/html' } }));
        await w.get('/game/1', nav);
        w.net.mockImplementationOnce(down);
        expect(await (await w.get('/game/1', nav))!.text()).toBe(offline);
    });

    test('a failed write keeps the copy it would have replaced', async () => {
        const w = await worker();
        w.net.mockImplementationOnce(async () => finalPage('final v1'));
        await w.get('/game/1', nav);
        failing.put = true;
        try {
            w.net.mockImplementationOnce(async () => finalPage('final v2'));
            await w.get('/game/1', nav);
        } finally { failing.put = false; }
        w.net.mockImplementationOnce(down);
        expect(await (await w.get('/game/1', nav))!.text()).toBe('final v1');
    });

    test('a Cache Storage that fails is a miss: the network still answers', async () => {
        const w = await worker();
        failing.open = true;
        try {
            w.net.mockImplementationOnce(async () => finalPage('final'));
            expect(await (await w.get('/game/1', nav))!.text()).toBe('final');
            w.net.mockImplementationOnce(async () => new Response('js'));
            expect(await (await w.get('/_astro/app.abc123.js'))!.text()).toBe('js');
            w.net.mockImplementationOnce(async () => new Response('png'));
            expect(await (await w.get('/assets/img/logo.png'))!.text()).toBe('png');
            w.net.mockImplementationOnce(down);
            expect((await w.get('/game/1', nav))!.type).toBe('error');
        } finally { failing.open = false; }
    });

    test('a pending page-cache lookup cannot hold a live final or authoritative removal', async () => {
        const w = await worker();
        const open = w.api.open;
        for (const response of [finalPage('fresh'), new Response(null, { status: 410 })]) {
            let release!: () => void;
            const pending = new Promise<void>(resolve => { release = resolve; });
            w.api.open = async name => {
                const cache = await open(name);
                return { ...cache, match: async key => { await pending; return cache.match(key); } };
            };
            try {
                const result = w.respond('/game/1', { ...nav, preloadResponse: Promise.resolve(response) });
                expect(await result).toBe(response);
            } finally {
                release();
                await w.settle();
            }
        }
        expect(w.stores.get('gop-pages-v1')!.size).toBe(0);
    });

    test('a ready image or font wins before a suspended cache lookup resumes', async () => {
        vi.useFakeTimers();
        try {
            const w = await worker();
            const open = w.api.open;
            w.api.open = async name => ({ ...await open(name), match: () => new Promise<Response>(() => undefined) });
            for (const path of ['/assets/img/logo.svg', '/assets/fonts/site.woff2']) {
                const response = vi.fn();
                const request = w.respond(path)!.then(response);
                await vi.advanceTimersByTimeAsync(0);
                expect(response).toHaveBeenCalledOnce();
                await request;
            }
            await vi.advanceTimersByTimeAsync(3000);
            await w.settle();
        } finally { vi.useRealTimers(); }
    });

    test('a hung storage read still lets styles, images and the validated shell icon load', async () => {
        vi.useFakeTimers();
        try {
            const w = await worker();
            const open = w.api.open;
            w.api.open = async name => ({
                ...await open(name), match: () => new Promise<Response>(() => undefined),
            });
            const assets = ['/_astro/page.css', '/assets/img/logo.svg', '/assets/img/web-app-manifest-192x192.png'];
            const responses = assets.map(path => w.respond(path));
            await vi.advanceTimersByTimeAsync(3000);
            const [css, logo, shell] = await Promise.all(responses);
            expect(await css!.text()).toBe('img');
            expect(await logo!.text()).toBe('img');
            expect(Buffer.from(await shell!.arrayBuffer())).toEqual(icon);
            await w.settle();
        } finally {
            vi.useRealTimers();
        }
    });

    test('a stalled final lookup yields to the server error or the offline shell after a failed request', async () => {
        vi.useFakeTimers();
        try {
            const w = await worker();
            const open = w.api.open;
            w.api.open = async name => {
                const cache = await open(name);
                return name === 'gop-pages-v1' ? { ...cache, match: () => new Promise<Response>(() => undefined) } : cache;
            };
            const error = new Response(null, { status: 503 });
            w.net.mockRejectedValueOnce(new Error('offline'));
            const failed = w.respond('/game/1', nav)!;
            const unavailable = w.respond('/game/2', { ...nav, preloadResponse: Promise.resolve(error) });
            await vi.advanceTimersByTimeAsync(3000);
            expect(await unavailable).toBe(error);
            expect(await (await failed).text()).toBe(offline);
        } finally {
            vi.useRealTimers();
        }
    });

    test('a stalled network shows the kept final after 30 s, past an uncached render; a page with no copy keeps waiting', async () => {
        vi.useFakeTimers();
        try {
            const w = await worker();
            w.net.mockImplementationOnce(async () => finalPage('final v1'));
            await w.get('/game/1', nav);
            let late: (r: Response) => void = () => undefined;
            w.net.mockImplementationOnce(() => new Promise<Response>((resolve) => { late = resolve; }));
            w.net.mockImplementation(() => new Promise<Response>(() => undefined));
            let kept: Response | undefined;
            w.respond('/game/1', nav)!.then((r) => { kept = r; });
            let none: Response | undefined;
            w.respond('/game/2', nav)!.then((r) => { none = r; });
            await vi.advanceTimersByTimeAsync(29_000);
            expect(kept).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1_000);
            expect(await kept!.text()).toBe('final v1');
            await vi.advanceTimersByTimeAsync(60_000);
            expect(none).toBeUndefined();
            // the network's late answer still replaces the copy, for the next visit
            late(finalPage('final v2'));
            for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(1);  // not settle(): the stalled /game/2 never ends
            expect(await w.stores.get('gop-pages-v1')!.get(`${ORIGIN}/game/1`)!.clone().text()).toBe('final v2');
        } finally { vi.useRealTimers(); }
    });

    test('a verified icon can load before storage returns, but a challenge must wait for the copy', async () => {
        const path = '/assets/img/web-app-manifest-192x192.png';
        let resume!: () => void;
        const pending = new Promise<void>(resolve => { resume = resolve; });
        // The worker VM captures both timer functions at construction.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const w = await worker();
            const open = w.api.open;
            w.api.open = async name => {
                const cache = await open(name);
                return { ...cache, match: async key => { await pending; return cache.match(key); } };
            };
            let response: Response | undefined;
            w.respond(path)!.then(res => { response = res; });
            // Finish network verification without advancing the storage deadline.
            await w.settle();
            await vi.advanceTimersByTimeAsync(0);
            expect(response).toBeDefined();
            expect(Buffer.from(await response!.arrayBuffer())).toEqual(icon);
            w.net.mockImplementationOnce(async () => new Response('challenge', { status: 403 }));
            let fallback: Response | undefined;
            const answer = w.respond(path)!.then(res => { fallback = res; });
            await w.settle();
            await vi.advanceTimersByTimeAsync(0);
            expect(fallback).toBeUndefined();
            resume();
            await answer;
            expect(Buffer.from(await fallback!.arrayBuffer())).toEqual(icon);
        } finally { resume(); vi.useRealTimers(); }
    });

    test('a challenge during refresh cannot replace the installed icon', async () => {
        const w = await worker();
        const path = '/assets/img/web-app-manifest-192x192.png';
        w.net.mockImplementationOnce(async () => new Response('challenge', { headers: { 'content-type': 'text/html' } }));
        await w.get(path);
        w.net.mockImplementationOnce(down);
        const res = await w.get(path);
        expect(Buffer.from(await res!.arrayBuffer())).toEqual(icon);
    });

    test('offline, the offline page\'s icon comes from the shell copy', async () => {
        const w = await worker();
        w.net.mockImplementationOnce(down);
        const res = await w.get('/assets/img/web-app-manifest-192x192.png');
        expect(Buffer.from(await res!.arrayBuffer())).toEqual(icon);
    });

    test('kept finals are capped at 40, oldest first', async () => {
        const w = await worker();
        w.net.mockImplementation(async () => finalPage('f'));
        for (let i = 0; i < 41; i++) await w.get(`/game/${i}`, nav);
        const kept = [...w.stores.get('gop-pages-v1')!.keys()];
        expect(kept).toHaveLength(40);
        expect(kept[0]).toBe(`${ORIGIN}/game/1`);
    });
});
