import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { firstRenderSpans, ladderOnly, laterSpans, LADDER_FIELDS } from '../src/utils/leanGameHtml';
import { BOX_PERCENTILE_KEYS } from '../src/utils/binionBox';

// 'lean-game-html' (preview): a settled final's Team Stats island gets the Game box, the span keys and the ranked
// percentile columns; the other spans come from spans.json. 401729745 (2024) is a settled final.
const GAME_ID = 401729745;
const apiPayload = gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString();
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${GAME_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(apiPayload, { status: 200, headers: { 'content-type': 'application/json' } });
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
vi.mock('../src/utils/sourceOverride', async (orig) => ({
    ...(await orig<typeof import('../src/utils/sourceOverride')>()),
    gameSource: async () => undefined,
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

async function page(locals: Record<string, unknown> | undefined, url = `https://gameonpaper.com/game/${GAME_ID}`) {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(GamePage, { props: { id: GAME_ID, game }, request: new Request(url), ...(locals ? { locals: locals as any } : {}) });
}
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function teamStatsProps(html: string): Record<string, any> {
    const tag = html.match(/<astro-island[^>]*component-url="[^"]*SituationalSection[^"]*"[^>]*>/)?.[0];
    expect(tag).toBeTruthy();
    return JSON.parse(decode(tag!.match(/ props="([^"]*)"/)![1]));
}
const spanKeysOf = (game: any) => Object.keys(game.advBoxScoreSpans);

describe('the Team Stats island', () => {
    test('preview, settled final: the Game box, every span key, spans.json, the ranked percentile columns only', async () => {
        const html = await page({ league: 'cfb', preview: true });
        const p = teamStatsProps(html);
        expect(Object.keys(p.advBoxScoreSpans[1])).toEqual(['all']);
        expect(p.spanKeys[1].map((k: any) => k[1])).toEqual(spanKeysOf(game));
        expect(spanKeysOf(game).length).toBeGreaterThan(4);
        expect(p.spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json`);
        const row = p.percentiles[1][0][1];
        expect(Object.keys(row).sort()).toEqual([...LADDER_FIELDS].filter((f) => f in LADDER[0]).sort());
    }, 60_000);

    test("an admin's ?admin_view= and ?flags= ride along on spansUrl, encoded, and nothing else from the URL does", async () => {
        const html = await page({ league: 'cfb', preview: true, adminAuthed: true },
            `https://gameonpaper.com/game/${GAME_ID}?admin_view=preview&flags=lean-game-html:on&x=1&spoilers=off`);
        expect(teamStatsProps(html).spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json?admin_view=preview&flags=lean-game-html%3Aon`);
        // the override's old name reaches spans.json as the new one, or the deferred spans 404 for a cookieless admin
        const legacy = await page({ league: 'cfb', preview: true, adminAuthed: true },
            `https://gameonpaper.com/game/${GAME_ID}?view=preview&flags=lean-game-html:on`);
        expect(teamStatsProps(legacy).spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json?admin_view=preview&flags=lean-game-html%3Aon`);
    }, 60_000);

    test('public, overridden off, or an admin ?source= render: every span and the whole ladder, no spans.json', async () => {
        const cases: [Record<string, unknown> | undefined, string?][] = [
            [undefined], [{ league: 'cfb', preview: true, flagOverrides: { 'lean-game-html': false } }],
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
        expect(p.spansUrl[1]).toBe(`/game/${GAME_ID}/spans.json`);
    }, 60_000);

    test('the page is at least 300 KB lighter with the flag on', async () => {
        const on = await page({ league: 'cfb', preview: true });
        const off = await page({ league: 'cfb', preview: true, flagOverrides: { 'lean-game-html': false } });
        expect(off.length - on.length).toBeGreaterThan(300_000);
    }, 120_000);
});

describe('spans.json', () => {
    const call = async (locals: Record<string, unknown>, id = String(GAME_ID)) => {
        const { gameSpansRoute } = await import('../src/routes/gameSpans');
        return gameSpansRoute('cfb')({ params: { id }, locals } as any);
    };

    test('flag on: every span but the Game box, as the page had them, never stored', async () => {
        const res = await call({ league: 'cfb', preview: true });
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const body = await res.json();
        const { withoutUsageSections } = await import('../src/utils/usage');
        const all = withoutUsageSections(game.advBoxScoreSpans);
        expect(Object.keys(body)).toEqual(spanKeysOf(game).filter((k) => k !== 'all'));
        expect(body.q1).toEqual(JSON.parse(JSON.stringify(all.q1)));
        expect(body.q1.marker).toBe("q1");
    });

    test('flag off, a bad id, or no game: 404, never stored', async () => {
        for (const [locals, id] of [[{ league: 'cfb', preview: false }, String(GAME_ID)], [{ league: 'cfb', preview: true }, 'x1']] as const) {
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
