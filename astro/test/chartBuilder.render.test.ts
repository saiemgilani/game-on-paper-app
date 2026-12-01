import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { render as renderSvelte } from 'svelte/server';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { metricRail, plottedMedians } from '../src/utils/chartBuilder';
import { LEAGUES } from '../src/utils/league';

// /charts/builder and its /nfl twin, rendered from real Data API rows: the cfb
// 2026 builder read (Rice has a null red-zone pass value) and the nfl 2025 top-4.
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)).toString());
const ROWS: Record<string, any[]> = {
    cfb: fixture('team-summaries-cfb-2026-builder.json').data,
    nfl: fixture('nfl-summaries-2025.json').team_summaries,
};
const QUERY = {
    cfb: 'season=2026&x=red_zone_success_off_pass&y=success_off',
    nfl: 'season=2025&x=adj_off_epa&y=adj_def_epa',
} as const;
// what the builder asks the Data API for today: the two plotted columns, nothing else
const REQUEST = {
    cfb: { season: 2026, columns: ['red_zone_success_off_pass', 'success_off'], maxLookback: 2026, league: 'cfb' },
    nfl: { season: 2025, columns: ['adj_off_epa', 'adj_def_epa'], maxLookback: 2025, league: 'nfl' },
};

const feed: { calls: any[] } = { calls: [] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (req: any) => {
        feed.calls.push(req);
        return ROWS[req.league];
    },
}));

// Astro serialises each island prop as a [type, value] pair: 0 = value/object, 1 = array.
const decode = (v: any): any => {
    if (!Array.isArray(v)) return v;
    const [t, x] = v;
    if (t === 1) return x.map(decode);
    if (x && typeof x === 'object') return Object.fromEntries(Object.entries(x).map(([k, w]) => [k, decode(w)]));
    return x;
};
const unescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const island = (html: string): Record<string, any> => {
    const tag = [...html.matchAll(/<astro-island\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes('/ChartBuilder.svelte"'))!;
    return decode([0, JSON.parse(unescape(tag.match(/\sprops="([^"]*)"/)![1]))]);
};
// island uids are random per render and component urls carry the checkout's absolute path
const ASTRO_DIR = new URL('..', import.meta.url).pathname;
const normalise = (html: string) => html.replace(/\suid="[^"]*"/g, ' uid=""').split(ASTRO_DIR).join('');
const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => { feed.calls = []; });

/** What pages/{,nfl/}charts/builder.astro do: the loader (with a stub Astro, since the container has
 *  no Workers Caching), then the route component with its result spread in. */
async function render(league: 'cfb' | 'nfl', query: string, locals = {} as App.Locals) {
    const url = `https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/charts/builder?${query}`;
    const { loadChartBuilder } = await import('../src/routes/charts');
    const data = await loadChartBuilder({ url: new URL(url), locals, cache: { set: () => {} } } as any, league);
    const { default: Route } = await import('../src/components/routes/ChartBuilderRoute.astro');
    return container.renderToString(Route, { props: { ...data }, request: new Request(url), locals });
}

/** The island is client:only, so the page above never holds its markup: render the component itself
 *  (svelte/server, with the browser globals its script reads at load) from the props the page passed it. */
async function islandMarkup(league: 'cfb' | 'nfl', query: string, locals?: App.Locals) {
    // decoded from the page, so untyped: the island's own prop types are checked where the route passes them
    const props: any = island(await render(league, query, locals));
    const g = globalThis as any;
    g.document = { readyState: 'loading', addEventListener() {}, documentElement: { clientWidth: 1280 } };
    g.window = { innerWidth: 1280, matchMedia: () => ({ matches: false }), location: { pathname: `${league === 'nfl' ? '/nfl' : ''}/charts/builder` } };
    try {
        const { default: ChartBuilder } = await import('../src/components/charts/ChartBuilder.svelte');
        // hydration markers aside, this is the markup a browser builds
        return renderSvelte(ChartBuilder, { props }).body.replace(/<!--[\s\S]*?-->/g, '');
    } finally {
        delete g.document;
        delete g.window;
    }
}

describe('chart-builder-v2 on: the public builder is what main renders', () => {
    test.each(['cfb', 'nfl'] as const)('%s: v2, highlight and mode reach the island; the read is unchanged', async (league) => {
        const props = island(await render(league, `${QUERY[league]}&hl=SEC&mode=dots`));
        expect(props).toMatchObject({ v2: true, highlight: 'SEC', mode: 'dots' });
        expect(props.points).toHaveLength(ROWS[league].length);
        expect(feed.calls).toEqual([REQUEST[league]]);
    });

    test.each(['cfb', 'nfl'] as const)('%s: one control bar above the chart: Season, X, Y (grouped), Random, Plot', async (league) => {
        const html = await islandMarkup(league, `${QUERY[league]}&hl=SEC&mode=dots`);
        const [, x, y] = QUERY[league].match(/x=(\w+)&y=(\w+)/)!;
        const bar = html.slice(html.indexOf('<form class="row" id="builder-controls"'), html.indexOf('id="chart_container"'));
        expect(bar).not.toBe('');
        // the header's Season/X/Y selects and Generate, and part 1's rail, are gone
        expect(html).not.toContain('Generate');
        expect(html).not.toContain('metric-rail');
        expect([...bar.matchAll(/<select id="(builder-\w+)"/g)].map((m) => m[1])).toEqual(['builder-season', 'builder-x', 'builder-y']);
        for (const id of ['builder-x', 'builder-y']) {
            const select = bar.slice(bar.indexOf(`<select id="${id}"`), bar.indexOf('</select>', bar.indexOf(`<select id="${id}"`)));
            expect([...select.matchAll(/<optgroup label="([^"]+)"/g)].map((m) => m[1])).toEqual(metricRail().map((f) => f.family));
            // a registry short label puts the full one in a title attribute before `selected`
            expect(select).toMatch(new RegExp(`<option value="${id === 'builder-x' ? x : y}"(?: title="[^"]*")? selected`));
        }
        expect(bar).toMatch(/<button type="button"[^>]*id="random-axes"[^>]*>Random<\/button>/);
        expect(bar).toMatch(/<button type="submit"[^>]*id="plot-chart"[^>]*>Plot<\/button>/);
        // the season list and the "Available Seasons" copy come from the league's own seasons
        const seasons = LEAGUES[league].seasons;
        expect([...bar.matchAll(/<option value="(\d{4})"/g)].map((m) => Number(m[1]))).toEqual(seasons);
        expect(html).toContain(`<strong>Available Seasons:</strong> ${seasons[0]} to ${seasons[seasons.length - 1]}`);
        // the canvas is described by a visually hidden summary (filled in when the chart draws)
        expect(html).toMatch(/<canvas id="metric_chart_canvas"[^>]*role="img"[^>]*aria-describedby="chart-summary"/);
        expect(html).toContain('<p class="visually-hidden" id="chart-summary">');
        // the FBS group/conference filters stay below the chart, client-side
        expect(html.indexOf('Focus on:')).toBeGreaterThan(html.indexOf('id="chart_container"'));
    });

    test('an unknown mode falls back to logos, and the highlight is capped at 60 characters', async () => {
        const props = island(await render('cfb', `${QUERY.cfb}&mode=hexes&hl=${'x'.repeat(80)}`));
        expect(props).toMatchObject({ mode: 'logos', highlight: 'x'.repeat(60) });
    });

    test('the crosshair medians over the island points skip the team with no x, on both axes', async () => {
        const { points } = island(await render('cfb', QUERY.cfb));
        expect(points.find((p: any) => p.team_id === 242).x).toBeNull();
        expect(plottedMedians(points)).toEqual({ teams: 137, x: 0.38461538461538464, y: 0.4369369369369369 });
    });
});

describe("'metric-registry' (F13): the island gets it only when the flag admits the viewer", () => {
    const Q = 'season=2026&x=plays_off_rush&y=start_position_off';
    const OFF = { flagOverrides: { 'metric-registry': false } } as any;
    test('flag off (override): the island props are exactly what main passes (no registry key)', async () => {
        const props = island(await render('cfb', Q, OFF));
        expect(props).not.toHaveProperty('registry');
        expect(Object.keys(props).sort()).toEqual(['league', 'points', 'season', 'v2', 'highlight', 'mode', 'x', 'y'].sort());
    });

    test('flag on (public viewer): registry reaches the island, and the island renders the registry titles', async () => {
        expect(island(await render('cfb', Q))).toMatchObject({ registry: true });
        const on = await islandMarkup('cfb', Q);
        // the menus take the registry's short label, the full one as the option's tooltip
        expect(on).toMatch(/<option value="plays_off_rush" title="Off Total Rushes"[^>]*>Off Rushes<\/option>/);
        expect(on).toMatch(/<option value="pts_per_opp_off" title="Off Points\/Scoring Opportunity"[^>]*>Off Pts\/Opp<\/option>/);
        expect(on).toMatch(/<option value="playsdrive_off_rush"[^>]*>Off Rushes\/Drive<\/option>/);
        expect(on).not.toMatch(/<option value="playsdrive_off_rush" title=/);
        const off = await islandMarkup('cfb', Q, OFF);
        expect(off).toMatch(/<option value="plays_off_rush"[^>]*>Off Total Rushs<\/option>/);
    });
});
