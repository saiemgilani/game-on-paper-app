// 'static-wp-line' (public since 2026-12-23): a final game's Win Probability heading, no-odds note and GEI / odds / Download line render
// with the page (WinProbabilityHead.astro); the client:only chart gets staticHead and leaves them out. The server copy
// must read exactly as the chart's own: this mounts the real chart and compares the two.
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { geiRamp } from '../src/utils/geiRamp';
import { geiExtrasOf, geiExtrasText } from '../src/utils/footballGei';

const GAME_ID = 401729745;
const apiPayload = gunzipSync(readFileSync('test/fixtures/game-401729745.json.gz')).toString();
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${GAME_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(apiPayload, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
// a GEI ladder, so the chip gets a colour class and a %ile title
const LADDER = Array.from({ length: 100 }, (_, i) => ({ season: 2024, pctile: (i + 1) / 100, GEI: i / 10 }));
const ladder = vi.hoisted(() => ({ rows: null as any[] | null }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => ladder.rows ?? LADDER,
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

// 'football-best-games' (ACC-2026-0363): the game's sdv-db game_excitement row as routes/game.ts leaves it in the locals,
// when a case serves one (the route's read and its cache holds: test/footballGeiRoute.test.ts)
const excitement = { row: null as any };
const EXCITEMENT_ROW = { game_id: GAME_ID, season: 2024, gei: 3.1, lead_changes: 4, max_swing_pts: 27.6, completed: true, gei_rank: 120, gei_pct: 0.87, gei_n: 940 };

describe('geiRamp', () => {
    test('the ladder step, its colour class (none in the middle two), and the range', () => {
        expect(geiRamp([], 3)).toEqual({ pctl: null, ramp_class: null, min: null, mid: null, max: null });
        expect(geiRamp(LADDER, 0.05).ramp_class).toBe(' hulk-bg-level-0');
        expect(geiRamp(LADDER, 4.5).ramp_class).toBeNull();
        expect(geiRamp(LADDER, 9.95)).toMatchObject({ pctl: 100, ramp_class: ' hulk-bg-level-9' });
        expect(geiRamp(LADDER, 7)).toMatchObject({ pctl: 71, ramp_class: ' hulk-bg-level-7' });
    });
});

let container: AstroContainer;
let game: any;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    game = await retrieveProcessedGame(GAME_ID, 30);
}, 60_000);

async function page(locals: Record<string, unknown> | undefined, g: any = game) {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    const withRow = locals && excitement.row ? { ...locals, gameExcitement: excitement.row } : locals;
    return container.renderToString(GamePage, { props: { id: GAME_ID, game: g }, request: new Request(`https://gameonpaper.com/game/${GAME_ID}`), ...(withRow ? { locals: withRow as any } : {}) });
}
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const wpIsland = (html: string) => html.match(/<astro-island[^>]*component-url="[^"]*WinProbabilityChart[^"]*"[^>]*>[\s\S]*?<\/astro-island>/)![0];
const wpProps = (html: string) => JSON.parse(decode(wpIsland(html).match(/ props="([^"]*)"/)![1]));

describe('the game page', () => {
    test.each([['public', undefined], ['preview', { league: 'cfb', preview: true }]])('%s, a final: the head renders with the page, the chart is told staticHead, its fallback keeps no copy', async (_, locals) => {
        const html = await page(locals);
        const head = html.indexOf('data-flag="static-wp-line"');
        expect(head).toBeGreaterThan(0);
        // directly above the chart, inside the same section
        const section = html.indexOf('id="wp-section"');
        expect(section).toBeGreaterThan(0);
        expect(head).toBeGreaterThan(section);
        expect(head).toBeLessThan(html.indexOf(wpIsland(html)));
        expect(wpProps(html).staticHead).toEqual([0, true]);
        const island = wpIsland(html);
        expect(island).not.toContain('Win Probability</h2>');
        expect(island).not.toContain('Game Excitement Index');
        // one Download Chart link on the page, outside the chart, where the chart's script finds it by id
        expect(html.split('id="wp-download"').length - 1).toBe(1);
        expect(island).not.toContain('id="wp-download"');
    }, 60_000);

    test('the flag overridden off: no static head, no staticHead prop, the fallback keeps its invisible copy', async () => {
        const html = await page({ league: 'cfb', preview: true, flagOverrides: { 'static-wp-line': false } });
        expect(html).not.toContain('data-flag="static-wp-line"');
        expect(wpProps(html)).not.toHaveProperty('staticHead');
        expect(wpIsland(html)).toContain('Win Probability</h2>');
    }, 60_000);
});

describe('the server copy against the chart', () => {
    // Astro's island props: [0, value] (objects encoded member by member) or [1, [encoded items]]
    const un = (v: any): any => (Array.isArray(v) ? (v[0] === 1 ? v[1].map(un) : v[0] === 0 && v[1] && typeof v[1] === 'object' && !Array.isArray(v[1]) ? Object.fromEntries(Object.entries(v[1]).map(([k, x]) => [k, un(x)])) : v[1]) : v);
    // the chart's script touches window and document at the top level; it is client:only, so stand them in
    async function renderChart(props: Record<string, unknown>) {
        vi.stubGlobal('window', { matchMedia: () => ({ matches: false, addEventListener() {} }), devicePixelRatio: 1, location: { pathname: '/game/1' } });
        vi.stubGlobal('document', { readyState: 'loading', addEventListener() {} });
        try {
            const { render } = await import('svelte/server');
            const { default: WinProbabilityChart } = await import('../src/components/charts/WinProbabilityChart.svelte');
            const required = ['id', 'homeComp', 'awayComp', 'gameStatus', 'homeTeamSpread', 'overUnder', 'plays', 'percentiles', 'gei'] as const;
            function assertChartProps(value: Record<string, unknown>): asserts value is import('svelte').ComponentProps<typeof WinProbabilityChart> {
                for (const key of required) if (!(key in value)) throw new Error('Missing chart prop ' + key);
            }
            assertChartProps(props);
            return render(WinProbabilityChart, { props }).body;
        } finally {
            vi.unstubAllGlobals();
        }
    }
    const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
    // the head's blocks in order, each with its tag and classes, then the details within the line
    const pick = (root: Element) => ({
        blocks: [...(root.querySelector('h2')?.parentElement?.children ?? [])].filter((e) => !e.matches('.btn-group'))
            .map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].sort().join('.')}`),
        h2: norm(root.querySelector('h2')?.textContent),
        note: norm(root.querySelector('p.m-0.text-muted.text-small')?.textContent),
        noteHidden: root.querySelector('p.m-0.text-muted.text-small')?.hasAttribute('hidden'),
        line: norm(root.querySelector('p.text-small:not(.m-0)')?.textContent),
        chipClass: norm(root.querySelector('p.text-small:not(.m-0) span')?.getAttribute('class')),
        chipTitle: root.querySelector('p.text-small:not(.m-0) span')?.getAttribute('title'),
        helpHref: root.querySelector('p.text-small:not(.m-0) a')?.getAttribute('href'),
        helpTitle: root.querySelector('p.text-small:not(.m-0) a')?.getAttribute('title'),
        download: root.querySelector('#wp-download')?.getAttribute('download'),
        downloadHref: root.querySelector('#wp-download')?.getAttribute('href'),
    });
    /** the page's server copy and the chart's own head, for the game as `edit` leaves it */
    async function both(edit: (g: any) => void, rows: any[] | null = null) {
        const g = structuredClone(game);
        edit(g);
        ladder.rows = rows;
        try {
            const html = await page({ league: 'cfb', preview: true }, g);
            const props = Object.fromEntries(Object.entries(wpProps(html)).map(([k, v]) => [k, un(v)]));
            delete props.staticHead; // the chart as it renders without the flag
            const { JSDOM } = await import('jsdom');
            const dom = (h: string) => new JSDOM(`<!DOCTYPE html><body>${h}</body>`).window.document.body;
            const server = dom(html.match(/<div class="row" data-flag="static-wp-line">[\s\S]*?<\/div>\s*<\/div>/)![0]);
            return { server, chart: dom(await renderChart(props)), props };
        } finally {
            ladder.rows = null;
            excitement.row = null;
        }
    }

    const CASES: [string, (g: any) => void, any[] | null, (c: ReturnType<typeof pick>) => void][] = [
        ['the fixture as it is', () => {}, null, (c) => expect(c.chipClass).toContain('hulk-bg-level-')],
        ['a home favourite (positive spread)', (g) => { g.homeTeamSpread = 6.5; }, null, (c) => expect(c.line).toMatch(/Odds: \S+ -6\.5,/)],
        ['an away favourite (negative spread, as a string)', (g) => { g.homeTeamSpread = '-3'; }, null, (c) => expect(c.line).toMatch(/Odds: \S+ -3,/)],
        ['a pick-em (PUSH)', (g) => { g.homeTeamSpread = 0; }, null, (c) => expect(c.line).toContain('Odds: PUSH,')],
        ['no odds listed: the note shows', (g) => { for (const p of g.plays) p.gameSpreadAvailable = false; }, null, (c) => expect(c.noteHidden).toBe(false)],
        ['no GEI ladder: no colour class, no "null"', () => {}, [], (c) => { expect(c.chipClass).toBe('px-1'); expect(c.chipTitle).toContain('%ile'); }],
        ["'football-best-games': the game's lead changes, biggest swing and season rank", () => { excitement.row = EXCITEMENT_ROW; }, null,
            (c) => {
                expect(c.line).toContain('| Lead changes: 4 | Biggest WP swing: 28% | Season rank: 120 of 940 | Odds:');
                // GamePage's invisible CLS placeholder carries geiExtrasText: it must read as the rendered line does
                expect(c.line).toContain(geiExtrasText(geiExtrasOf(EXCITEMENT_ROW as any, '/best-games')) + 'Odds:');
            }],
        ["'football-best-games': a game the producer left open shows no extras", () => { excitement.row = { ...EXCITEMENT_ROW, completed: false, gei_rank: null }; }, null,
            (c) => expect(c.line).not.toContain('Lead changes')],
        ["'football-best-games': the season being played shows no rank (a final page is cached a year)", () => { excitement.row = { ...EXCITEMENT_ROW, season: 2026 }; }, null,
            (c) => {
                expect(c.line).toContain('| Lead changes: 4 | Biggest WP swing: 28% | Odds:'); expect(c.line).not.toContain('Season rank');
                expect(c.line).toContain(geiExtrasText(geiExtrasOf({ ...EXCITEMENT_ROW, season: 2026 } as any, '/best-games')) + 'Odds:');
            }],
    ];
    for (const [name, edit, rows, check] of CASES) {
        test(`reads the same as the chart: ${name}`, async () => {
            const { server, chart } = await both(edit, rows);
            const fromChart = pick(chart);
            expect(fromChart.line).toContain('Game Excitement Index:');
            expect(fromChart.line).toContain('Download Chart');
            check(fromChart);
            expect(pick(server)).toEqual(fromChart);
        }, 60_000);
    }

    test('a live game, or one with no plays, keeps the chart\'s own head: no server copy, no staticHead', async () => {
        const live = structuredClone(game);
        live.header.competitions[0].status = { ...live.header.competitions[0].status, type: { ...live.header.competitions[0].status.type, completed: false, name: 'STATUS_IN_PROGRESS', state: 'in' } };
        const empty = structuredClone(game);
        empty.plays = [];
        for (const g of [live, empty]) {
            const html = await page({ league: 'cfb', preview: true }, g);
            expect(html).not.toContain('data-flag="static-wp-line"');
            expect(wpProps(html)).not.toHaveProperty('staticHead');
            expect(wpIsland(html)).toContain('Win Probability</h2>');
        }
    }, 120_000);

    test("'football-best-games': the rank links to its season's board; flag off, a row in the locals shows nothing", async () => {
        const { server } = await both(() => { excitement.row = EXCITEMENT_ROW; });
        const a = [...server.querySelectorAll('a')].find((x) => x.textContent === '120 of 940')!;
        expect(a.getAttribute('href')).toBe('/best-games?season=2024');
        excitement.row = EXCITEMENT_ROW;
        try {
            const off = await page({ league: 'cfb', preview: true, flagOverrides: { 'football-best-games': false } });
            expect(off).not.toContain('Lead changes');
        } finally {
            excitement.row = null;
        }
    }, 60_000);

    test("the page's Download Chart link ships inert until the chart binds it; with staticHead the chart renders no head", async () => {
        const { server, props } = await both(() => {});
        const link = server.querySelector('#wp-download')!;
        expect(link.getAttribute('aria-disabled')).toBe('true');
        expect(link.getAttribute('tabindex')).toBe('-1');
        expect(link.getAttribute('style')).toContain('pointer-events: none');
        // keyboard and screen-reader activation fire a click: cancelled until the chart's onclick replaces this one
        expect(link.getAttribute('onclick')).toBe('return false');
        const bare = await renderChart({ ...props, staticHead: true });
        expect(bare).not.toContain('Win Probability</h2>');
        expect(bare).not.toContain('wp-download');
        expect(bare).not.toContain('ESPN does not list betting odds');
        expect(bare).not.toContain('Game Excitement Index');
        expect(bare).not.toContain('Odds:');
        expect(bare).toContain('id="wpChart"');
        // the chart's binding is what lifts it
        const src = readFileSync('src/components/charts/WinProbabilityChart.svelte', 'utf8');
        expect(src).toMatch(/download\.onclick = function\(\)[\s\S]{0,400}removeAttribute\('aria-disabled'\)[\s\S]{0,120}removeAttribute\('tabindex'\)[\s\S]{0,120}removeProperty\('pointer-events'\)/);
    }, 60_000);
});
