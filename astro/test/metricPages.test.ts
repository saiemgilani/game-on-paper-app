import { readFileSync } from 'node:fs';
import type { AstroGlobal } from 'astro';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { LEAGUES } from '../src/utils/league';
import { METRIC_YEAR, SDV_PLAYER_METRIC_CATEGORIES, SDV_TEAM_METRIC_CATEGORIES } from '../src/utils/constants';
import { FLAGS } from '../src/utils/features';
import { METRIC_GROUPS, METRIC_PAGES, metricBoardCopy, metricHubCopy, metricPage, metricPagePath, metricRows, metricSeasons, targetNote } from '../src/utils/metricPages';
import type { FootballLeague } from '../src/utils/teamLeaders';
import { withoutRoot } from './helpers/astroRoot';
import { renderLocals } from './helpers/renderLocals';

// 'metric-pages' (ACC-2026-0610). Real rows, cut from the public season files: every 2025 FBS team, the 2025 NFL
// passers and the 2024 college receivers (fixtures/metric-pages.json); the best seasons are team-leaders.json's.
const read = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}.json`, import.meta.url)).toString());
const fx = read('metric-pages');
const best = read('team-leaders');
const io = { fail: false, conferences: true, players: 'nfl_passing_2025', calls: [] as string[] };

vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    sdvIngestStamp: async () => undefined,
    retrieveTeamSummaries: async (q: { season: number }) => { io.calls.push(`teams ${q.season}`); return io.fail ? [] : fx.cfb_teams_2025; },
    retrieveAllTimePlayerSeasons: async () => (io.fail ? null : fx[io.players]),
}));
vi.mock('../src/resources/teamLeaders', async (orig) => ({
    ...(await orig<typeof import('../src/resources/teamLeaders')>()),
    retrieveTeamLeaders: async () => (io.fail ? null : best.cfb_all_time),
}));
vi.mock('../src/routes/leaderboards', async (orig) => ({
    ...(await orig<typeof import('../src/routes/leaderboards')>()),
    readPlayerRows: async (...args: any[]) => { io.calls.push(`players ${args[1]} ${args[4].conference?.name ?? 'all'}`); return io.fail ? [] : fx[io.players]; },
}));
vi.mock('../src/resources/sdv/teamSeason', async (orig) => {
    const real = await orig<typeof import('../src/resources/sdv/teamSeason')>();
    const { conferenceOptions, NFL_FILTER_OPTIONS } = await import('../src/utils/conferenceFilter');
    return { ...real, retrieveSeasonConferences: async (_: number, league: string) => (!io.conferences ? [] : league === 'nfl' ? NFL_FILTER_OPTIONS : conferenceOptions(fx.cfb_teams_2025)) };
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { Object.assign(io, { fail: false, conferences: true, players: 'nfl_passing_2025', calls: [] }); });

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
        const one = { cfb: { slug: 'sec', name: 'SEC' }, nfl: { slug: 'afc', name: 'AFC' } };
        for (const pick of ['title', 'description'] as const) {
            const all = LEAGUE_IDS.flatMap((l) => METRIC_PAGES.flatMap((p) => [metricHubCopy(p, l), metricBoardCopy(p, l, 2025, null), metricBoardCopy(p, l, 2024, null), metricBoardCopy(p, l, 2025, one[l])].map((c) => c[pick])));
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
        expect(targetNote(targets, 'cfb', 2024)).toBe('The 2024 play-by-play names no target on many incomplete passes, so targets run low.');
        expect(targetNote(targets, 'cfb', 2025)).toBeNull();
        expect(targetNote(targets, 'nfl', 2024)).toBeNull();
        expect(targetNote(metricPage('catch-rate')!, 'cfb', null)).toMatch(/^No numbers for 2004 to 2011 or 2021 to 2024/);
        expect(targetNote(metricPage('net-adjusted-epa')!, 'cfb', null)).toBeNull();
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
    test('no such metric, season, conference or depth: no page', async () => {
        for (const path of ['nope', 'net-adjusted-epa/1990', 'net-adjusted-epa/20255', 'net-adjusted-epa/2025/nope', 'net-adjusted-epa/2025/sec/x', `net-adjusted-epa/${METRIC_YEAR + 1}`]) {
            expect((await open('cfb', path)).load, path).toBeNull();
        }
        expect(io.calls).toEqual([]);
    });

    test('a season the stat lacks goes to the stat, a conference that was not there to the season; both keep the query', async () => {
        const gap = await open('cfb', 'catch-rate/2024/sec', '?a=1');
        expect([(gap.load as Response).status, gap.location]).toEqual([302, '/metrics/catch-rate?a=1']);
        const moved = await open('cfb', 'defense-epa-per-play/2025/big-east', '?a=1');
        expect([(moved.load as Response).status, moved.location]).toEqual([302, '/metrics/defense-epa-per-play/2025?a=1']);
    });

    test('a failed read is a 503 nobody caches, and never the whole board under a conference address', async () => {
        io.fail = true;
        const down = await open('cfb', 'defense-epa-per-play/2025');
        expect(down.response.status).toBe(503);
        expect(await down.html()).toContain('id="metric-unavailable"');
        const hub = await open('cfb', 'defense-epa-per-play');
        expect(hub.response.status).toBe(503);
        clean(await hub.html());
        Object.assign(io, { fail: false, conferences: false, calls: [] });
        const conference = await open('cfb', 'defense-epa-per-play/2025/sec');
        expect(conference.response.status).toBe(503);
        expect(io.calls).toEqual([]);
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

    test("a conference's board: its own order, the FBS rank beside it, both averages", async () => {
        const sec = fx.cfb_teams_2025.filter((r: any) => r.conference === 'SEC').toSorted((a: any, b: any) => a.EPAplay_def - b.EPAplay_def);
        const html = await (await open('cfb', 'defense-epa-per-play/2025/sec')).html();
        expect(html).toContain('<h1 class="fs-3 m-0">2025 SEC Defensive EPA per Play</h1>');
        const [rows] = bodyRows(html);
        expect(rows).toHaveLength(sec.length);
        sec.forEach((r: any, i: number) => expect(rows[i]).toContain(`/year/2025/team/${r.team_id}"`));
        expect(rows[0]).toContain('Oklahoma');
        expect(rows[0]).toMatch(/>3(?:rd)?<\/td>/); // third in FBS
        expect(html).toContain('FBS Rk');
        expect(html).toContain('Lower is better.');
        const average = html.match(/id="metric-average"[\s\S]*?<\/p>/)![0].replace(/<[^>]+>/g, '');
        expect(average).toContain('FBS average: 0.05. SEC average: 0.02.');
        clean(html);
    }, 60_000);

    test("a metric's front page: ten leaders, five best seasons, every season", async () => {
        const html = await (await open('cfb', 'defense-epa-per-play')).html();
        const [now, ever] = bodyRows(html);
        expect(now).toHaveLength(10);
        expect(ever.length).toBeLessThanOrEqual(5);
        expect(html).toContain('Best Seasons Since 2004');
        for (const y of metricSeasons(metricPage('defense-epa-per-play')!, 'cfb')) expect(html).toContain(`href="/metrics/defense-epa-per-play/${y}"`);
        clean(html);
    }, 60_000);

    test('an NFL player board: full team names, the count beside the stat', async () => {
        const { html, cache } = await open('nfl', 'passing-epa/2025');
        const page = await html();
        const [rows] = bodyRows(page);
        expect(rows).toHaveLength(fx.nfl_passing_2025.length);
        expect(rows[0]).toContain('D.Maye');
        expect(rows[0]).toContain('New England Patriots');
        expect(rows[0]).toContain('>150.98<');
        expect(rows[0]).toContain('>539<');
        expect(page).toContain('2025 by conference and division');
        expect(cache).toHaveBeenCalled();
        clean(page);
    }, 60_000);

    test('college targets in a season with missing ones say so', async () => {
        io.players = 'cfb_receiving_2024';
        const html = await (await open('cfb', 'targets/2024')).html();
        expect(html).toContain('id="metric-targets"');
        expect(html).toContain('so targets run low.');
        clean(html);
    }, 60_000);
});

describe('the sitemap', () => {
    const was = FLAGS['metric-pages'];
    afterEach(() => { (FLAGS as any)['metric-pages'] = was; });
    const sitemap = async () => (await ((await import('../src/pages/sitemap.xml')).GET as any)({} as any) as Response).text() as Promise<string>;

    test('lists the metrics and their seasons only once the pages are public', async () => {
        (FLAGS as any)['metric-pages'] = 'preview';
        expect(await sitemap()).not.toContain('/metrics');
        (FLAGS as any)['metric-pages'] = 'on';
        const xml = await sitemap();
        for (const league of LEAGUE_IDS) for (const p of METRIC_PAGES) expect(xml).toContain(`<loc>https://gameonpaper.com${metricPagePath(league, p.slug)}</loc>`);
        expect(xml).toContain('<loc>https://gameonpaper.com/metrics/catch-rate/2025</loc>');
        expect(xml).not.toContain('<loc>https://gameonpaper.com/metrics/catch-rate/2024</loc>');
        expect(LEAGUES.cfb.seasons).toContain(2024);
    });
});
