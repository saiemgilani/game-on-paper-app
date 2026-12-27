import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { env } from 'cloudflare:workers';

// L-sources: a durable per-game source override ("keeps a game on a different
// source until the override is removed"). Pinned in KV, honoured by every path
// that processes the game wherever 'source-switch' is on, inert where it is
// off, and set/removed only through the audited admin endpoint.


type Responder = (url: string) => Response;
const ok = () => new Response(JSON.stringify(processedPayload()), { status: 200 });
let respond: Responder = ok;
const calls: { url: string; init: any }[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init: any) => {
        calls.push({ url: String(url), init });
        return respond(String(url));
    },
}));

let guardedPage: any = null;
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => ({ page: guardedPage, regressed: false, reason: null }),
}));

const HEADER = {
    id: '401772944',
    competitions: [{
        date: '2025-11-02T17:00Z',
        status: { type: { name: 'STATUS_FINAL', completed: true, state: 'post', detail: 'Final', description: 'Final' } },
        competitors: [
            { score: '24', team: { id: '7', abbreviation: 'HOME', location: 'Home', displayName: 'Home Team' } },
            { score: '17', team: { id: '13', abbreviation: 'AWAY', location: 'Away', displayName: 'Away Team' } },
        ],
        broadcasts: [],
    }],
};
const processedPayload = () => ({
    plays: [{ id: '1', scoringPlay: false, winProbability: { before: 0.5, after: 0.6, added: 0.1 } }],
    advBoxScore: { team: [{}, {}] },
    drives: { previous: [{}] },
    teamInfo: { home: { id: '7', abbreviation: 'HOME' }, away: { id: '13', abbreviation: 'AWAY' } },
    header: HEADER,
});
const PIN = { source: 'shield', actor: 'saiem', set_at: '2026-11-01T20:00:00.000Z' };

// A real-enough KV: the stub is an always-miss, these tests need it to hold values.
const kv = new Map<string, { value: string; metadata?: unknown }>();
const readKV = async (k: string, type?: string) => {
    const hit = kv.get(k);
    return hit ? (type === 'json' ? JSON.parse(hit.value) : hit.value) : null;
};
beforeEach(() => {
    calls.length = 0; guardedPage = { gameId: 401772944, gamepackageJSON: { header: HEADER } }; respond = ok; kv.clear();
    vi.spyOn(env.ESPN_API_CACHE, 'get').mockImplementation(readKV as any);
    vi.spyOn(env.ESPN_API_CACHE, 'put').mockImplementation((async (k: string, value: string, opts?: any) => {
        kv.set(k, { value, metadata: opts?.metadata });
    }) as any);
    vi.spyOn(env.ESPN_API_CACHE, 'delete').mockImplementation((async (k: string) => { kv.delete(k); }) as any);
    env.ESPN_API_CACHE.list = (async ({ prefix }: { prefix: string }) => ({
        keys: [...kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([name, v]) => ({ name, metadata: v.metadata })),
        list_complete: true,
    })) as typeof env.ESPN_API_CACHE.list;
});
afterEach(() => { vi.restoreAllMocks(); });
const pin = (league = 'nfl', id = '401772944') => kv.set(`source-override:${league}:${id}`, { value: JSON.stringify(PIN), metadata: PIN });

function fakeAstro(url: string, locals: Record<string, unknown>) {
    const headers = new Headers();
    return {
        params: { id: '401772944' }, locals, url: new URL(url), response: { headers },
        cache: { set: () => {} }, redirect: (l: string) => l,
    } as any;
}
const processCalls = () => calls.filter((c) => c.url.includes('/process'));

describe('effectiveSource', () => {
    test("an admin's explicit ?source= beats the pin, and espn means the default path", async () => {
        const { effectiveSource } = await import('../src/utils/sourceOverride');
        expect(effectiveSource(null, null)).toBeUndefined();
        expect(effectiveSource(null, PIN)).toBe('shield');
        expect(effectiveSource('cbs', PIN)).toBe('cbs');
        expect(effectiveSource('espn', PIN)).toBeUndefined();
        expect(effectiveSource(null, { ...PIN, source: 'espn' })).toBeUndefined();
    });

    test('with the flag off the pin is never even read', async () => {
        const { gameSource } = await import('../src/utils/sourceOverride');
        pin();
        expect(await gameSource('nfl', '401772944', false)).toBeUndefined();
        expect(env.ESPN_API_CACHE.get).not.toHaveBeenCalled();
    });

    test('a KV failure is no pin, not a broken page', async () => {
        const { gameSource } = await import('../src/utils/sourceOverride');
        vi.mocked(env.ESPN_API_CACHE.get).mockRejectedValue(new Error('kv down'));
        expect(await gameSource('nfl', '401772944', true)).toBeUndefined();
    });

    test('gameSourceRead says when the pin could not be read, so the caller can keep the guess out of the cache', async () => {
        const { gameSourceRead } = await import('../src/utils/sourceOverride');
        pin();
        expect(await gameSourceRead('nfl', '401772944', true)).toEqual({ source: 'shield', unknown: false });
        expect(await gameSourceRead('nfl', '401772944', true, 'cbs')).toEqual({ source: 'cbs', unknown: false });
        expect(await gameSourceRead('nfl', '401772944', false)).toEqual({ source: undefined, unknown: false });
        vi.mocked(env.ESPN_API_CACHE.get).mockRejectedValue(new Error('kv down'));
        expect(await gameSourceRead('nfl', '401772944', true)).toEqual({ source: undefined, unknown: true });
        // an admin's explicit ?source= needs no pin read, so a KV failure leaves it known
        expect(await gameSourceRead('nfl', '401772944', true, 'cbs')).toEqual({ source: 'cbs', unknown: false });
    });
});

describe('the game page honours the pin', () => {
    test('flag off: a pinned game sends the request it sends today', async () => {
        pin();
        const { loadGameRoute } = await import('../src/routes/game');
        const r: any = await loadGameRoute(fakeAstro('https://gameonpaper.com/nfl/game/401772944', { flagOverrides: { 'source-switch': false } }), 'nfl');
        expect(r.source).toBeUndefined();
        expect(processCalls()[0].url).toMatch(/\/nfl\/401772944\/process$/);
    });

    test('flag on, no admin session: every viewer gets the pinned source, on its own cache key', async () => {
        pin();
        const { loadGameRoute } = await import('../src/routes/game');
        const r: any = await loadGameRoute(fakeAstro('https://gameonpaper.com/nfl/game/401772944', { preview: true }), 'nfl');
        expect(r.gameRenderable).toBe(true);
        // and the page is told, so spans.json is bound to it (routes/gameSpans.ts spansBinding)
        expect(r.source).toBe('shield');
        expect(processCalls()[0].url).toMatch(/\/nfl\/401772944\/process\?source=shield$/);
        expect(processCalls()[0].init.cf.cacheKey).toContain('&source=shield');
    });

    test("a viewer's ?source= is ignored without an admin session; the pin still decides", async () => {
        pin();
        const { loadGameRoute } = await import('../src/routes/game');
        await loadGameRoute(fakeAstro('https://gameonpaper.com/nfl/game/401772944?source=cbs', { preview: true }), 'nfl');
        expect(processCalls()[0].url).toMatch(/\?source=shield$/);
    });

    test('an admin can still look at ESPN on a pinned game', async () => {
        pin();
        const { loadGameRoute } = await import('../src/routes/game');
        await loadGameRoute(fakeAstro('https://gameonpaper.com/nfl/game/401772944?source=espn', { preview: true, adminAuthed: true }), 'nfl');
        expect(processCalls()[0].url).toMatch(/\/process$/);
    });

    test('a pin the deploy no longer serves (400) falls back to ESPN instead of taking the page down', async () => {
        pin();
        respond = (url) => url.includes('source=') ? new Response('unknown source', { status: 400 }) : ok();
        const { loadGameRoute } = await import('../src/routes/game');
        const r: any = await loadGameRoute(fakeAstro('https://gameonpaper.com/nfl/game/401772944', { preview: true }), 'nfl');
        expect(r.gameRenderable).toBe(true);
        expect(processCalls().map((c) => c.url.split('/process')[1])).toEqual(['?source=shield', '']);
    });

    test("an admin's explicit ?source= that the processor refuses (400) is an error, never ESPN under that source's label", async () => {
        respond = (url) => url.includes('source=') ? new Response('unknown source', { status: 400 }) : ok();
        const { loadGameRoute } = await import('../src/routes/game');
        const r: any = await loadGameRoute(fakeAstro('https://gameonpaper.com/nfl/game/401772944?source=cbs', { preview: true, adminAuthed: true }), 'nfl');
        expect(r.game).toBeNull();
        expect(processCalls().map((c) => c.url.split('/process')[1])).toEqual(['?source=cbs']);
    });

    test('a processor outage (busy after its retries) renders as a 503 with Retry-After, never cached', async () => {
        respond = (url) => url.includes('/process') ? new Response('{"status":"busy"}', { status: 503 }) : ok();
        vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0; }) as any);
        const { loadGameRoute } = await import('../src/routes/game');
        const astro = fakeAstro('https://gameonpaper.com/nfl/game/401772944', {});
        const r: any = await loadGameRoute(astro, 'nfl');
        expect(r.game).toBeNull();
        expect(processCalls()).toHaveLength(5);
        expect(astro.response.status).toBe(503);
        expect(astro.response.headers.get('Retry-After')).toBe('60');
        expect(astro.response.headers.get('Cache-Control')).toBe('no-store');
    });

    test('a pin KV could not read renders from the default source but is never cached (a pinned final would keep ESPN for a year)', async () => {
        vi.mocked(env.ESPN_API_CACHE.get).mockImplementation((async (k: string, type?: string) => {
            if (k.startsWith('source-override:')) throw new Error('kv down');
            return readKV(k, type);
        }) as any);
        const { loadGameRoute } = await import('../src/routes/game');
        const sets: unknown[] = [];
        const astro = { ...fakeAstro('https://gameonpaper.com/nfl/game/401772944', { preview: true }), cache: { set: (v: unknown) => sets.push(v) } };
        const r: any = await loadGameRoute(astro, 'nfl');
        expect(r.gameRenderable).toBe(true);
        expect(processCalls()[0].url).toMatch(/\/nfl\/401772944\/process$/);
        expect(sets).toEqual([false]);
        expect(astro.response.headers.get('Cache-Control')).toBe('no-store');
        // the same read with KV up caches as usual
        vi.mocked(env.ESPN_API_CACHE.get).mockImplementation(readKV as any);
        const sets2: unknown[] = [];
        const astro2 = { ...fakeAstro('https://gameonpaper.com/nfl/game/401772944', { preview: true }), cache: { set: (v: unknown) => sets2.push(v) } };
        await loadGameRoute(astro2, 'nfl');
        expect(sets2).toHaveLength(1);
        expect(sets2[0]).not.toBe(false);
    });

    test('a share card whose pin KV could not read is served but neither kept nor cached', async () => {
        const { shareCardRoute, cardKey } = await import('../src/routes/shareCard');
        const png = new Uint8Array([137, 80, 78, 71]).buffer;
        const key = cardKey('nfl', '401772944', 'final', 'full');
        vi.mocked(env.ESPN_API_CACHE.get).mockImplementation((async (k: string) => {
            if (k.startsWith('source-override:')) throw new Error('kv down');
            return k === key ? png : null;
        }) as any);
        const sets: unknown[] = [];
        const res = await shareCardRoute('nfl')({ params: { id: '401772944' }, url: new URL('https://gameonpaper.com/nfl/game/401772944/card.png'), locals: { preview: true }, cache: { set: (v: unknown) => sets.push(v) } } as any);
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(sets).toEqual([false]);
    });

    test('the page holds a processor 404 ten minutes for a final two days old, a second for a fresh final or a live game', async () => {
        const { loadGameRoute } = await import('../src/routes/game');
        const held = async (date: string, completed: boolean) => {
            calls.length = 0;
            const comp = { ...HEADER.competitions[0], date, status: { type: { ...HEADER.competitions[0].status.type, completed } } };
            guardedPage = { gameId: 401772944, gamepackageJSON: { header: { ...HEADER, competitions: [comp] } } };
            await loadGameRoute(fakeAstro('https://gameonpaper.com/nfl/game/401772944', {}), 'nfl');
            return processCalls()[0].init.cf.cacheTtlByStatus[404];
        };
        expect(await held('2025-11-02T17:00Z', true)).toBe(600);
        expect(await held(new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(), true)).toBe(1);
        expect(await held('2025-11-02T17:00Z', false)).toBe(1);
    });

    test('the share card asks for the same request, so it shares the page entry', async () => {
        const { retrieveCardPage } = await import('../src/resources/python');
        await retrieveCardPage('401772944', 'nfl', 30, 'shield');
        expect(processCalls()[0].url).toMatch(/\/nfl\/401772944\/process\?source=shield$/);
        expect(processCalls()[0].init.cf.cacheKey).toContain('&source=shield');
    });

    test('a retired pin (400) falls back to ESPN for the share card and the QA badge too', async () => {
        respond = (url) => url.includes('source=') ? new Response('unknown source', { status: 400 }) : ok();
        const { retrieveCardPage, retrieveProcessedGame } = await import('../src/resources/python');
        expect(await retrieveCardPage('401772944', 'nfl', 30, 'shield', true)).not.toBeNull();
        // liveQa reads through retrieveProcessedGame
        expect((await retrieveProcessedGame('401772944', 30, 'nfl', 'shield', true)).plays).toHaveLength(1);
        expect(processCalls().map((c) => c.url.split('/process')[1])).toEqual(['?source=shield', '', '?source=shield', '']);
    });

    test('without the pin flag a refused source throws: the fallback is for pins only', async () => {
        respond = (url) => url.includes('source=') ? new Response('unknown source', { status: 400 }) : ok();
        const { retrieveCardPage, retrieveProcessedGame } = await import('../src/resources/python');
        await expect(retrieveProcessedGame('401772944', 30, 'nfl', 'shield')).rejects.toThrow();
        // retrieveCardPage fails open to null rather than drawing ESPN's game as this source's
        expect(await retrieveCardPage('401772944', 'nfl', 30, 'shield')).toBeNull();
        expect(processCalls().map((c) => c.url.split('/process')[1])).toEqual(['?source=shield', '?source=shield']);
    });

    test('any other processor failure on a pinned source is not papered over', async () => {
        respond = (url) => url.includes('source=') ? new Response('boom', { status: 500 }) : ok();
        const { retrieveProcessedGame } = await import('../src/resources/python');
        await expect(retrieveProcessedGame('401772944', 30, 'nfl', 'shield', true)).rejects.toThrow();
        expect(processCalls()).toHaveLength(1);
    });

    test('a kept share card is keyed per source, the ESPN key unchanged', async () => {
        const { cardKey } = await import('../src/routes/shareCard');
        const espn = cardKey('nfl', 1, 'final', 'full');
        expect(cardKey('nfl', 1, 'final', 'full', undefined)).toBe(espn);
        expect(cardKey('nfl', 1, 'final', 'full', 'shield')).toBe(`${espn}:shield`);
    });

    test('the registry lookup is timeboxed, so a stalled processor cannot hang a pin', async () => {
        respond = () => new Response(JSON.stringify({ sources: ['espn'] }), { status: 200 });
        const { retrieveGameSources } = await import('../src/resources/python');
        await retrieveGameSources('401772944', 'nfl');
        expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
    });
});

describe('POST /admin/api/source-override', () => {
    const registry = () => new Response(JSON.stringify({ game_id: '401772944', sources: ['espn', 'shield', 'cbs'] }), { status: 200 });
    async function post(body: unknown, contentType = 'application/json', invalidate?: (o: unknown) => Promise<void>) {
        const { POST } = await import('../src/pages/admin/api/source-override');
        const { gopStorage, createCollector } = await import('../src/utils/telemetry');
        const invalidated: unknown[] = [];
        const collector = createCollector();
        const res = await gopStorage.run(collector, () => (POST as any)({
            request: new Request('https://gameonpaper.com/admin/api/source-override',
                { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': contentType } }),
            locals: { adminAuthed: true, adminActor: 'saiem' },
            cache: { invalidate: invalidate ?? (async (o: unknown) => { invalidated.push(o); }), set: () => {} },
        }));
        return { res: res as Response, json: await (res as Response).json() as Record<string, any>, invalidated, audit: collector.events.filter((e) => e.table === 'admin_audit') };
    }

    test('rejects anything that is not a known league, a game id and a source, and audits each refusal', async () => {
        for (const body of [{ league: 'nba', id: '401772944', source: 'shield' }, { league: 'nfl', id: '12', source: 'shield' },
            { league: 'nfl', id: '401772944', source: 5 }, { league: 'nfl', id: '401772944', source: 'espn' }]) {
            const { res, audit } = await post(body);
            expect(res.status).toBe(400);
            expect(audit).toHaveLength(1);
            expect(audit[0].row).toMatchObject({ action: 'source-override', ok: false, actor: 'saiem' });
        }
        expect(kv.size).toBe(0);
    });

    test('takes application/json only: a form-type body, which a cross-site page can send without a preflight, is refused', async () => {
        respond = registry;
        for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', '']) {
            const { res, audit } = await post({ league: 'nfl', id: '401772944', source: 'shield' }, type);
            expect(res.status).toBe(415);
            expect(audit[0].row).toMatchObject({ ok: false });
        }
        expect(kv.size).toBe(0);
        expect(calls).toHaveLength(0);   // refused before the registry is even asked
    });

    test('a failed purge is reported and audited as not ok; the pin itself stands', async () => {
        respond = registry;
        const { json, audit } = await post({ league: 'nfl', id: '401772944', source: 'shield' }, 'application/json',
            async () => { throw new Error('no cache provider'); });
        expect(json).toMatchObject({ ok: true, purged: false });
        expect(kv.has('source-override:nfl:401772944')).toBe(true);
        expect(audit[0].row).toMatchObject({ ok: false, detail: 'nfl:401772944 shield (page purge failed)' });
    });

    test('on Workers the purge is called directly, so one that resolves { success: false } is reported, not read as done', async () => {
        const { cache } = await import('cloudflare:workers') as any;
        const tags: string[][] = [];
        try {
            cache.purge = async (o: { tags: string[] }) => { tags.push(o.tags); return { success: false, errors: [{ code: 1134 }] }; };
            respond = registry;
            const { json, invalidated, audit } = await post({ league: 'nfl', id: '401772944', source: 'shield' });
            expect(invalidated).toEqual([]);
            expect(tags).toEqual([['/nfl/game/401772944', '/nfl/game/401772944/card.png', '/nfl/game/401772944/spans.json'].map((p) => `astro-path:${p}`)]);
            expect(json).toMatchObject({ ok: true, purged: false });
            expect(audit[0].row).toMatchObject({ ok: false });
            cache.purge = async () => ({ success: true });
            respond = registry;
            expect((await post({ league: 'nfl', id: '401772944', source: 'cbs' })).json.purged).toBe(true);
        } finally {
            delete cache.purge;
        }
    });

    test("with 'queue-purges' on, a purge that fails is queued: the pin reads as saved, and the answer and the audit say its page is still to clear", async () => {
        const { cache, env: workerEnv } = await import('cloudflare:workers') as any;
        const { queues } = await import('./helpers/queues');
        const sent = queues.on('purge', workerEnv);
        try {
            cache.purge = async () => ({ success: false, errors: [{ code: 1134 }] });
            respond = registry;
            const { json, audit } = await post({ league: 'nfl', id: '401772944', source: 'shield' });
            expect(json).toMatchObject({ ok: true, purged: true, queued: true });
            expect(sent.map((s) => s.body)).toEqual([{ tags: ['/nfl/game/401772944', '/nfl/game/401772944/card.png', '/nfl/game/401772944/spans.json'].map((p) => `astro-path:${p}`) }]);
            expect(audit[0].row).toMatchObject({ ok: true, detail: 'nfl:401772944 shield (page purge queued)' });
            cache.purge = async () => ({ success: true });
            respond = registry;
            expect((await post({ league: 'nfl', id: '401772944', source: 'cbs' })).json).not.toHaveProperty('queued');
            expect(sent).toHaveLength(1); // only what failed
        } finally { delete cache.purge; queues.off(); }
    });

    test("rejects a source outside the game's registry, and audits the attempt", async () => {
        respond = registry;
        const { res, audit } = await post({ league: 'nfl', id: '401772944', source: 'yahoo' });
        expect(res.status).toBe(400);
        expect(kv.size).toBe(0);
        expect(audit[0].row).toMatchObject({ action: 'source-override', ok: false, actor: 'saiem' });
    });

    test('pins durably, purges the page, its card and its spans.json, and audits who did it', async () => {
        respond = registry;
        const { res, json, invalidated, audit } = await post({ league: 'nfl', id: '401772944', source: 'shield' });
        expect(res.status).toBe(200);
        expect(json.ok).toBe(true);
        expect(env.ESPN_API_CACHE.put).toHaveBeenCalledWith('source-override:nfl:401772944', expect.any(String), expect.objectContaining({ metadata: expect.objectContaining({ source: 'shield', actor: 'saiem' }) }));
        // no expirationTtl: it lasts until removed
        expect(vi.mocked(env.ESPN_API_CACHE.put).mock.calls[0][2]).not.toHaveProperty('expirationTtl');
        expect(invalidated).toEqual([{ path: '/nfl/game/401772944' }, { path: '/nfl/game/401772944/card.png' }, { path: '/nfl/game/401772944/spans.json' }]);
        expect(json.purged).toBe(true);
        expect(audit[0].row).toMatchObject({ action: 'source-override', detail: 'nfl:401772944 shield', ok: true, actor: 'saiem' });
    });

    test('a cfb game purges the unprefixed page', async () => {
        respond = registry;
        const { invalidated } = await post({ league: 'cfb', id: '401772944', source: 'shield' });
        expect(invalidated[0]).toEqual({ path: '/game/401772944' });
    });

    test('lists every pin from metadata, and removing one deletes it and is audited', async () => {
        respond = registry;
        await post({ league: 'nfl', id: '401772944', source: 'shield' });
        const { GET } = await import('../src/pages/admin/api/source-override');
        const listed = await (await (GET as any)({})).json();
        expect(listed.overrides).toEqual([{ league: 'nfl', game_id: '401772944', source: 'shield', actor: 'saiem', set_at: expect.any(String) }]);
        const { json, audit } = await post({ league: 'nfl', id: '401772944', source: null });
        expect(json.ok).toBe(true);
        expect(kv.size).toBe(0);
        expect(audit[0].row).toMatchObject({ detail: 'nfl:401772944 removed', ok: true });
    });

    test('a list cut at the cap says so instead of passing as complete', async () => {
        env.ESPN_API_CACHE.list = (async () => ({
            keys: Array.from({ length: 1000 }, (_, i) => ({ name: `source-override:cfb:40000${i}`, metadata: PIN })),
            list_complete: false, cursor: 'next',
        })) as typeof env.ESPN_API_CACHE.list;
        const { GET } = await import('../src/pages/admin/api/source-override');
        const listed = await (await (GET as any)({})).json();
        expect(listed.overrides).toHaveLength(2000);
        expect(listed.truncated).toBe(true);
    });

    test('a KV failure on the list is a 500 with ok:false, not an empty list', async () => {
        env.ESPN_API_CACHE.list = async () => { throw new Error('kv down'); };
        const { GET } = await import('../src/pages/admin/api/source-override');
        const res = await (GET as any)({});
        expect(res.status).toBe(500);
        expect((await res.json()).ok).toBe(false);
    });
});

describe('purge-game, the re-purge the pin docs send admins to', () => {
    async function purge(query: string) {
        const { POST } = await import('../src/pages/admin/api/purge-game');
        const invalidated: unknown[] = [];
        const res = await (POST as any)({
            url: new URL(`https://gameonpaper.com/admin/api/purge-game?${query}`),
            request: new Request(`https://gameonpaper.com/admin/api/purge-game?${query}`, { method: 'POST' }),
            locals: { adminAuthed: true, adminActor: 'saiem' },
            cache: { invalidate: async (o: unknown) => { invalidated.push(o); }, set: () => {} },
        });
        return { res: res as Response, invalidated };
    }

    test("an id purges both leagues' share cards along with the pages", async () => {
        const { res, invalidated } = await purge('ids=401772944');
        expect(res.status).toBe(200);
        expect(invalidated).toEqual(expect.arrayContaining([
            { path: '/game/401772944' }, { path: '/nfl/game/401772944' },
            { path: '/game/401772944/card.png' }, { path: '/nfl/game/401772944/card.png' },
        ]));
    });

    test('a path purge of card.png reaches its ?state= / ?variant= copies (the adapter tags by pathname)', async () => {
        // @astrojs/cloudflare tags every cached response with its URL's PATHNAME, query dropped, and
        // invalidate({ path }) purges that tag: one purge covers every query copy. Pinned here so an
        // adapter upgrade that starts keying on the query fails this rather than leaving stale cards.
        const { default: factory } = await import('@astrojs/cloudflare/cache/provider');
        const { collectInvalidationTags } = await import('astro/cache/provider-utils');
        const provider = (factory as any)();
        const purgeTag = collectInvalidationTags({ path: '/nfl/game/401772944/card.png' })[0];
        for (const q of ['', '?state=final', '?state=live&variant=spoilerfree']) {
            const headers: Headers = provider.setHeaders({ maxAge: 60, tags: ['share-card'] },
                new Request(`https://gameonpaper.com/nfl/game/401772944/card.png${q}`));
            expect(headers.get('Cache-Tag')!.split(',')).toEqual(expect.arrayContaining(['share-card', purgeTag]));
        }
    });

    test("the share-card tag is purgeable (the route caches every card under it)", async () => {
        const { res, invalidated } = await purge('tags=share-card');
        expect(res.status).toBe(200);
        expect(invalidated).toEqual([{ tags: ['share-card'] }]);
    });
});

describe('the pin controls in the admin tools', () => {
    let container: AstroContainer;
    beforeAll(async () => {
        container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    });
    const render = async (locals: Record<string, unknown>, search = '', game: any = processedPayload()) => {
        // no render may reach the API: the registry falls back to ESPN alone and the compare panel to empty
        respond = (url) => { throw new Error(`unexpected fetch in test: ${url}`); };
        const { default: AdminGameTools } = await import('../src/components/game/AdminGameTools.astro');
        return container.renderToString(AdminGameTools, {
            props: { game },
            request: new Request(`https://gameonpaper.com/nfl/game/401772944${search}`),
            locals: { league: 'nfl', ...locals } as any,
        });
    };

    test('nobody without an admin session sees a pin control or its script', async () => {
        pin();
        const html = await render({ preview: true });
        expect(html).not.toContain('data-admin-source-pin');
        expect(html).not.toContain('source-override');
    });

    test('a pinned game shows the pin and an Unpin button', async () => {
        pin();
        const html = await render({ preview: true, adminAuthed: true });
        expect(html).toContain('Pinned: shield');
        expect(html).toContain('data-pin=""');
        expect(html).not.toContain('Pin shield');
    });

    test('a pin the processor refused (ESPN fallback, no provenance) says so and draws no ESPN-vs-ESPN compare', async () => {
        pin();
        const html = await render({ preview: true, adminAuthed: true });
        expect(html).toContain('pin not served, showing ESPN');
        expect(html).not.toContain('data-admin-source-compare');
    });

    test('a pin the processor served (provenance says so) keeps its compare panel and no notice', async () => {
        pin();
        const served = { ...processedPayload(), provenance: { source: 'shield', requested: 'shield', fallback_used: false, contract_version: null, contract_sha: null } };
        const html = await render({ preview: true, adminAuthed: true }, '', served);
        expect(html).toContain('data-admin-source-compare');
        expect(html).not.toContain('pin not served');
    });

    test('viewing an unpinned alternate source offers to pin it', async () => {
        const html = await render({ preview: true, adminAuthed: true }, '?source=cbs');
        expect(html).toContain('data-pin="cbs"');
        expect(html).not.toContain('>Unpin<');
    });

    test('a press says what became of the page: cleared goes on at once, queued says so first, failed stays', async () => {
        const html = await render({ preview: true, adminAuthed: true }, '?source=cbs');
        const script = html.match(/<script>([^<]*data-admin-source-pin[\s\S]*?)<\/script>/)![1];
        const press = async (answer: Record<string, unknown>) => {
            let click = async () => {};
            const steps: string[] = [];
            const button = { dataset: { pin: 'cbs' } as Record<string, string>, disabled: false, closest: () => ({ dataset: { league: 'nfl', id: '1', home: '/home' } }),
                addEventListener: (_: string, f: () => Promise<void>) => { click = f; }, set textContent(t: string) { steps.push(t); } };
            new Function('document', 'window', 'fetch', 'setTimeout', script)({ querySelectorAll: () => [button] },
                { location: { set href(to: string) { steps.push(to); } } }, async () => Response.json({ ok: true, ...answer }), (done: () => void) => done());
            await click();
            return steps;
        };
        expect(await press({ purged: true })).toEqual(['/home']);
        expect(await press({ purged: true, queued: true })).toEqual(['Saved; visitors see it in a few minutes', '/home']);
        expect(await press({ purged: false })).toEqual(['Saved; purge failed: use Purge on /admin']);
    });

    test('an unpinned ESPN view offers nothing', async () => {
        const html = await render({ preview: true, adminAuthed: true });
        expect(html).not.toContain('data-admin-source-pin');
    });
});
