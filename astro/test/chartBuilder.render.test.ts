import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { render as renderSvelte } from 'svelte/server';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { renderLocals } from './helpers/renderLocals';
import { draftAxes, plotUrl } from '../src/utils/chartDraft';
import { filterPlayers, metricRail, PLAYER_AXES, plottedMedians } from '../src/utils/chartBuilder';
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

// player mode ('chart-builder-players'): every qualified passer/rusher/receiver and every team's colours,
// cfb 2026 and nfl 2025 (whose player ids are GSIS strings, not ESPN numbers)
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const PLAYERS_BY: Record<string, any> = { cfb: gz('chart-players-cfb-2026.json.gz'), nfl: gz('chart-players-nfl-2025.json.gz') };
const PLAYERS = PLAYERS_BY.cfb;
const feed: { calls: any[]; ranked: any[]; colors: number; colorLeagues: string[] } = { calls: [], ranked: [], colors: 0, colorLeagues: [] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (req: any) => {
        feed.calls.push(req);
        return ROWS[req.league];
    },
    retrieveRankedRows: async (req: any) => {
        feed.ranked.push(req);
        return PLAYERS_BY[req.league ?? 'cfb'][req.table];
    },
    retrieveTeamColors: async (league = 'cfb') => {
        feed.colors += 1;
        feed.colorLeagues.push(league);
        return Object.fromEntries(PLAYERS_BY[league].team_info.map((t: any) => [String(t.team_id), { color: t.color, alt_color: t.alt_color }]));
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

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => { feed.calls = []; feed.ranked = []; feed.colors = 0; feed.colorLeagues = []; });

/** What pages/{,nfl/}charts/builder.astro do: the loader (with a stub Astro, since the container has
 *  no Workers Caching), then the route component with its result spread in. */
async function render(league: 'cfb' | 'nfl', query: string, locals = renderLocals(), cacheSets: unknown[] = []) {
    const url = `https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/charts/builder?${query}`;
    const { loadChartBuilder } = await import('../src/routes/charts');
    const data = await loadChartBuilder({ url: new URL(url), locals, cache: { set: (v: unknown) => { cacheSets.push(v); } } } as any, league);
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

test('legacy canvas fits a narrow column before Chart.js measures it', async () => {
    const html = await islandMarkup('nfl', QUERY.nfl, renderLocals({ flagOverrides: { 'chart-builder-v2': false } }));
    expect(html).not.toContain('id="builder-controls"');
    expect(html).toMatch(/<canvas id="metric_chart_canvas"[^>]+max-width:\s*100%[^>]+height:\s*auto/);
});

describe('chart-builder-v2 on: the public builder is what main renders', () => {
    test.each(['cfb', 'nfl'] as const)('%s: v2, highlight and mode reach the island; the read is unchanged', async (league) => {
        const props = island(await render(league, `${QUERY[league]}&hl=SEC&mode=dots`));
        expect(props).toMatchObject({ v2: true, highlight: 'SEC', mode: 'dots' });
        expect(props.points).toHaveLength(ROWS[league].length);
        expect(feed.calls).toEqual([REQUEST[league]]);
    });

    test.each(['cfb', 'nfl'] as const)('%s: one control bar above the chart: Season, X, Y (grouped), Random, Plot (player mode is preview)', async (league) => {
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
        const page = await render(league, QUERY[league]);
        const islandStart = page.search(/<astro-island\b[^>]*\/ChartBuilder\.svelte"/);
        expect(islandStart).toBeGreaterThan(0);
        expect(page.slice(0, islandStart)).toContain('Adj EPA/Play accounts for home-field advantage');
        // Use the same CORS mode for table images and the exportable canvas.
        const logos = html.match(/<img [^>]*team-logo-[^>]*>/g) ?? [];
        expect(logos.length).toBeGreaterThan(0);
        for (const logo of logos) {
            expect(logo).toContain('loading="lazy"');
            expect(logo).toContain('crossorigin="anonymous"');
        }
        expect(html).not.toContain('Adj EPA/Play accounts for home-field advantage');
        expect(page).toContain(`<strong>Available Seasons:</strong> ${seasons[0]} to ${seasons[seasons.length - 1]}`);
        // Before Chart.js measures the canvas, fit its 3:2 backing size to the phone column.
        expect(html).toMatch(/<canvas id="metric_chart_canvas"[^>]+max-width:\s*100%[^>]+height:\s*auto/);
        // the canvas is described by a visually hidden summary (filled in when the chart draws)
        expect(html).toMatch(/<div role="img"[^>]*aria-describedby="chart-summary">\s*<canvas id="metric_chart_canvas"/);
        expect(html).toContain('<p class="visually-hidden" id="chart-summary">');
        // the FBS group/conference filters stay below the chart, client-side
        if (league === 'cfb') {
            expect(html.indexOf('Focus on:')).toBeGreaterThan(html.indexOf('id="chart_container"'));
            expect(html).toContain('aria-label="FBS group"');
            expect(html).toContain('aria-label="FBS conference"');
        } else {
            expect(html).not.toContain('Focus on:');
            expect(html).not.toContain('FBS');
        }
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

describe('team axes: the builder reads only the columns its dropdowns offer', () => {
    test.each(['cfb', 'nfl'] as const)('%s: a Plus board column or an unknown name in ?x=/?y= asks the Data API for the default axes, uncached', async (league) => {
        const season = league === 'cfb' ? 2026 : 2025;
        const x = league === 'cfb' ? 'luck_wins' : 'turnover_luck';
        const sets: unknown[] = [];
        const props = island(await render(league, `season=${season}&x=${x}&y=no_such_column`, undefined, sets));
        expect(feed.calls).toEqual([{ season, columns: ['adj_off_epa', 'adj_def_epa'], maxLookback: season, league }]);
        expect([props.x, props.y]).toEqual(['adj_off_epa', 'adj_def_epa']);
        expect(sets).toEqual([false]);
        // the same chart asked for by its real names is cached
        sets.length = 0;
        await render(league, `season=${season}&x=adj_off_epa&y=adj_def_epa`, undefined, sets);
        expect(sets).toEqual([expect.objectContaining({ maxAge: 60 * 60 * 24 })]);
    });
});

// Phone CLS 0.36 on /charts/builder (team and player mode alike): the builder is client:only, so the server sent only a
// spinner, the footer sat in the first viewport, and the mounted builder pushed it off. The fallback now holds a viewport.
describe('the builder island reserves a viewport before it mounts', () => {
    test.each(['cfb', 'nfl'] as const)('%s: the server-sent fallback is a min-height: 100vh box around the spinner', async (league) => {
        const html = await render(league, QUERY[league]);
        const start = html.search(/<astro-island\b[^>]*\/ChartBuilder\.svelte"/);
        const body = html.slice(start, html.indexOf('</astro-island>', start));
        expect(body).toMatch(/<div[^>]*style="min-height: 100vh"[^>]*>\s*<div class="d-flex justify-content-center mb-5">\s*<div class="spinner-border/);
    });
});

describe("'metric-registry' (F13): the island gets it only when the flag admits the viewer", () => {
    const Q = 'season=2026&x=plays_off_rush&y=start_position_off';
    const OFF = { flagOverrides: { 'metric-registry': false } } as any;
    test('flag off (override): the island props are exactly what main passes (no registry key)', async () => {
        const props = island(await render('cfb', Q, OFF));
        expect(props).not.toHaveProperty('registry');
        // 'chart-builder-players' is preview (owner 2026-12-13), so the public island gets no Teams / Players switch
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

test.each(['cfb', 'nfl'] as const)('%s draft switches entities without leaking player filters or replacing the plotted axes', async league => {
    const flags = renderLocals({ flagOverrides: { 'chart-builder-players': true } });
    const team = island(await render(league, QUERY[league]));
    const path = league === 'cfb' ? '/preview/charts/builder' : '/preview/nfl/charts/builder';
    const { season, x, y } = team;
    const draft = { season, x, y, category: 'receiving' } as const;
    const [px, py] = draftAxes(draft, Object.keys(PLAYER_AXES.receiving));
    const target = plotUrl(league, path, { ...draft, x: px, y: py }, { pos: 'all', min: 0, mode: 'logos', hl: '' });
    expect(target).toBe(path + `?entity=player&category=receiving&season=${season}&x=EPAplay&y=success`);
    const player = island(await render(league, target.split('?')[1] + '&pos=WR&min=40&mode=logos', flags));
    expect(player.points.length).toBeGreaterThan(0);
    const loaded = { ...player.player, mode: player.mode, hl: player.highlight };
    const next = { season, x: px, y: py, category: 'receiving' } as const;
    expect(plotUrl(league, path, next, loaded)).toBe(target + '&pos=WR&min=40&mode=logos');
    expect(plotUrl(league, path, { ...next, category: 'passing' }, loaded)).toBe(target.replace('receiving', 'passing') + '&mode=logos');
    expect(draftAxes({ season, x: px, y: py }, [x, y])).toEqual(['adj_off_epa', 'adj_def_epa']);
    expect(draftAxes({ season, x, y }, [x, y])).toEqual([x, y]);
    expect(plotUrl(league, path, { season, x, y }, loaded)).toBe(path + '?' + QUERY[league]);
});

describe("'chart-builder-players' off (override): the builder is the team builder, whatever the URL says", () => {
    const PLAYER_Q = 'entity=player&category=receiving&pos=WR&min=40&mode=logos';
    const OFF = { flagOverrides: { 'chart-builder-players': false } } as any;
    test.each(['cfb', 'nfl'] as const)('%s: ?entity=player renders the same page, props and single team read as without it', async (league) => {
        const plain = await render(league, QUERY[league], OFF);
        expect(feed.calls).toEqual([REQUEST[league]]);
        feed.calls = [];
        const asked = await render(league, `${QUERY[league]}&${PLAYER_Q}`, OFF);
        expect(normalise(asked)).toBe(normalise(plain));
        expect(feed.calls).toEqual([REQUEST[league]]);
        expect(feed.ranked).toEqual([]);
        expect(feed.colors).toBe(0);
        // exactly main's prop list: no players / player key reaches the island
        expect(Object.keys(island(asked)).sort()).toEqual(['league', 'points', 'season', 'v2', 'highlight', 'mode', 'registry', 'x', 'y'].sort());
    });

    test('the island renders no Teams / Players select and no player controls', async () => {
        const html = await islandMarkup('cfb', `${QUERY.cfb}&${PLAYER_Q}`, OFF);
        for (const id of ['builder-entity', 'builder-category', 'builder-pos', 'builder-min', 'builder-marks', 'player-count']) expect(html).not.toContain(`id="${id}"`);
    });
});

describe("'chart-builder-players' on: player mode on the real cfb 2026 rows", () => {
    const ON = { flagOverrides: { 'chart-builder-players': true } } as any;
    const P = 'season=2026&entity=player';
    const NAME: Record<string, string> = { passing: 'passer_player_name', rushing: 'rusher_player_name', receiving: 'receiver_player_name' };
    const ids = (cat: string) => ['player_id', NAME[cat], 'team_id', 'pos_team', 'position_group', 'conference', 'fbs_class'];

    test('team mode only gains the select: the same read, and a `players` prop', async () => {
        const props = island(await render('cfb', QUERY.cfb, ON));
        expect(props.players).toBe(true);
        expect(props).not.toHaveProperty('player');
        expect(feed.calls).toEqual([REQUEST.cfb]);
        expect(feed.ranked).toEqual([]);
        const html = await islandMarkup('cfb', QUERY.cfb, ON);
        const bar = html.slice(html.indexOf('id="builder-controls"'), html.indexOf('id="chart_container"'));
        expect([...bar.matchAll(/<select id="(builder-\w+)"/g)].map((m) => m[1])).toEqual(['builder-entity', 'builder-season', 'builder-x', 'builder-y']);
        expect(bar).toMatch(/<option value="team" selected="">Teams<\/option>/);
    });

    test('passing (the default): one ranked read of the two axes plus TEPA, every qualified passer, colours for their teams only', async () => {
        const props = island(await render('cfb', `${P}&category=kicking&x=EPAplay&y=nonsense`, ON));
        expect(feed.calls).toEqual([]);
        expect(feed.colors).toBe(1);
        expect(feed.ranked).toEqual([{ table: 'passing', season: 2026, metrics: ['TEPA', 'EPAplay', 'success'], league: 'cfb', idColumns: [...ids('passing'), 'dropbacks'] }]);
        expect(props).toMatchObject({ x: 'EPAplay', y: 'success', mode: 'dots', players: true,
            player: { entity: 'player', category: 'passing', pos: 'all', min: 0, links: true } });
        expect(props.points).toHaveLength(138);
        const teams = new Set(props.points.map((p: any) => String(p.team_id)));
        expect(Object.keys(props.player.colors).every((id) => teams.has(id))).toBe(true);
        expect(Object.keys(props.player.colors).length).toBeGreaterThan(teams.size * 0.9);
        const top = PLAYERS.passing.find((r: any) => r.TEPA_rank === 1);
        const p = props.points.find((q: any) => q.player_id === top.player_id);
        expect(p).toMatchObject({ name: top.passer_player_name, pos: top.position_group, team_id: top.team_id, x_rank: top.EPAplay_rank, y_rank: top.success_rank });
        expect(p.x).toBeCloseTo(top.EPAplay, 4);
        expect(p.vol).toBeCloseTo(top.dropbacks, 4);
    });

    test('a counting axis is read as a column, never as a _rank', async () => {
        const props = island(await render('cfb', `${P}&category=receiving&x=targets&y=catchpct&pos=TE&min=25&mode=logos`, ON));
        expect(feed.ranked).toEqual([{ table: 'receiving', season: 2026, metrics: ['TEPA', 'catchpct'], league: 'cfb', idColumns: [...ids('receiving'), 'targets'] }]);
        expect(props).toMatchObject({ x: 'targets', y: 'catchpct', mode: 'logos', player: { category: 'receiving', pos: 'TE', min: 25 } });
        expect(props.points).toHaveLength(729);
        expect(props.points[0].x_rank).toBeNull();
    });

    test('the island: Players and the category selected, position / minimum / marks controls, one linked row per player', async () => {
        const html = await islandMarkup('cfb', `${P}&category=passing`, ON);
        expect(html).toMatch(/<option value="player" selected="">Players<\/option>/);
        expect(html).toMatch(/<select id="builder-category"[^>]*>[\s\S]*?<option value="passing" selected="">Passing<\/option>/);
        // the X / Y menus are the category's columns
        const x = html.slice(html.indexOf('<select id="builder-x"'), html.indexOf('</select>', html.indexOf('<select id="builder-x"')));
        expect([...x.matchAll(/<option value="(\w+)"/g)].map((m) => m[1])).toEqual(Object.keys(PLAYER_AXES.passing));
        const groups = [...new Set(PLAYERS.passing.map((r: any) => r.position_group))];
        const pos = html.slice(html.indexOf('<select id="builder-pos"'), html.indexOf('</select>', html.indexOf('<select id="builder-pos"')));
        expect([...pos.matchAll(/<option value="(\w+)"/g)].map((m) => m[1])).toEqual(['all', ...['QB', 'RB', 'WR', 'TE', 'other'].filter((g) => groups.includes(g))]);
        expect(html).toMatch(/<label[^>]*for="builder-min">Min\. dropbacks<\/label>/);
        expect(html).toMatch(/<select id="builder-marks"[^>]*>[\s\S]*?<option value="dots" selected="">Team colours<\/option>/);
        expect(html).toContain('138 of 138 qualified passers');
        const rows = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect(rows.match(/<tr>/g)).toHaveLength(138);
        const top = PLAYERS.passing.find((r: any) => r.EPAplay_rank === 1);
        expect(rows).toContain(`<a href="/players/${top.player_id}?season=2026"`);
        // the canvas is named for the players
        expect(html).toMatch(/<div role="img"[^>]*aria-label="Pass SR% vs EPA\/DB: Passing \(2026\)"/);
    });

    test('the player table scrolls inside its own box, with the team abbreviated on a phone', async () => {
        const html = await islandMarkup('cfb', `${P}&category=passing`, ON);
        // the minimum box takes the row's width: at its own default width (w-auto) it ran past a 390px screen
        expect(html).toMatch(/<input id="builder-min" class="form-control form-control-md" type="number"/);
        const table = html.slice(html.indexOf('id="points_table"'));
        expect(table).toMatch(/<div class="table-responsive">\s*<table /);
        const rows = table.slice(table.indexOf('<tbody>'), table.indexOf('</tbody>'));
        const short = rows.match(/<span class="d-md-none">[^<]+<\/span><span class="d-none d-md-inline">[^<]+<\/span>/g) ?? [];
        expect(short).toHaveLength(138);
        const ohioState = PLAYERS.passing.filter((r: any) => r.pos_team === 'Ohio State').length;
        expect(ohioState).toBeGreaterThan(0);
        expect(short.filter((t) => t === '<span class="d-md-none">OSU</span><span class="d-none d-md-inline">Ohio State</span>')).toHaveLength(ohioState);
        // a team on the meme list is lowercase in both forms, as everywhere else
        expect(short.filter((t) => t === '<span class="d-md-none">uga</span><span class="d-none d-md-inline">georgia</span>'))
            .toHaveLength(PLAYERS.passing.filter((r: any) => r.pos_team === 'Georgia').length);
    });

    test('a ?pos= nobody plays this season reads as All Positions, not an empty chart', async () => {
        const html = await islandMarkup('cfb', `${P}&category=passing&pos=WR`, ON);
        expect(html).toMatch(/<select id="builder-pos"[^>]*>\s*<option value="all" selected="">All Positions<\/option>/);
        expect(html).toContain('138 of 138 qualified passers');
    });

    test('?pos and ?min filter the table on load, and the count says by how much', async () => {
        const html = await islandMarkup('cfb', `${P}&category=receiving&pos=WR&min=60`, ON);
        const kept = filterPlayers(PLAYERS.receiving.map((r: any) => ({ pos: r.position_group, vol: r.targets })), 'WR', 60).length;
        expect(kept).toBeGreaterThan(10);
        expect(kept).toBeLessThan(729);
        const rows = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect(rows.match(/<tr>/g)).toHaveLength(kept);
        expect(html).toContain(`${kept} of 729 qualified receivers (the season leaderboards' minimum), at least 60 targets.`);
        expect(html).toMatch(/<div role="img"[^>]*aria-label="[^"]*\(Filtered\)"/);
    });
});

describe("'chart-builder-players' on: player mode on the real nfl 2025 rows", () => {
    const ON = { flagOverrides: { 'chart-builder-players': true } } as any;
    const NFL = PLAYERS_BY.nfl;
    const P = 'season=2025&entity=player&category=receiving';
    const ids = (name: string) => ['player_id', name, 'team_id', 'pos_team', 'position_group', 'conference', 'fbs_class'];

    test('the fixture is the README\'s capture: 34 passers, 48 rushers, 196 receivers, 32 teams', () => {
        expect([NFL.passing.length, NFL.rushing.length, NFL.receiving.length, NFL.team_info.length]).toEqual([34, 48, 196, 32]);
    });

    test('receiving: one ranked nfl read, every qualified receiver, string GSIS ids kept, nfl colours for all 32 teams', async () => {
        const props = island(await render('nfl', P, ON));
        expect(feed.calls).toEqual([]);
        expect(feed.colorLeagues).toEqual(['nfl']);
        expect(feed.ranked).toEqual([{ table: 'receiving', season: 2025, metrics: ['TEPA', 'EPAplay', 'success'], league: 'nfl', idColumns: [...ids('receiver_player_name'), 'targets'] }]);
        expect(props).toMatchObject({ league: 'nfl', season: '2025', x: 'EPAplay', y: 'success', mode: 'dots',
            player: { entity: 'player', category: 'receiving', pos: 'all', min: 0, links: true } });
        expect(props.points).toHaveLength(196);
        expect(Object.keys(props.player.colors)).toHaveLength(32);
        const top = NFL.receiving.find((r: any) => r.TEPA_rank === 1);
        expect(top.player_id).toMatch(/^00-\d{7}$/);
        // the dot colours are the nfl team's own, not a cfb team's that shares the small id
        const info = NFL.team_info.find((t: any) => t.team_id === top.team_id);
        expect(props.player.colors[String(top.team_id)]).toEqual({ color: info.color, alt_color: info.alt_color });
        const p = props.points.find((q: any) => q.player_id === top.player_id);
        expect(p).toMatchObject({ name: top.receiver_player_name, pos: top.position_group, team_id: top.team_id, conference: top.conference,
            x_rank: top.EPAplay_rank, y_rank: top.success_rank });
        expect(p.x).toBeCloseTo(top.EPAplay, 4);
        expect(p.y).toBeCloseTo(top.success, 4);
        expect(p.vol).toBe(top.targets);
    });

    test('the island: the positions the rows hold, one /nfl/players/<gsis> link per receiver, the canvas named for them', async () => {
        const html = await islandMarkup('nfl', P, ON);
        const pos = html.slice(html.indexOf('<select id="builder-pos"'), html.indexOf('</select>', html.indexOf('<select id="builder-pos"')));
        expect([...pos.matchAll(/<option value="(\w+)"/g)].map((m) => m[1])).toEqual(['all', 'RB', 'WR', 'TE']);
        expect(html).toMatch(/<label[^>]*for="builder-min">Min\. targets<\/label>/);
        expect(html).toContain('196 of 196 qualified receivers');
        const rows = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect(rows.match(/<tr>/g)).toHaveLength(196);
        expect(rows.match(/<a href="\/nfl\/players\/00-\d{7}\?season=2025"/g)).toHaveLength(196);
        const top = NFL.receiving.find((r: any) => r.EPAplay_rank === 1);
        expect(rows).toContain(`<a href="/nfl/players/${top.player_id}?season=2025"`);
        expect(html).toMatch(/<div role="img"[^>]*aria-label="[^"]*: Receiving \(2025\)"/);
    });

    test('?pos and ?min filter the nfl table on load', async () => {
        const html = await islandMarkup('nfl', `${P}&pos=TE&min=60`, ON);
        // counted straight from the rows, not through the island's own filter
        const kept = NFL.receiving.filter((r: any) => r.position_group === 'TE' && r.targets >= 60).length;
        expect(kept).toBeGreaterThan(5);
        expect(kept).toBeLessThan(48);
        const rows = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
        expect(rows.match(/<tr>/g)).toHaveLength(kept);
        expect(html).toContain(`${kept} of 196 qualified receivers (the season leaderboards' minimum), at least 60 targets.`);
    });

    test.each([
        ['passing (the default)', '', 'passing', 'passer_player_name', 'dropbacks', 34, 'passers'],
        ['rushing', '&category=rushing', 'rushing', 'rusher_player_name', 'plays', 48, 'rushers'],
    ] as const)('%s: every qualified nfl player, read with its volume column', async (_, q, table, name, vol, n, noun) => {
        const html = await islandMarkup('nfl', `season=2025&entity=player${q}`, ON);
        expect(feed.ranked).toEqual([{ table, season: 2025, metrics: ['TEPA', 'EPAplay', 'success'], league: 'nfl', idColumns: [...ids(name), vol] }]);
        expect(html).toContain(`${n} of ${n} qualified ${noun}`);
        expect(html).toMatch(/<label[^>]*for="builder-min">Min\. \w+<\/label>/);
    });
});
