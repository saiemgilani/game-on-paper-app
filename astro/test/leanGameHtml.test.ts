import { z } from 'astro/zod';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { flagSource } from '../scripts/lib/flag-sources.mjs';
import { firstRenderSpans, ladderOnly, laterSpans, LADDER_FIELDS, spansDigest } from '../src/utils/leanGameHtml';
import { withoutUsageSections } from '../src/utils/usage';
import { BOX_PERCENTILE_KEYS } from '../src/utils/binionBox';
import { CACHE_GENERATION } from '../src/resources/python';
import { PAGE_CACHE_TAG } from '../src/utils/pageCacheTag';

// 'lean-game-html' (public since 2026-12-23): a settled final's Team Stats island gets the Game box, the span keys and the ranked
// percentile columns; the other spans come from spans.json. 401729745 (2024) is a settled final.
const GAME_ID = 401729745;
const NFL_ID = 401772944;
const fixture = (file: string) => gunzipSync(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))).toString();
const apiPayload = fixture('game-401729745.json.gz');
const nflPayload = fixture('game-401772944-nfl.json.gz');
const rawSpans = vi.hoisted(() => ({ on: false }));
/** the payload with its own (unshaped) box score as two later spans */
const withRawSpans = (body: string) => {
    const g = JSON.parse(body);
    return JSON.stringify({ ...g, advBoxScoreSpans: { q1: g.advBoxScore, h1: g.advBoxScore } });
};
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const body = String(url).includes(`/cfb/${GAME_ID}/process`) ? apiPayload : String(url).includes(`/nfl/${NFL_ID}/process`) ? nflPayload : null;
        if (body === null) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(rawSpans.on ? withRawSpans(body) : body, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
// a ladder with every column the Data API serves, so the trim has something to drop
const LADDER = Array.from({ length: 3 }, (_, i) => ({
    pctile: (i + 1) / 4, season: 2024, GEI: i, EPAplay: 0.1 * i, success: 0.4 + 0.01 * i, yardsplay: 5 + i, havoc: 0.15,
    explosive: 0.1, EPAdropback: 0.2, EPArush: 0.05, yardsdropback: 6, play_stuffed: 0.2, third_down_success: 0.4,
    red_zone_success: 0.5, run_stopped: 0.3, power_success: 0.6, early_down_EPA: 0.03, dropbacks: 30,
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => LADDER,
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));
const processed = vi.hoisted(() => ({ game: null as any }));
vi.mock('../src/routes/game', async (orig) => ({
    ...(await orig<typeof import('../src/routes/game')>()),
    retrieveProcessedGameAsPage: async () => processed.game,
}));
// the game's pin as spans.json reads it now (utils/sourceOverride.ts gameSourceRead): none, unless a test sets one
const pin = vi.hoisted(() => ({ read: { source: undefined as string | undefined, unknown: false } }));
vi.mock('../src/utils/sourceOverride', async (orig) => ({
    ...(await orig<typeof import('../src/utils/sourceOverride')>()),
    gameSourceRead: async () => pin.read,
}));
// payloads a test marks as an older generation's fallback copy (resources/python.ts olderCopyMaxAge)
const olderCopies = vi.hoisted(() => new WeakSet<object>());
vi.mock('../src/resources/python', async (orig) => ({
    ...(await orig<typeof import('../src/resources/python')>()),
    olderCopyMaxAge: (g: object | null | undefined) => (g != null && olderCopies.has(g) ? 300 : null),
}));

describe('leanGameHtml', () => {
    test('ladderOnly keeps the season and every ranked column, values untouched', () => {
        const [row] = ladderOnly(LADDER as any);
        expect(Object.keys(row).sort()).toEqual([...LADDER_FIELDS].filter((f) => f in LADDER[0]).sort());
        for (const col of Object.values(BOX_PERCENTILE_KEYS)) expect(LADDER_FIELDS).toContain(col);
        for (const [k, v] of Object.entries(row)) expect(v).toBe((LADDER[0] as any)[k]);
        expect(row).not.toHaveProperty('GEI');
        expect(row).not.toHaveProperty('pctile');
    });

    test('firstRenderSpans: the Game box alone and every key in order; laterSpans: the rest', () => {
        const spans = { q1: { a: 1 }, all: { a: 0 }, h1: { a: 2 } };
        expect(firstRenderSpans(spans)).toEqual({ advBoxScoreSpans: { all: { a: 0 } }, spanKeys: ['q1', 'all', 'h1'] });
        expect(laterSpans(spans)).toEqual({ q1: { a: 1 }, h1: { a: 2 } });
        expect(firstRenderSpans({ q1: 1 })).toEqual({ advBoxScoreSpans: {}, spanKeys: ['q1'] });
    });
});

let container: AstroContainer;
let game: any;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    game = await retrieveProcessedGame(GAME_ID, 30);
    // the fixture predates per-period boxes (it carries the Game box only): give it a payload's spans, in a payload's
    // key order (2026's /game/401856682), each a copy of the Game box with a marker so a span is told from another
    const all = game.advBoxScoreSpans.all;
    game.advBoxScoreSpans = Object.fromEntries(['q1', 'q2', 'h1', 'q3', 'q4', 'h2', 'all'].map((k) => [k, k === 'all' ? all : { ...structuredClone(all), marker: k }]));
    processed.game = game;
}, 60_000);

async function page(locals: Record<string, unknown> | undefined, url = `https://gameonpaper.com/game/${GAME_ID}`, extra: Record<string, unknown> = {}) {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(GamePage, { props: { id: GAME_ID, game, ...extra }, request: new Request(url), ...(locals ? { locals: locals as any } : {}) });
}
const GEN = CACHE_GENERATION;
/** the digest the page names for `g`'s left-out spans, i.e. of spans.json's body for it */
const digestOf = (g: any) => spansDigest(JSON.stringify(laterSpans(withoutUsageSections(g.advBoxScoreSpans))));
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function teamStatsProps(html: string): Record<string, any> {
    const tag = html.match(/<astro-island[^>]*component-url="[^"]*SituationalSection[^"]*"[^>]*>/)?.[0];
    expect(tag).toBeTruthy();
    return JSON.parse(decode(tag!.match(/ props="([^"]*)"/)![1]));
}
const spanKeysOf = (game: any) => Object.keys(game.advBoxScoreSpans);

describe('the Team Stats island', () => {
    test.each([['public', undefined], ['preview', { league: 'cfb', preview: true }]])('%s, settled final: the Game box, every span key, spans.json, the ranked percentile columns only', async (_, locals) => {
        const html = await page(locals);
        const p = teamStatsProps(html);
        expect(Object.keys(p.advBoxScoreSpans[1])).toEqual(['all']);
        expect(p.spanKeys[1].map((k: any) => k[1])).toEqual(spanKeysOf(game));
        expect(spanKeysOf(game).length).toBeGreaterThan(4);
        expect(p.spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json?gen=${GEN}&h=${await digestOf(game)}`);
        const row = p.percentiles[1][0][1];
        expect(Object.keys(row).sort()).toEqual([...LADDER_FIELDS].filter((f) => f in LADDER[0]).sort());
    }, 60_000);

    test("an admin's ?admin_view= and ?flags= ride along on spansUrl, encoded, and nothing else from the URL does", async () => {
        const html = await page({ league: 'cfb', preview: true, adminAuthed: true },
            `https://gameonpaper.com/game/${GAME_ID}?admin_view=preview&flags=lean-game-html:on&x=1&spoilers=off`);
        expect(teamStatsProps(html).spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json?gen=${GEN}&h=${await digestOf(game)}&admin_view=preview&flags=lean-game-html%3Aon`);
        // the override's old name reaches spans.json as the new one, or the deferred spans 404 for a cookieless admin
        const legacy = await page({ league: 'cfb', preview: true, adminAuthed: true },
            `https://gameonpaper.com/game/${GAME_ID}?view=preview&flags=lean-game-html:on`);
        expect(teamStatsProps(legacy).spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json?gen=${GEN}&h=${await digestOf(game)}&admin_view=preview&flags=lean-game-html%3Aon`);
    }, 60_000);

    test('overridden off, or an admin ?source= render: every span and the whole ladder, no spans.json', async () => {
        const cases: [Record<string, unknown>, string?][] = [
            [{ league: 'cfb', preview: true, flagOverrides: { 'lean-game-html': false } }],
            [{ league: 'cfb', preview: true, adminAuthed: true }, `https://gameonpaper.com/game/${GAME_ID}?source=espn`],
        ];
        for (const [locals, url] of cases) {
            const p = teamStatsProps(await page(locals, url));
            expect(Object.keys(p.advBoxScoreSpans[1])).toEqual(spanKeysOf(game));
            expect(p).not.toHaveProperty('spanKeys');
            expect(p).not.toHaveProperty('spansUrl');
            expect(p.percentiles[1][0][1]).toHaveProperty('GEI');
        }
    }, 120_000);

    test("a non-admin's ?source= is ignored: still lean, since that request is cached under the clean URL's key", async () => {
        const p = teamStatsProps(await page({ league: 'cfb', preview: true }, `https://gameonpaper.com/game/${GAME_ID}?source=espn`));
        expect(p.spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json?gen=${GEN}&h=${await digestOf(game)}`);
    }, 60_000);

    test('spansUrl names the generation, the source and the spans the render read, so spans.json can refuse any other read', async () => {
        // through GameRoute, which hands GamePage the source routes/game.ts loadGameRoute read (test/sourceOverride.test.ts)
        const { default: GameRoute } = await import('../src/components/routes/GameRoute.astro');
        const html = await container.renderToString(GameRoute, {
            props: { league: 'cfb', id: String(GAME_ID), espnGame: { gamepackageJSON: { header: game.header } }, game, pregameState: false,
                gameRenderable: true, statusName: 'STATUS_FINAL', headerFallback: false, source: 'nflfastr' },
            request: new Request(`https://gameonpaper.com/game/${GAME_ID}`), locals: { league: 'cfb', preview: true } as any,
        });
        const p = teamStatsProps(html);
        const h = await digestOf(game);
        expect(h).toMatch(/^[0-9a-f]{12}$/);
        expect(p.spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json?gen=${GEN}&src=nflfastr&h=${h}`);
        // utils/cacheKey.ts keeps both in spans.json's cache key, or one cached copy would answer every generation and
        // source; and only there, so `?gen=` on the page itself is the page's cached copy, not another render
        const { keyedRequest } = await import('../src/utils/cacheKey');
        const { SPANS_DIGEST_PARAM, SPANS_GEN_PARAM, SPANS_SOURCE_PARAM } = await import('../src/routes/gameSpans');
        const keyed = (u: string) => keyedRequest(new Request(`https://gameonpaper.com${u}`)).url.replace('https://gameonpaper.com', '');
        expect([SPANS_GEN_PARAM, SPANS_SOURCE_PARAM, SPANS_DIGEST_PARAM]).toEqual(['gen', 'src', 'h']);
        expect(keyed(`/game/${GAME_ID}/spans.json?utm_source=a&src=nflfastr&spoilers=off&state=1&h=${h}&gen=${GEN}`)).toBe(`/game/${GAME_ID}/spans.json?gen=${GEN}&h=${h}&src=nflfastr`);
        expect(keyed(`/nfl/game/${GAME_ID}/spans.json?gen=${GEN}&h=${h}`)).toBe(`/nfl/game/${GAME_ID}/spans.json?gen=${GEN}&h=${h}`);
        expect(keyed(`/game/${GAME_ID}?gen=${GEN}&src=nflfastr&h=${h}&spoilers=off`)).toBe(`/game/${GAME_ID}?spoilers=off`);
    }, 60_000);

    test("a render from an older generation's copy keeps every span inline (spans.json would refuse it)", async () => {
        olderCopies.add(game);
        try {
            const p = teamStatsProps(await page({ league: 'cfb', preview: true }));
            expect(p).not.toHaveProperty('spansUrl');
            expect(Object.keys(p.advBoxScoreSpans[1])).toEqual(spanKeysOf(game));
        } finally {
            olderCopies.delete(game);
        }
    }, 60_000);

    test('the page is at least 300 KB lighter with the flag on', async () => {
        const on = await page({ league: 'cfb', preview: true });
        const off = await page({ league: 'cfb', preview: true, flagOverrides: { 'lean-game-html': false } });
        expect(off.length - on.length).toBeGreaterThan(300_000);
    }, 120_000);
});

describe('a public visitor, page to spans.json', () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] the page's own spansUrl answers every span it left out, stored as the page is`, async () => {
            const id = league === 'nfl' ? NFL_ID : GAME_ID;
            const prefix = league === 'nfl' ? '/nfl' : '';
            const { retrieveProcessedGame } = await import('../src/resources/python');
            const read: any = await retrieveProcessedGame(id, 30, league);
            const all = read.advBoxScoreSpans.all;
            read.advBoxScoreSpans = { q1: { ...structuredClone(all), marker: 'q1' }, h1: { ...structuredClone(all), marker: 'h1' }, all };
            const { default: GamePage } = await import('../src/components/game/GamePage.astro');
            const html = await container.renderToString(GamePage, { props: { id, game: read }, request: new Request(`https://gameonpaper.com${prefix}/game/${id}`), locals: { league } as any });
            const spansUrl = teamStatsProps(html).spansUrl[1];
            expect(spansUrl).toMatch(new RegExp(`^${prefix}/game/${id}/spans\\.json\\?gen=${GEN}&h=[0-9a-f]{12}$`));
            const { gameSpansRoute } = await import('../src/routes/gameSpans');
            const sets: any[] = [];
            const saved = processed.game;
            processed.game = read;
            try {
                const res = await gameSpansRoute(league)({ params: { id: String(id) }, locals: { league }, url: new URL(spansUrl, 'https://gameonpaper.com'), cache: { set: (v: unknown) => sets.push(v) } } as any);
                expect(res.status).toBe(200);
                expect(Object.keys(await res.json() as object)).toEqual(['q1', 'h1']);
                expect(sets[0].tags).toContain('game-completed');
            } finally {
                processed.game = saved;
            }
        }, 60_000);

        // A saved final names the digest of the spans as THIS code shapes them (resources/python.ts shapeProcessedGame,
        // utils/usage.ts withoutUsageSections). If this fails, the shaping changed: every final saved before the deploy
        // would answer 409 to a span pick for up to a year. Update the digest, and run purge-game-cache with
        // tags=game-completed once that deploy is out (CLAUDE.md, Feature flags). A re-recorded fixture moves it too,
        // and needs no purge.
        test(`[${league}] the shaped box scores still have the digest saved pages were built with`, async () => {
            const { retrieveProcessedGame } = await import('../src/resources/python');
            // the fixtures predate per-period boxes, so the raw payload gets its own box as q1 and h1 before it is shaped:
            // the digest is then of the later spans, the body spans.json answers
            rawSpans.on = true;
            const read: any = await retrieveProcessedGame(league === 'nfl' ? NFL_ID : GAME_ID, 30, league).finally(() => { rawSpans.on = false; });
            expect(Object.keys(read.advBoxScoreSpans)).toEqual(['q1', 'h1', 'all']);
            expect(await digestOf(read)).toBe(league === 'nfl' ? 'b452065d897f' : 'e7b493101f21');
        });
    }
});

describe('spans.json', () => {
    let sets: unknown[] = [];
    let H = '';
    beforeAll(async () => { H = await digestOf(game); });
    const call = async (locals: Record<string, unknown>, id = String(GAME_ID), query = `?gen=${GEN}&h=${H}`) => {
        const { gameSpansRoute } = await import('../src/routes/gameSpans');
        sets = [];
        const url = new URL(`https://gameonpaper.com/game/${id}/spans.json${query}`);
        return gameSpansRoute('cfb')({ params: { id }, locals, url, cache: { set: (v: unknown) => sets.push(v) } } as any);
    };
    const preview = { league: 'cfb', preview: true };

    test('flag on: every span but the Game box, as the page had them, cached as the page is', async () => {
        const res = await call(preview);
        expect(res.status).toBe(200);
        // a final's page caches for a year under game-completed (utils/config.ts), and every cached page carries
        // PAGE_CACHE_TAG: the same tags, so a purge of the page's tag reaches its spans.json too. (A preview viewer's
        // copy stays uncached: the middleware's withPreviewCacheGuard clears this, as it does the page's.)
        expect(res.headers.get('cache-control')).toBeNull();
        expect(sets).toHaveLength(1);
        expect(sets[0]).toMatchObject({ maxAge: 60 * 60 * 24 * 7 * 52 });
        expect((sets[0] as any).tags).toEqual(expect.arrayContaining(['game-completed', PAGE_CACHE_TAG]));
        const body = z.record(z.string(), z.looseObject({ marker: z.string().optional() })).parse(await res.json());
        const { withoutUsageSections } = await import('../src/utils/usage');
        const all = withoutUsageSections(game.advBoxScoreSpans);
        expect(Object.keys(body)).toEqual(spanKeysOf(game).filter((k) => k !== 'all'));
        expect(body.q1).toEqual(JSON.parse(JSON.stringify(all.q1)));
        expect(body.q1.marker).toBe("q1");
    });

    test('bound to its render: another generation, an older copy, or another source than the page read is a 409, never stored', async () => {
        const stale = async (query: string) => {
            const res = await call(preview, String(GAME_ID), query);
            expect(res.status, query).toBe(409);
            expect(res.headers.get('cache-control')).toBe('no-store');
            expect(sets).toEqual([]);
        };
        // a page cached before a CACHE_GENERATION bump (or a URL with none) pairs its Game box with no newer read
        await stale(`?gen=${Number(GEN) - 1}&h=${H}`);
        await stale(`?h=${H}`);
        await stale(`?gen=${GEN}`);
        // a repeat would be another cache key, and another full read, for the same answer
        await stale(`?gen=${GEN}&gen=${GEN}&h=${H}`);
        await stale(`?gen=${GEN}&h=${H}&h=${H}`);
        await stale(`?gen=${GEN}&h=${H}&src=&src=`);
        // the same generation and source, but not the spans the page read: a settled copy rewritten in place (packs-backfill
        // --stale), or a pin re-processed by a newer processor
        await stale(`?gen=${GEN}&h=000000000000`);
        const before = processed.game;
        try {
            processed.game = { ...before, advBoxScoreSpans: { ...before.advBoxScoreSpans, q1: { ...before.advBoxScoreSpans.q1, marker: 'rewritten' } } };
            await stale(`?gen=${GEN}&h=${H}`);
        } finally {
            processed.game = before;
        }
        const saved = pin.read;
        try {
            // the page read the default but the game is pinned now ('source-switch'), or the pin changed
            pin.read = { source: 'nflfastr', unknown: false };
            await stale(`?gen=${GEN}&h=${H}`);
            await stale(`?gen=${GEN}&h=${H}&src=espn`);
            expect((await call(preview, String(GAME_ID), `?gen=${GEN}&h=${H}&src=nflfastr`)).status).toBe(200);
            // the pin was removed since the page read it
            pin.read = { source: undefined, unknown: false };
            await stale(`?gen=${GEN}&h=${H}&src=nflfastr`);
            // the pin could not be read: a page that named one cannot be checked (503, retried on the next pick);
            // one that named none gets the default, uncached, since the read was a guess
            pin.read = { source: undefined, unknown: true };
            const named = await call(preview, String(GAME_ID), `?gen=${GEN}&h=${H}&src=nflfastr`);
            expect(named.status).toBe(503);
            const none = await call(preview);
            expect(none.status).toBe(200);
            expect(none.headers.get('cache-control')).toBe('no-store');
            expect(sets).toEqual([]);
        } finally {
            pin.read = saved;
        }
        // the processor could not build the game again and the read fell back to an older generation's copy
        olderCopies.add(processed.game);
        try {
            await stale(`?gen=${GEN}&h=${H}`);
        } finally {
            olderCopies.delete(processed.game);
        }
    });

    test('flag off, a bad id, or no game: 404, never stored', async () => {
        for (const [locals, id] of [[{ league: 'cfb', flagOverrides: { 'lean-game-html': false } }, String(GAME_ID)], [{ league: 'cfb', preview: false }, 'x1']] as const) {
            const res = await call(locals, id);
            expect(res.status).toBe(404);
            expect(res.headers.get('cache-control')).toBe('no-store');
        }
        const saved = processed.game;
        processed.game = null;
        try {
            expect((await call({ league: 'cfb', preview: true })).status).toBe(404);
        } finally {
            processed.game = saved;
        }
    });

    test('a game that is not a settled final (yesterday\'s, or live): 404, as the page keeps its spans inline', async () => {
        const saved = processed.game;
        const comp = saved.header.competitions[0];
        try {
            for (const c of [{ ...comp, date: new Date(Date.now() - 86_400_000).toISOString() }, { ...comp, status: { ...comp.status, type: { ...comp.status.type, completed: false } } }]) {
                processed.game = { ...saved, header: { ...saved.header, competitions: [c] } };
                expect((await call({ league: 'cfb', preview: true })).status).toBe(404);
            }
        } finally {
            processed.game = saved;
        }
    });
});

describe('demoting the flag', () => {
    test('is a written step: purge-game-cache with tags=game-completed, in CLAUDE.md and beside the flag', () => {
        // a final page cached with the flag on keeps loading spans.json for a year, and spans.json is 404 with it off
        const md = readFileSync(new URL('../../CLAUDE.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
        const step = md.split('\n\n').find((p) => p.startsWith('Demoting a game-page flag'));
        expect(step).toBeTruthy();
        for (const s of ['`purge-game-cache`', '`tags=game-completed`', "`'lean-game-html'`", "`'lean-game-css'`", '--prune']) expect(step).toContain(s);
        const workflow = readFileSync(new URL('../../.github/workflows/purge-game-cache.yml', import.meta.url), 'utf8');
        expect(workflow).toContain('tags=game-completed');
        const features = flagSource().replace(/\r\n/g, '\n');
        const comment = features.slice(features.indexOf('// Phone LCP step 2'), features.indexOf("'lean-game-html':"));
        expect(comment).toContain('purge-game-cache with tags=game-completed');
    });
});
