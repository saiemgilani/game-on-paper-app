// GoP N15: /nfl/playoff-picture. The pure steps (the season, the seed groups, the wild-card round, the divisions) and
// the page's read and template, on real sdv-db producer output (fixtures/README.md, nfl-playoff-picture-2025.json.gz):
// sdv_db.nfl_season's season_sims and season_standings for 2025 as of Thursday 2025-12-11, as the Data API serves them.
import { readFileSync } from 'node:fs';
import { expectCompactTeamLogos } from './helpers/teamLogos';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
const rows = vi.hoisted(() => ({
    fn: (_table: string, _q: Record<string, string>): unknown[] => [],
    ttls: [] as ((c: { data?: unknown[] }) => number)[],
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: vi.fn(async (_source: unknown, table: string, q: Record<string, string>, ttl: (c: { data?: unknown[] }) => number, strict: boolean, timeoutMs?: number) => {
        // every read is strict and bounded: a failure or a stalled fetch rejects, and the page answers its 503
        expect(strict).toBe(true);
        expect(timeoutMs).toBeGreaterThan(0);
        rows.ttls.push(ttl);
        return rows.fn(table, q);
    }),
}));
import NflPlayoffPictureRoute from '../src/features/playoffPicture/nfl/NflPlayoffPictureRoute.astro';
import StandingsRoute from '../src/components/routes/StandingsRoute.astro';
import Header from '../src/components/Header.astro';
import PlayoffPicturePage from '../src/pages/nfl/playoff-picture.astro';
import { prepareNflPlayoffPicture, type NflPlayoffPictureParams } from '../src/features/playoffPicture/nfl/route';
import { SDVRequestError } from '../src/resources/sdv';
import type { NflSimRow, NflStandingRow } from '../src/features/playoffPicture/nfl/data';
import {
    joinNflTeams, nflConferenceTables, nflDivisionTables, nflFormat, nflRecord, nflSeasonOf, nflSeedGroups, nflWildCardRound, type NflTeam,
} from '../src/features/playoffPicture/nfl/standings';
import { FLAGS } from '../src/utils/features';

const fx: { snapshot: { season: number; as_of_date: string }; sims: NflSimRow[]; standings: NflStandingRow[] } =
    JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/nfl-playoff-picture-2025.json.gz', import.meta.url))).toString());
const teams = () => joinNflTeams(fx.sims, fx.standings);
const afc = () => nflConferenceTables(teams()).find((t) => t.name === 'AFC')!.rows;
const abbr = (r: NflTeam) => r.sim.team;

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
// every test starts from the fixture: a mock one test throws from must not leak into the next
const fixtureRows = (table: string, q: Record<string, string>): unknown[] =>
    (q.limit === '1' ? [fx.snapshot] : table === 'season_sims' ? fx.sims : fx.standings);
beforeEach(() => { rows.fn = fixtureRows; });
const order = (html: string, ts: string[]) => ts.map((t) => html.search(new RegExp(`>${t}<`)));
const increasing = (xs: number[]) => xs.every((x, i) => x >= 0 && (i === 0 || x > xs[i - 1]));

describe('the season and its format', () => {
    test('nflSeasonOf: March on is that year; January and February the year before', () => {
        expect(nflSeasonOf(new Date('2026-02-10T12:00:00Z'))).toBe(2025);
        expect(nflSeasonOf(new Date('2026-03-01T12:00:00Z'))).toBe(2026);
        expect(nflSeasonOf(new Date('2026-12-10T12:00:00Z'))).toBe(2026);
    });
    test('seven seeds and one bye from 2020; six and two before', () => {
        expect(nflFormat(2020)).toEqual({ seeds: 7, byes: 1 });
        expect(nflFormat(2019)).toEqual({ seeds: 6, byes: 2 });
    });
    test('nflRecord shows ties only when there are some', () => {
        expect(nflRecord(10, 3, 0)).toBe('10-3');
        expect(nflRecord(8, 4, 1)).toBe('8-4-1');
        expect(nflRecord(null, 1, 0)).toBe('—');
    });
});

describe('the tables', () => {
    test('every team joins its standing; two conferences of 16, eight divisions of 4', () => {
        const t = teams();
        expect(t).toHaveLength(32);
        expect(t.every((r) => r.standing?.team_id === r.sim.team_id)).toBe(true);
        expect(nflConferenceTables(t).map((c) => [c.name, c.rows.length])).toEqual([['AFC', 16], ['NFC', 16]]);
        const divs = nflDivisionTables(t);
        expect(divs).toHaveLength(8);
        expect(divs.every((d) => d.rows.length === 4)).toBe(true);
    });
    test('seed groups: the bye, the other division leaders, the wild cards, the rest, in seed order', () => {
        const g = nflSeedGroups(2025, afc());
        expect(g.map((x) => [x.key, x.rows.length])).toEqual([['bye', 1], ['division', 3], ['wild_card', 3], ['out', 9]]);
        expect(g.map((x) => x.label)).toEqual(['First-round bye (1)', 'Division leaders (2-4)', 'Wild cards (5-7)', 'Outside the field']);
        expect(g[0].rows.map(abbr)).toEqual(['DEN']);
    });
    test('before 2020 the two byes are seeds 1-2 and the wild cards 5-6', () => {
        const g = nflSeedGroups(2019, afc());
        expect(g.map((x) => x.label)).toEqual(['First-round bye (1-2)', 'Division leaders (3-4)', 'Wild cards (5-6)', 'Outside the field']);
    });
    test('a day with an unseeded team is one unlabelled group in mean-seed order', () => {
        const t = afc().map((r, i) => (i === 0 ? { ...r, standing: null } : r));
        const [g, ...rest] = nflSeedGroups(2025, t);
        expect(rest).toEqual([]);
        expect(g.label).toBeNull();
        const means = g.rows.map((r) => r.sim.mean_seed ?? Infinity);
        expect(means).toEqual([...means].sort((a, b) => a - b));
    });
});

describe('the wild-card round', () => {
    test('2025: the 1 seed\'s bye, then 4 v 5, 3 v 6, 2 v 7', () => {
        const r = nflWildCardRound(2025, afc())!;
        const show = (u: any) => ('label' in u ? u.label : `${u.seed} ${u.team.sim.team}`);
        expect(r.games.map(([a, b]) => [show(a), show(b)])).toEqual([
            ['1 DEN', 'Bye'], ['4 PIT', '5 LAC'], ['3 JAX', '6 BUF'], ['2 NE', '7 HOU'],
        ]);
    });
    test('before 2020: two byes, then 4 v 5 and 3 v 6', () => {
        const r = nflWildCardRound(2019, afc())!;
        expect(r.games.map(([a, b]) => ['seed' in a ? a.seed : 0, 'seed' in b ? b.seed : 'Bye'])).toEqual([[1, 'Bye'], [2, 'Bye'], [4, 5], [3, 6]]);
    });
    test('no bracket unless every playoff seed is seated exactly once', () => {
        expect(nflWildCardRound(2025, afc().filter((r) => r.standing!.seed !== 7))).toBeNull();
    });
});

describe('prepareNflPlayoffPicture', () => {
    const astroFor = (url: string) => ({ url: new URL(url), locals: {} as App.Locals, response: { headers: new Headers() }, cache: { set: vi.fn() } }) as any;
    const cached = (A: any) => A.cache.set.mock.calls.at(-1)?.[0];
    const today = new Date('2025-12-11T23:00:00Z');
    let asked: [string, Record<string, string>][];
    beforeEach(() => {
        asked = [];
        rows.fn = (table, q) => {
            asked.push([table, q]);
            if (q.limit === '1') return [fx.snapshot];
            return table === 'season_sims' ? fx.sims : fx.standings;
        };
    });
    test('the current season\'s latest day: both tables on that day, cached for the season window', async () => {
        const A = astroFor('https://gameonpaper.com/nfl/playoff-picture?view=seeds');
        const r = (await prepareNflPlayoffPicture(A, today)) as NflPlayoffPictureParams;
        expect(r.view).toBe('seeds');
        expect(r.seasons).toEqual([2020, 2021, 2022, 2023, 2024, 2025]);
        expect(r.pick).toMatchObject({ season: 2025, fallback: false });
        expect(r.data!.sims).toHaveLength(32);
        expect(asked).toEqual([
            ['season_sims', { season: '2025', order: '-as_of_date', limit: '1', select: 'season,as_of_date' }],
            ['season_sims', { season: '2025', as_of_date: '2025-12-11', limit: '100' }],
            ['season_standings', { season: '2025', as_of_date: '2025-12-11', limit: '100' }],
        ]);
        expect(cached(A)).toMatchObject({ maxAge: 21600, tags: ['nfl'] });
        expect(A.locals.league).toBe('nfl');
    });
    test('an unknown view is the standings; a season outside the list is the current one', async () => {
        const r = (await prepareNflPlayoffPicture(astroFor('https://gameonpaper.com/nfl/playoff-picture?view=x&season=1990'), today)) as NflPlayoffPictureParams;
        expect(r.view).toBe('standings');
        expect(r.pick.season).toBe(2025);
    });
    test.each(['sims', 'standings'] as const)('a day whose %s have not landed is shown but never cached', async (missing) => {
        rows.fn = (table, q) => (q.limit === '1' ? [fx.snapshot] : table === `season_${missing}` ? [] : table === 'season_sims' ? fx.sims : fx.standings);
        const A = astroFor('https://gameonpaper.com/nfl/playoff-picture');
        const r = (await prepareNflPlayoffPicture(A, today)) as NflPlayoffPictureParams;
        expect(r.data).not.toBeNull();
        expect(cached(A)).toBe(false);
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
    });
    test('a current season with no snapshot yet falls back to the latest season that has one', async () => {
        rows.fn = (table, q) => {
            asked.push([table, q]);
            if (q.limit === '1') return q.season === '2026' ? [] : [fx.snapshot];
            return table === 'season_sims' ? fx.sims : fx.standings;
        };
        const r = (await prepareNflPlayoffPicture(astroFor('https://gameonpaper.com/nfl/playoff-picture'), new Date('2026-09-01T12:00:00Z'))) as NflPlayoffPictureParams;
        expect(r.current).toBe(2026);
        expect(r.pick).toMatchObject({ season: 2025, fallback: true });
        expect(r.data!.sims).toHaveLength(32);
    });
    test('an explicit past season reads that season only', async () => {
        rows.fn = (table, q) => { asked.push([table, q]); return fixtureRows(table, q).map((r) => (q.limit === '1' ? { ...(r as object), season: 2023 } : r)); };
        await prepareNflPlayoffPicture(astroFor('https://gameonpaper.com/nfl/playoff-picture?season=2023'), today);
        expect(asked[0]).toEqual(['season_sims', { season: '2023', order: '-as_of_date', limit: '1', select: 'season,as_of_date' }]);
        expect(asked.every(([, q]) => q.season === '2023')).toBe(true);
    });
    test('a read with rows is held for the window; an empty one a minute, so a late table shows up', async () => {
        rows.ttls = [];
        await prepareNflPlayoffPicture(astroFor('https://gameonpaper.com/nfl/playoff-picture'), today);
        expect(rows.ttls).toHaveLength(3);
        for (const ttl of rows.ttls) expect([ttl({ data: [{}] }), ttl({ data: [] })]).toEqual([6 * 60 * 60, 60]);
    });
    test('no snapshot at all: the page, empty, never cached', async () => {
        rows.fn = () => [];
        const A = astroFor('https://gameonpaper.com/nfl/playoff-picture');
        const r = (await prepareNflPlayoffPicture(A, today)) as NflPlayoffPictureParams;
        expect(r.data).toBeNull();
        expect(cached(A)).toBe(false);
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
    });
    test('a Data API outage is unavailable (a 503 page), not an empty season', async () => {
        rows.fn = (table) => { throw new SDVRequestError(503, table, 'unavailable'); };
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const A = astroFor('https://gameonpaper.com/nfl/playoff-picture');
        expect(await prepareNflPlayoffPicture(A, today)).toEqual({ unavailable: true });
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
        err.mockRestore();
    });
});

describe('the page', () => {
    const params = (view: NflPlayoffPictureParams['view']): NflPlayoffPictureParams => ({
        seasons: [2020, 2021, 2022, 2023, 2024, 2025], current: 2025,
        pick: { snapshot: fx.snapshot, season: 2025, fallback: false }, data: { sims: fx.sims, standings: fx.standings }, view,
    });
    const render = (p: NflPlayoffPictureParams) =>
        container.renderToString(NflPlayoffPictureRoute, { props: { data: p }, locals: { league: 'nfl', preview: true } as App.Locals });

    test('the flag is a preview flag (owner: no promotion without Akshay and Saiem)', () => {
        expect(FLAGS['nfl-playoff-picture']).toBe('preview');
    });
    test.each(['standings', 'seeds', 'divisions', 'rounds', 'bracket', 'draft'] as const)('the %s view renders every team', async (view) => {
        const html = await render(params(view));
        expect(html).toContain('data-flag="nfl-playoff-picture"');
        expect(html).toContain('NFL Playoff Picture, 2025');
        // every team links its page for the season shown, never the all-seasons page
        expect(html).toContain('href="/nfl/year/2025/team/7"');
        expect(html).not.toContain('href="/nfl/team/');
        if (view === 'bracket') {
            expect(html).toContain('img.team-logo-7');
        } else {
            expectCompactTeamLogos(html, 'nfl', 32);
            expect(html).toContain('nfl/500/den.png&amp;w=120&amp;h=120');
            expect(html).toContain('nfl/500-dark/den.png&amp;h=120&amp;w=120');
        }
        for (const t of view === 'bracket' ? ['DEN', 'HOU', 'CHI'] : ['DEN', 'NYJ', 'LA', 'NYG']) expect(html).toMatch(new RegExp(`>${t}<`));
    });
    test('standings: the seed groups head the AFC table', async () => {
        const html = await render(params('standings'));
        for (const l of ['First-round bye (1)', 'Division leaders (2-4)', 'Wild cards (5-7)', 'Outside the field']) expect(html).toContain(l);
    });
    test('standings: each conference lists its seeds in order', async () => {
        const html = await render(params('standings'));
        expect(increasing(order(html, ['DEN', 'NE', 'JAX', 'PIT', 'LAC', 'BUF', 'HOU']))).toBe(true);
    });
    test('draft: teams in mean-pick order', async () => {
        const html = await render(params('draft'));
        const first = [...fx.sims].sort((a, b) => (a.mean_pick ?? Infinity) - (b.mean_pick ?? Infinity)).slice(0, 4).map((r) => r.team);
        expect(increasing(order(html, first))).toBe(true);
    });
    test('a fallback season says whose snapshot it is', async () => {
        const html = await render({ ...params('standings'), current: 2026, pick: { snapshot: fx.snapshot, season: 2025, fallback: true } });
        expect(html).toContain('id="picture-fallback">The 2026 season has no projections yet.');
    });
    test('a day without standings: every team unseeded, dashes, and no bracket', async () => {
        const p = { ...params('bracket'), data: { sims: fx.sims, standings: [] } };
        expect(await render(p)).toContain('The standings on this day do not seat every playoff seed.');
        const html = await render({ ...p, view: 'standings' });
        expect(html).not.toContain('First-round bye (1)');
        expect(html).toContain('—');
    });
    test('a day with standings but no sims: the empty state, not tables of dashes', async () => {
        const html = await render({ ...params('standings'), data: { sims: [], standings: fx.standings } });
        expect(html).toContain('id="picture-empty">There are no projections for 2025.');
        expect(html).not.toContain('<table');
        expect(html).not.toContain('simulated seasons');
    });
    test('no snapshot: the page says so instead of empty tables', async () => {
        const html = await render({ ...params('standings'), pick: { snapshot: null, season: 2025, fallback: false }, data: null });
        expect(html).toContain('id="picture-empty">There are no projections for 2025.');
        expect(html).not.toContain('<table');
    });
});

describe("the 'nfl-playoff-picture' flag", () => {
    const page = async (preview: boolean) => {
        const read: string[] = [];
        rows.fn = (table, q) => { read.push(table); return fixtureRows(table, q); };
        const res = await container.renderToResponse(PlayoffPicturePage, {
            request: new Request('https://gameonpaper.com/nfl/playoff-picture'), locals: { league: 'nfl', preview } as App.Locals,
        }).catch((e: unknown) => e);
        // the container answers a rewrite with the 404 route's response, or rejects for want of one: either way no page
        return { body: res instanceof Response ? await res.text() : String(res), read };
    };
    test('off (a public viewer): the page is the 404 and reads nothing', async () => {
        const { body, read } = await page(false);
        expect(read).toEqual([]);
        expect(body).not.toContain('data-flag="nfl-playoff-picture"');
    });
    test('on (a preview viewer): the page', async () => {
        const { body, read } = await page(true);
        expect(read).toContain('season_sims');
        expect(body).toContain('data-flag="nfl-playoff-picture"');
    });
    test('/nfl/standings links the page only under the flag', async () => {
        const link = 'href="/nfl/playoff-picture"';
        const on = await container.renderToString(StandingsRoute, { props: { league: 'nfl', conferences: [] }, locals: { league: 'nfl', preview: true } as App.Locals });
        const off = await container.renderToString(StandingsRoute, { props: { league: 'nfl', conferences: [] }, locals: { league: 'nfl', preview: false } as App.Locals });
        const cfb = await container.renderToString(StandingsRoute, { props: { league: 'cfb', conferences: [] }, locals: { league: 'cfb', preview: true } as App.Locals });
        expect(on).toContain(link);
        expect(off).not.toContain(link);
        // an admin's ?admin_view=preview override rides along, or the link would land on the 404
        const admin = await container.renderToString(StandingsRoute, { props: { league: 'nfl', conferences: [] }, request: new Request('https://gameonpaper.com/nfl/standings?admin_view=preview'), locals: { league: 'nfl', preview: true } as App.Locals });
        expect(admin).toContain('href="/nfl/playoff-picture?admin_view=preview"');
        // the header's NFL menu too
        const head = (preview: boolean) => container.renderToString(Header, { request: new Request('https://gameonpaper.com/nfl/standings'), locals: { league: 'nfl', preview } as App.Locals });
        expect(await head(true)).toContain(link);
        expect(await head(false)).not.toContain(link);
        expect(cfb).not.toContain('>playoff picture</a>');
    });
});
