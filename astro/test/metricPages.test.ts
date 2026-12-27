import { readFileSync } from 'node:fs';
import type { AstroGlobal } from 'astro';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { METRIC_YEAR, SDV_PLAYER_METRIC_CATEGORIES, SDV_TEAM_METRIC_CATEGORIES } from '../src/utils/constants';
import { FLAGS } from '../src/utils/features';
import { METRIC_GROUPS, METRIC_PAGES, metricBoardPath, metricHubCopy, metricPage, metricPagePath, metricRows, metricSeasons, targetNote } from '../src/utils/metricPages';
import { LOW_ATTRIBUTION_SEASONS } from '../src/utils/targetEpaShade';
import type { FootballLeague } from '../src/utils/teamLeaders';
import { withoutRoot } from './helpers/astroRoot';
import { renderLocals } from './helpers/renderLocals';

// 'metric-pages' (ACC-2026-0610, 0664). Real rows, cut from the public season files: every 2025 FBS team, the 2025 NFL
// passers and the 2024 college receivers (fixtures/metric-pages.json); the best team seasons are team-leaders.json's.
const read = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}.json`, import.meta.url)).toString());
const fx = read('metric-pages');
const best = read('team-leaders');
const io = { fail: false, calls: 0 };

vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    sdvIngestStamp: async () => undefined,
    retrieveAllTimePlayerSeasons: async () => { io.calls++; return io.fail ? null : fx.nfl_passing_2025; },
}));
vi.mock('../src/resources/teamLeaders', async (orig) => ({
    ...(await orig<typeof import('../src/resources/teamLeaders')>()),
    retrieveTeamLeaders: async () => { io.calls++; return io.fail ? null : best.cfb_all_time; },
}));
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { Object.assign(io, { fail: false, calls: 0 }); });

const LEAGUE_IDS: FootballLeague[] = ['cfb', 'nfl'];

/** What the page file does: the load, then the page. */
async function open(league: FootballLeague, path: string, search = '') {
    const { prepareMetricPage } = await import('../src/routes/metricPages');
    const url = new URL(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/metrics${path ? `/${path}` : ''}${search}`);
    const response = { status: 200, headers: new Headers() };
    const cache = vi.fn();
    const Astro = {
        params: { path: path || undefined }, locals: renderLocals({ league, preview: true } as Partial<App.Locals>), url, response, cache: { set: cache },
        request: new Request(url), redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    } as unknown as AstroGlobal;
    const load = await prepareMetricPage(Astro, league);
    const html = async () => {
        const { default: Page } = await import('../src/components/metrics/MetricPages.astro');
        return container.renderToString(Page, { props: load as any, request: new Request(url), locals: Astro.locals });
    };
    return { load, html, response, cache, location: load instanceof Response ? load.headers.get('Location') : null };
}
const bodyRows = (html: string) => (html.match(/<tbody[\s\S]*?<\/tbody>/g) ?? []).map((t) => t.split('<tr').slice(1));
const clean = (html: string) => {
    const text = withoutRoot(html).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
    for (const bad of [/\bNaN\b/, /\bundefined\b/, /\bnull\b/, /\[object Object\]/]) expect(text).not.toMatch(bad);
};

describe('the catalog', () => {
    test('every metric is a column of its leaderboard, in a listed group, at one address', () => {
        expect(METRIC_PAGES.length).toBeGreaterThan(40);
        for (const p of METRIC_PAGES) {
            const table = (p.kind === 'team' ? SDV_TEAM_METRIC_CATEGORIES : SDV_PLAYER_METRIC_CATEGORIES) as Record<string, Record<string, unknown>>;
            expect(table[p.category], p.slug).toHaveProperty([p.metric]);
            expect(METRIC_GROUPS.map((g) => g.id)).toContain(p.group);
            expect(p.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
            expect(metricPage(p.slug)).toBe(p);
        }
        expect(new Set(METRIC_PAGES.map((p) => p.slug)).size).toBe(METRIC_PAGES.length);
    });

    test('no two pages share a title or a description', () => {
        for (const pick of ['title', 'description'] as const) {
            const all = LEAGUE_IDS.flatMap((l) => METRIC_PAGES.map((p) => metricHubCopy(p, l)[pick]));
            expect(new Set(all).size, pick).toBe(all.length);
        }
    });

    test('a season is listed only where the numbers exist', () => {
        const net = metricPage('net-adjusted-epa')!;
        const rate = metricPage('catch-rate')!;
        expect(metricSeasons(net, 'cfb')[0]).toBe(METRIC_YEAR);
        expect(metricSeasons(net, 'cfb').at(-1)).toBe(2004);
        // the college receiving file has no rate per target for these; the NFL's has every season
        expect(fx.cfb_receiving_2024.every((r: any) => r.catchpct === null && r.EPAplay === null && r.targets > 0)).toBe(true);
        for (const y of [2004, 2011, 2021, 2024]) expect(metricSeasons(rate, 'cfb')).not.toContain(y);
        for (const y of [2012, 2020, 2025]) expect(metricSeasons(rate, 'cfb')).toContain(y);
        expect(metricSeasons(rate, 'nfl')).toEqual(metricSeasons(net, 'nfl'));
    });

    test('the note on college targets', () => {
        const targets = metricPage('targets')!;
        expect(targetNote(targets, 'cfb')).toBe('In 2004, 2008 and 2021 to 2024 the play-by-play names no target on many incomplete passes, so targets run low.');
        expect(targetNote(targets, 'nfl')).toBeNull();
        expect(targetNote(metricPage('catch-rate')!, 'cfb')).toMatch(/^No numbers for 2004 to 2011 or 2021 to 2024/);
        expect(targetNote(metricPage('net-adjusted-epa')!, 'cfb')).toBeNull();
        // the seasons the note names are the shared list's
        expect([...LOW_ATTRIBUTION_SEASONS.cfb!].sort()).toEqual([2004, 2008, 2021, 2022, 2023, 2024]);
    });

    test('a defense that allows less comes first, and a row without the stat is left out', () => {
        const p = metricPage('defense-epa-per-play')!;
        const rows = metricRows(p, [...fx.cfb_teams_2025, { season: 2025, team_id: 1, pos_team: 'x', EPAplay_def: null }]);
        expect(rows).toHaveLength(fx.cfb_teams_2025.length);
        expect(rows[0].EPAplay_def_rank).toBe(1);
        expect(rows.at(-1)!.EPAplay_def).toBe(Math.max(...fx.cfb_teams_2025.map((r: any) => r.EPAplay_def)));
    });
});

describe('addresses', () => {
    test('no such metric, season or depth: no page', async () => {
        for (const path of ['nope', 'nope/2025', 'net-adjusted-epa/1990', 'net-adjusted-epa/20255', 'net-adjusted-epa/2025/sec/x', `net-adjusted-epa/${METRIC_YEAR + 1}`]) {
            expect((await open('cfb', path)).load, path).toBeNull();
        }
        expect(io.calls).toBe(0);
    });

    test("an old season address goes to that season's leaderboard, or to the stat when the season has none", async () => {
        for (const [league, path, to] of [
            ['cfb', 'defense-epa-per-play/2025', '/year/2025/teams/defensive?sort=EPAplay_def'], ['cfb', 'defense-epa-per-play/2025/sec', '/year/2025/teams/defensive?sort=EPAplay_def'],
            ['nfl', 'passing-epa/2025', '/nfl/year/2025/players/passing?sort=TEPA'], ['cfb', 'catch-rate/2024', '/metrics/catch-rate'],
        ] as const) {
            const page = await open(league, path);
            expect([(page.load as Response).status, page.location], path).toEqual([302, to]);
        }
        expect((await open('cfb', 'catch-rate/2024', '?a=1&admin_view=live')).location).toBe('/metrics/catch-rate?admin_view=live');
    });

    test('a failed read is a 503 nobody caches, with the leaderboard links still there', async () => {
        io.fail = true;
        const hub = await open('cfb', 'defense-epa-per-play');
        expect(hub.response.status).toBe(503);
        const html = await hub.html();
        expect(html).toContain('id="metric-unavailable"');
        expect(html).toContain('id="metric-leaderboard"');
        clean(html);
    });
});

describe('the pages, on real rows', () => {
    test('the list links every metric', async () => {
        for (const league of LEAGUE_IDS) {
            const html = await (await open(league, '')).html();
            for (const p of METRIC_PAGES) expect(html).toContain(`href="${metricPagePath(league, p.slug)}"`);
            expect(html).toContain('data-flag="metric-pages"');
            clean(html);
        }
    }, 60_000);

    test("a metric's page: what it means, the five best seasons, every season's leaderboard and no table of a season", async () => {
        const p = metricPage('defense-epa-per-play')!;
        const html = await (await open('cfb', p.slug)).html();
        expect(html.match(/id="metric-about"[\s\S]*?<\/p>/)![0]).toContain('Lower is better.');
        const tables = bodyRows(html);
        expect(tables).toHaveLength(1);
        const [ever] = tables;
        expect(ever).toHaveLength(5);
        const first = metricRows(p, best.cfb_all_time)[0];
        expect(ever[0]).toContain(`/year/${first.season}/team/${first.team_id}"`);
        expect(html).toContain('Best Seasons Since 2004');
        for (const y of metricSeasons(p, 'cfb')) expect(html).toContain(`href="${metricBoardPath(p, 'cfb', y)}"`);
        expect(html).toMatch(new RegExp(`id="metric-leaderboard"[^>]*>\\s*${METRIC_YEAR} leaderboard`));
        clean(html);
    }, 60_000);

    test('an NFL player stat: full team names, the count beside the stat', async () => {
        const { html, cache } = await open('nfl', 'passing-epa');
        const page = await html();
        const [rows] = bodyRows(page);
        expect(rows).toHaveLength(5);
        for (const text of ['D.Maye', 'New England Patriots', '>150.98<', '>539<', '>2025<']) expect(rows[0]).toContain(text);
        expect(cache).toHaveBeenCalled();
        clean(page);
    }, 60_000);

    test('a stat with no all-time board: no read and no empty table; a college target stat says which seasons run off', async () => {
        const rate = await (await open('nfl', 'catch-rate')).html();
        expect(io.calls).toBe(0);
        expect(rate).not.toContain('id="metric-all-time"');
        expect(rate).toContain('id="metric-seasons"');
        const targets = await (await open('cfb', 'targets')).html();
        expect(targets).toContain('so targets run low.');
        for (const html of [rate, targets]) clean(html);
    }, 60_000);
});

describe('the sitemap', () => {
    const was = FLAGS['metric-pages'];
    afterEach(() => { (FLAGS as any)['metric-pages'] = was; });
    const sitemap = async () => (await ((await import('../src/pages/sitemap.xml')).GET as any)({} as any) as Response).text() as Promise<string>;

    test('lists the metrics only once the pages are public', async () => {
        (FLAGS as any)['metric-pages'] = 'preview';
        expect(await sitemap()).not.toContain('/metrics');
        (FLAGS as any)['metric-pages'] = 'on';
        const xml = await sitemap();
        for (const league of LEAGUE_IDS) for (const p of METRIC_PAGES) expect(xml).toContain(`<loc>https://gameonpaper.com${metricPagePath(league, p.slug)}</loc>`);
        expect(xml).not.toMatch(/\/metrics\/[a-z0-9-]+\/\d{4}/);
    });
});
