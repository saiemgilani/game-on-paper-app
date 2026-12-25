/**
 * Chart embeds ('chart-embeds'): a real college game and a real NFL game (the processor's output) on a chart's own page, the code the game page
 * offers for it, and the one exception to the site's framing rule.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { ProcessedGame } from '../src/resources/python';
import { chartEmbedCode, chartEmbedPath, isChartEmbedPath } from '../src/utils/chartEmbed';
import { epChartPlays, wpChartPlays } from '../src/utils/gameCharts';
import { CSP_POLICY, cspHeader, EMBED_CSP_POLICY, withPreviewCsp, withSecurityHeaders } from '../src/utils/securityHeaders';
import { withoutRoot } from './helpers/astroRoot';

const CFB = 401729745, NFL = 401772944;
const text = (name: string) => gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString();
const payloads: Record<string, string> = { [`/cfb/${CFB}/process`]: text('game-401729745.json.gz'), [`/nfl/${NFL}/process`]: text('game-401772944-nfl.json.gz') };
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const hit = Object.keys(payloads).find((p) => String(url).includes(p));
        if (!hit) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(payloads[hit], { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [], retrieveTeamSummaries: async () => [], retrieveTeamSeasonInformation: async () => null, retrieveMatchupHistory: async () => [],
}));
// the page's read, answered with the processor's real game; routes/game.ts has its own tests
const route = vi.hoisted(() => ({ over: {} as object }));
vi.mock('../src/routes/game', async (orig) => ({
    ...(await orig<typeof import('../src/routes/game')>()),
    loadGameRoute: async (Astro: { params: { id: string } }, league: 'cfb' | 'nfl') => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const game = await retrieveProcessedGame(Number(Astro.params.id), 60, league);
        return { league, id: Astro.params.id, espnGame: null, pregameState: false, gameRenderable: true, game, ...route.over };
    },
}));

describe('the address and the code', () => {
    test("only a chart's own page is an embed, on the public URL or a preview viewer's", () => {
        for (const p of ['/embed/game/1/win-probability', '/nfl/embed/game/1/expected-points', '/preview/embed/game/1/win-probability', '/preview/nfl/embed/game/1/win-probability/']) expect(isChartEmbedPath(p), p).toBe(true);
        for (const p of ['/', '/game/1', '/embed', '/embed/game/1', '/embed/game/x/win-probability', '/embed/game/1/other', '/embed/game/1/toString', '/pro/login', '/embed/game/1/win-probability/more', '/x/embed/game/1/win-probability', '//embed/game/1/win-probability']) expect(isChartEmbedPath(p), p).toBe(false);
        expect(isChartEmbedPath(chartEmbedPath('nfl', 5, 'win-probability'))).toBe(true);
    });
    test("the code points at the live site, and a team's name cannot break out of it", () => {
        const code = chartEmbedCode('nfl', 5, 'expected-points', 'A&M "x"><script> at B');
        expect(code).toMatch(/^<iframe src="https:\/\/gameonpaper\.com\/nfl\/embed\/game\/5\/expected-points" title="[^"<>]*" [^<>]*><\/iframe>$/);
        expect(code).toContain('A&amp;M');
    });
});

describe('who may frame a page', () => {
    const page = (status = 200) => new Response('<p>hi</p>', { status, headers: { 'content-type': 'text/html' } });
    test("a chart's own page: anyone, with the rest of the policy unchanged", () => {
        const h = withSecurityHeaders(page(), true).headers;
        expect(h.has('X-Frame-Options')).toBe(false);
        expect(h.get(cspHeader())).toBe(EMBED_CSP_POLICY);
        expect(EMBED_CSP_POLICY).toBe(CSP_POLICY.replace("frame-ancestors 'self'", 'frame-ancestors *'));
        expect(EMBED_CSP_POLICY).not.toBe(CSP_POLICY);
        expect(h.get('X-Content-Type-Options')).toBe('nosniff');
    });
    test("a viewer previewing the enforced policy can still frame a chart, and nothing else", () => {
        const seen = (framable: boolean, status = 200) => withSecurityHeaders(withPreviewCsp({ preview: true, flagOverrides: { 'csp-enforce': true } }, page(status)), framable).headers.get('Content-Security-Policy');
        expect(seen(true)).toBe(EMBED_CSP_POLICY);
        expect(seen(false)).toBe(CSP_POLICY);
        expect(seen(true, 404)).toBe(CSP_POLICY);
    });
    test('every other page, and the 404 at a chart address: only this site', () => {
        for (const res of [withSecurityHeaders(page()), withSecurityHeaders(page(404), true)]) {
            expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
            expect(res.headers.get(cspHeader())).toBe(CSP_POLICY);
        }
    });
});

describe('the pages', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); }, 60_000);
    const PAGES = { cfb: () => import('../src/pages/embed/game/[id]/[chart].astro'), nfl: () => import('../src/pages/nfl/embed/game/[id]/[chart].astro') };
    const render = async (league: 'cfb' | 'nfl', id: string | number, chart: string) => {
        const res = await container.renderToResponse((await PAGES[league]()).default, {
            request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/embed/game/${id}/${chart}`), params: { id: String(id), chart }, locals: { preview: true, league } as App.Locals, partial: false,
        });
        return { res, html: await res.text() };
    };
    /** the chart island's props, as the browser gets them */
    const island = (html: string): Record<string, [number, unknown]> => JSON.parse(html.match(/<astro-island[^>]*component-export="default"[^>]* props="([^"]*)"/)?.[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&') ?? 'null');
    /** Astro's [type, value] props as plain values: 0 a value or an object of props, 1 a list */
    const plain = ([type, v]: [number, any]): unknown => type === 1 ? v.map(plain)
        : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x as [number, unknown])])) : v;

    test('each chart of each league: the game with a link to its page, the chart with its plays, our name, and nothing else', async () => {
        for (const [league, id, home] of [['cfb', CFB, '/'], ['nfl', NFL, '/nfl']] as const) {
            const plays = (JSON.parse(payloads[`/${league}/${id}/process`]) as ProcessedGame).plays;
            for (const [chart, want] of [['win-probability', wpChartPlays(plays)], ['expected-points', epChartPlays(plays)]] as const) {
                const { res, html } = await render(league, id, chart);
                expect(res.status, `${league} ${chart}`).toBe(200);
                expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
                expect(want.length).toBeGreaterThan(50);
                expect(plain(island(html).plays)).toEqual(JSON.parse(JSON.stringify(want)));
                expect(html).toContain(`href="https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/game/${id}"`);
                expect(html).toMatch(new RegExp(`href="https://gameonpaper\\.com${home}/?"[^>]*>Game on Paper<`));
                expect(html).toContain('/assets/css/game-lean.css');
                expect(withoutRoot(html)).not.toMatch(/plausible|<nav|<footer|adsbygoogle|undefined at|NaN/);
            }
        }
    });
    test('no chart yet, no game, no such chart: a line in its place, or the 404', async () => {
        const game = JSON.parse(payloads[`/cfb/${CFB}/process`]) as ProcessedGame;
        route.over = { game: null, pregameState: true, espnGame: { gamepackageJSON: { header: game.header } } };
        const pre = await render('cfb', CFB, 'win-probability');
        expect(pre.html).toContain('The chart appears once the game starts.');
        expect(pre.html).not.toContain('<astro-island');
        route.over = { game: null, gameRenderable: false };
        expect((await render('cfb', CFB, 'win-probability')).html).toContain('This game could not be found.');
        // ESPN's page for an id it does not know has no header
        route.over = { game: null, gameRenderable: false, espnGame: { gamepackageJSON: {} } };
        const unknown = await render('cfb', CFB, 'win-probability');
        expect(unknown.res.status).toBe(200);
        expect(unknown.html).toContain('This game could not be found.');
        route.over = {};
        for (const [id, chart] of [[CFB, 'other'], ['x', 'win-probability']] as const) await expect(render('cfb', id, chart)).rejects.toThrow('route /404');  // the container has no 404 page to rewrite to
    });
    test('the game page offers the code under both charts with the flag on, and says nothing with it off', async () => {
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const game = async (preview: boolean) => container.renderToString(GamePage, {
            props: { id: String(CFB), game: await retrieveProcessedGame(CFB, 60, 'cfb'), percentiles: [], season: 2025 },
            locals: { league: 'cfb', preview } as App.Locals,
        });
        const on = await game(true);
        const codes = [...on.matchAll(/<textarea[^>]*>([^<]*)<\/textarea>/g)].map((m) => m[1]).filter((c) => c.includes('/embed/'));
        expect(codes).toHaveLength(2);
        for (const [i, chart] of ['win-probability', 'expected-points'].entries()) {
            expect(codes[i]).toContain(`https://gameonpaper.com/embed/game/${CFB}/${chart}`);
            expect(on).toContain(`href="/embed/game/${CFB}/${chart}"`);
        }
        const off = await game(false);
        expect(off).not.toContain('chart-embed');
        expect(off).not.toContain('/embed/');
    }, 60_000);
    test("the classes the page uses are in the game page's stylesheet", () => {
        const css = readFileSync(new URL('../public/assets/css/game-lean.css', import.meta.url), 'utf8');
        for (const file of ['ChartEmbed', 'ChartEmbedCode']) {
            const src = readFileSync(new URL(`../src/components/game/${file}.astro`, import.meta.url), 'utf8');
            for (const c of new Set([...src.matchAll(/class="([^"{]+)"/g)].flatMap((m) => m[1].split(/\s+/)))) expect(css.includes(`.${c}`), `${file}: .${c}`).toBe(true);
        }
    });
});
