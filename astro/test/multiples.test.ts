// S11, the league small multiples (/charts/league and the /nfl twin, behind 'league-multiples'): the view in the URL, the
// axis, the values and the median, the reads, the loader, the template and the gate, on real Data API rows:
// fixtures/league-multiples-2025.json.gz holds the page's own reads (see fixtures/README.md). Expected values are worked
// out here from the raw rows, apart from the code under test.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { MultiplesLeague, MultiplesMetric, SeasonTeam, SplitRow } from '../src/utils/multiples';
import { withoutRoot } from './helpers/astroRoot';

const reads = vi.fn();
const colorReads = vi.fn();
// the weeks between a season's kickoff and its metrics' release (METRIC_YEAR a year behind)
const released = vi.hoisted(() => ({ year: undefined as number | undefined }));
vi.mock('../src/utils/constants', async (orig) => {
    const real = await orig<typeof import('../src/utils/constants')>();
    return Object.defineProperty({ ...real }, 'METRIC_YEAR', { enumerable: true, get: () => released.year ?? real.METRIC_YEAR });
});
// no live Data API (helpers/networkGuard.ts): every read the mocks below leave gets an empty answer
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: (...a: unknown[]) => reads(...a), retrieveTeamColors: (...a: unknown[]) => colorReads(...a),
}));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : 'test') }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

const { buildMultiples, isMultiplesPath, median, multiplesHref, parseMetric, pickConference, seasonConferences } = await import('../src/utils/multiples');
const { MULTIPLES_COLUMNS, retrieveMultiples } = await import('../src/resources/multiples');
const { MULTIPLES_CACHE, prepareMultiples } = await import('../src/routes/league');
const { CACHE_KEY_PARAMS } = await import('../src/utils/cacheKey');
const { METRIC_YEAR } = await import('../src/utils/constants');
const { default: Header } = await import('../src/components/Header.astro');
const { FLAGS } = await import('../src/utils/features');
const { onRequest } = await import('../src/middleware');
const { PREVIEW_COOKIE, mintPreviewCookie } = await import('../src/utils/preview');
const { GET: sitemap } = await import('../src/pages/sitemap.xml');

type Ids<T> = { [K in keyof T]: K extends 'game_id' | 'team_id' | 'opponent_id' ? number : T[K] };
type Raw = { splits: Ids<SplitRow>[]; teams: Ids<SeasonTeam>[]; colors: { team_id: number; color: string | null; alt_color: string | null }[] };
const FX: Record<MultiplesLeague, Raw> = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/league-multiples-2025.json.gz', import.meta.url))).toString());
const BOTH = ['cfb', 'nfl'] as const;

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => serve());
afterEach(() => { released.year = undefined; vi.restoreAllMocks(); });

function serve() {
    reads.mockReset();
    colorReads.mockReset();
    reads.mockImplementation(async (src: { schema: MultiplesLeague }, table: string) => (table === 'team_summaries' ? FX[src.schema].teams : FX[src.schema].splits));
    colorReads.mockImplementation(async (lg: MultiplesLeague) => Object.fromEntries(FX[lg].colors.map((c) => [String(c.team_id), c])));
}
const build = async (lg: MultiplesLeague, slug: string, metric: MultiplesMetric, edit: (rows: SplitRow[]) => SplitRow[] = (r) => r) => {
    const { splits, teams } = await retrieveMultiples(lg, 2025);
    return buildMultiples(edit(splits), teams, pickConference(seasonConferences(lg, teams), slug).conference!, metric, lg);
};
const byDate = (a: Ids<SplitRow>, b: Ids<SplitRow>) => Date.parse(a.game_date) - Date.parse(b.game_date);
/** a team's raw rows, in date order */
const raw = (lg: MultiplesLeague, name: string) => {
    const id = FX[lg].teams.find((t) => t.pos_team === name)!.team_id;
    return FX[lg].splits.filter((r) => r.team_id === id).sort(byDate);
};
const other = (lg: MultiplesLeague, r: Ids<SplitRow>) => FX[lg].splits.find((o) => o.game_id === r.game_id && o.team_id === r.opponent_id)!;
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;

describe('the view in the URL', () => {
    test('the metric falls back to offense, and every parameter of a link reaches the cache key', () => {
        expect(['off', 'def', 'margin', null, 'toString', 'OFF'].map(parseMetric)).toEqual(['off', 'def', 'margin', 'off', 'off', 'off']);
        expect(multiplesHref('nfl', { season: 2025, conference: 'nfc-south', metric: 'def' })).toBe('/nfl/charts/league?season=2025&conference=nfc-south&metric=def');
        expect(multiplesHref('cfb', { season: 2025, conference: '', metric: 'off' })).toBe('/charts/league?season=2025&metric=off');
        for (const k of ['season', 'conference', 'metric']) expect(CACHE_KEY_PARAMS.has(k), k).toBe(true);
    });
    test("the season's own conferences; the NFL's two, then its divisions; an unknown one is the first", async () => {
        const cfb = seasonConferences('cfb', (await retrieveMultiples('cfb', 2025)).teams);
        expect(cfb.map((c) => c.name)).toEqual(['ACC', 'American Athletic', 'Big 12', 'Big Ten', 'Conference USA', 'FBS Independents', 'Mid-American', 'Mountain West', 'Pac-12', 'SEC', 'Sun Belt']);
        const nfl = seasonConferences('nfl', (await retrieveMultiples('nfl', 2025)).teams);
        expect(nfl.map((c) => c.name)).toEqual(['AFC', 'NFC', 'AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West']);
        expect(pickConference(cfb, 'SEC')).toMatchObject({ conference: { name: 'SEC' }, known: true });
        expect(pickConference(cfb, 'big-east')).toMatchObject({ conference: { name: 'ACC' }, known: false });
        expect(pickConference(cfb, null)).toMatchObject({ conference: { name: 'ACC' }, known: true });
        expect(pickConference([], 'sec')).toEqual({ conference: undefined, known: false });
    });
});

describe('the charts', () => {
    test('SEC 2025: 16 teams by name, Georgia in lower case, 15 weeks and four of the postseason', async () => {
        const m = await build('cfb', 'sec', 'off');
        expect(m.teams.map((t) => t.name)).toEqual(['Alabama', 'Arkansas', 'Auburn', 'Florida', 'georgia', 'Kentucky', 'LSU', 'Mississippi State', 'Missouri', 'Oklahoma', 'Ole Miss', 'South Carolina', 'Tennessee', 'Texas', 'Texas A&M', 'Vanderbilt']);
        expect(m.weeks.map((w) => w.label).join(' ')).toBe('1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 P1 P2 P3 P4');
        expect(m.weeks.map((w) => w.x)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
        expect(m.scale).toEqual({ min: -0.5, max: 0.75 });
    });
    test("each side's value is the row's own, the opponent's, or the difference", async () => {
        for (const [lg, slug, name] of [['cfb', 'sec', 'Alabama'], ['nfl', 'nfc-south', 'CAR']] as const) {
            const rows = raw(lg, name);
            const of = async (m: MultiplesMetric) => (await build(lg, slug, m)).teams.find((t) => t.name === name)!.games.map((g) => g.y);
            expect(await of('off'), name).toEqual(rows.map((r) => r4(r.epa_per_play!)));
            expect(await of('def'), name).toEqual(rows.map((r) => r4(other(lg, r).epa_per_play!)));
            expect(await of('margin'), name).toEqual(rows.map((r) => r4(r.epa_per_play! - other(lg, r).epa_per_play!)));
        }
    });
    test('a game says its week, its site, its opponent and its score', async () => {
        const rows = raw('cfb', 'Alabama');
        const games = (await build('cfb', 'sec', 'off')).teams[0].games;
        const score = (i: number) => `${rows[i].points_for! > rows[i].points_against! ? 'W' : 'L'} ${rows[i].points_for}-${rows[i].points_against}`;
        expect(games[0]).toEqual({ x: 1, y: -0.01, label: 'Week 1 at Florida State, L 17-31' });
        expect(games.find((g) => g.x === 5)!.label).toMatch(/^Week 5 at georgia, W \d/);
        expect(games.find((g) => g.x === 13)!.label).toMatch(/^Week 13 vs Eastern Illinois Panthers, W \d/); // FCS: the row's own name
        // the first round was at Oklahoma; the title game and the quarterfinal were at neutral sites, so "vs" whoever was the home team
        expect(rows.slice(-3).map((r) => [r.is_home, r.neutral_site])).toContainEqual([false, true]);
        expect(games.slice(-3).map((g) => g.label)).toEqual([`Week 15 vs georgia, ${score(12)}`, `Postseason at Oklahoma, ${score(13)}`, `Postseason vs Indiana, ${score(14)}`]);
        const tie = raw('nfl', 'DAL').find((r) => r.points_for === r.points_against)!;
        expect((await build('nfl', 'nfc', 'off')).teams.find((t) => t.name === 'DAL')!.games.find((g) => g.x === tie.week)!.label).toContain(`, T ${tie.points_for}-${tie.points_against}`);
    });
    test("a playoff run takes the postseason's weeks in order, though the producer calls them all week 1", async () => {
        const run = raw('cfb', 'Indiana').filter((r) => r.season_type === 3);
        expect(run.map((r) => [r.week, r.game_date])).toEqual([[1, '2026-01-01'], [1, '2026-01-09'], [1, '2026-01-19']]);
        const m = await build('cfb', 'big-ten', 'off');
        const label = new Map(m.weeks.map((w) => [w.x, w.label]));
        // counted from the conference's first bowl, December 13
        expect(m.teams.find((t) => t.name === 'Indiana')!.games.slice(-3).map((g) => label.get(g.x))).toEqual(['P4', 'P5', 'P6']);
    });
    test('a postseason week runs Tuesday to Monday: a Monday bowl ends one, a Tuesday bowl opens the next', async () => {
        const m = await build('cfb', 'sun-belt', 'off');
        const label = new Map(m.weeks.map((w) => [w.x, w.label]));
        const bowl = (name: string) => {
            const { game_date } = raw('cfb', name).find((r) => r.season_type === 3)!;
            return [game_date, new Date(game_date).getUTCDay(), label.get(m.teams.find((t) => t.name === name)!.games.at(-1)!.x)];
        };
        expect(['Troy', 'Southern Miss', 'App State', 'Coastal Carolina'].map(bowl)).toEqual([
            ['2025-12-16', 2, 'P1'], ['2025-12-23', 2, 'P2'], ['2025-12-29', 1, 'P2'], ['2025-12-30', 2, 'P3'],
        ]);
    });
    test('two games in one week sit half a step apart, in date order', async () => {
        const twice = raw('cfb', 'Kansas State').filter((r) => r.week === 1 && r.season_type === 2);
        expect(twice.map((r) => r.game_date)).toEqual(['2025-08-23', '2025-08-30']);
        const games = (await build('cfb', 'big-12', 'off', (rows) => rows.toReversed())).teams.find((t) => t.name === 'Kansas State')!.games;
        expect(games.slice(0, 3).map((g) => g.x)).toEqual([1, 1.5, 2]);
        expect(games.slice(0, 2).map((g) => g.y)).toEqual(twice.map((r) => r4(r.epa_per_play!)));
    });
    test("an NFL playoff row is not drawn: that page is the regular season's", async () => {
        const before = await build('nfl', 'nfc-south', 'off');
        // the table has no such row today, so this one is made from a real one
        expect(FX.nfl.splits.every((r) => r.season_type === 2)).toBe(true);
        const id = String(raw('nfl', 'CAR')[0].team_id);
        const after = await build('nfl', 'nfc-south', 'off', (rows) => [...rows, { ...rows.find((r) => r.team_id === id)!, season_type: 3, week: 1, game_id: '1', game_date: '2026-01-10' }]);
        expect(after).toEqual(before);
        expect(after.weeks.at(-1)!.label).toBe('18');
    });
    test('the all-star and spring season types are no part of it', async () => {
        const alabama = (rows: SplitRow[]) => rows.find((r) => r.team_id === '333')!;
        const extra = await build('cfb', 'sec', 'off', (rows) => [...rows, { ...alabama(rows), season_type: 4, week: 1 }, { ...alabama(rows), season_type: 5, week: 5 }]);
        expect(extra).toEqual(await build('cfb', 'sec', 'off'));
    });
    test("the median is of the conference's teams that week, from three teams up", async () => {
        expect([median([3, 1, 2]), median([4, 1, 3, 2]), median([5])]).toEqual([2, 2.5, 5]);
        const at = async (lg: MultiplesLeague, slug: string, metric: MultiplesMetric, x: number) => (await build(lg, slug, metric)).median.find((p) => p.x === x);
        // SEC week 8: 16 teams in 8 games, the two in the middle at 0.05 and 0.07
        const ids = new Set(FX.cfb.teams.filter((t) => t.conference === 'SEC').map((t) => t.team_id));
        const week8 = FX.cfb.splits.filter((r) => ids.has(r.team_id) && r.season_type === 2 && r.week === 8);
        expect([week8.length, new Set(week8.map((r) => r.game_id)).size]).toEqual([16, 8]);
        expect(await at('cfb', 'sec', 'off', 8)).toEqual({ x: 8, y: 0.06, teams: 16 });
        // a division's last week: four teams in two games keep their median, and the defense has its own
        const south = raw('nfl', 'CAR').concat(raw('nfl', 'TB'), raw('nfl', 'ATL'), raw('nfl', 'NO')).filter((r) => r.week === 18);
        expect(new Set(south.map((r) => r.game_id)).size).toBe(2);
        expect(await at('nfl', 'nfc-south', 'off', 18)).toEqual({ x: 18, y: -0.0835, teams: 4 });
        const allowed = south.map((r) => other('nfl', r).epa_per_play!).toSorted((a, b) => a - b);
        expect(await at('nfl', 'nfc-south', 'def', 18)).toEqual({ x: 18, y: r4((allowed[1] + allowed[2]) / 2), teams: 4 });
        // Big 12 week 1: three of the 16 teams played twice and count once, at their mean (all 19 games' median is 0.19)
        expect((await at('cfb', 'big-12', 'off', 1))).toEqual({ x: 1, y: 0.17, teams: 16 });
        // every week has its place: the SEC title game is two teams, a null where the line breaks, and so are P2 and P4
        const sec = await build('cfb', 'sec', 'off');
        expect(sec.median.map((p) => p.x)).toEqual(sec.weeks.map((w) => w.x));
        expect(sec.median.filter((p) => p.y === null).map((p) => [sec.weeks[p.x - 1].label, p.teams])).toEqual([['15', 2], ['P2', 2], ['P4', 1]]);
        // FBS Independents are two teams all season: no week has a median, so there is none at all
        expect((await build('cfb', 'fbs-independents', 'off')).median).toEqual([]);
        // one team twice and another once is three values and two teams: none either
        const two = new Set([2306, 239].map(String));
        const pair = await build('cfb', 'big-12', 'off', (rows) => rows.filter((r) => two.has(r.team_id)));
        expect(pair.teams.flatMap((t) => t.games).filter((g) => Math.floor(g.x) === 1)).toHaveLength(3);
        expect(pair.median).toEqual([]);
    });
    test('the net view has no median, which is zero by construction inside a conference; offense and defense have one', async () => {
        for (const [lg, slug] of [['cfb', 'sec'], ['nfl', 'afc']] as const) {
            expect((await build(lg, slug, 'margin')).median, slug).toEqual([]);
            for (const metric of ['off', 'def'] as const) expect((await build(lg, slug, metric)).median.length, `${slug} ${metric}`).toBeGreaterThan(10);
        }
    });
    test('a game without both sides has no defense or net point, and never a zero', async () => {
        const gone = raw('nfl', 'CAR')[0];
        const cut = (rows: SplitRow[]) => rows.filter((r) => !(r.game_id === String(gone.game_id) && r.team_id === String(gone.opponent_id)));
        const nulled = (rows: SplitRow[]) => rows.map((r) => (r.game_id === String(gone.game_id) && r.team_id === String(gone.team_id) ? { ...r, epa_per_play: null } : r));
        const games = async (m: MultiplesMetric, edit: typeof cut) => (await build('nfl', 'nfc-south', m, edit)).teams.find((t) => t.name === 'CAR')!.games.length;
        expect([await games('off', cut), await games('def', cut), await games('margin', cut)]).toEqual([17, 16, 16]);
        expect([await games('off', nulled), await games('def', nulled), await games('margin', nulled)]).toEqual([16, 17, 16]);
    });
    test('one scale holds every point of every chart, and zero', async () => {
        for (const metric of ['off', 'def', 'margin'] as const) for (const [lg, slug] of [['cfb', 'big-ten'], ['nfl', 'afc']] as const) {
            const { teams, scale } = await build(lg, slug, metric);
            const ys = teams.flatMap((t) => t.games.map((g) => g.y));
            expect(scale.min <= Math.min(0, ...ys) && scale.max >= Math.max(0, ...ys), `${slug} ${metric}`).toBe(true);
            expect(Math.min(...ys) - scale.min < 0.25 && scale.max - Math.max(...ys) < 0.25, `${slug} ${metric}`).toBe(true);
        }
        // zero stays on the scale when every game is well above it
        const good = await build('nfl', 'nfc-south', 'off', (rows) => rows.filter((r) => r.epa_per_play! > 0.25));
        expect(good.teams.flatMap((t) => t.games).length).toBeGreaterThan(0);
        expect(good.scale.min).toBe(0);
    });
});

describe('the reads', () => {
    test("the season's games and teams, strict and timed; ids are strings", async () => {
        for (const lg of BOTH) {
            serve();
            const { splits, teams, colors } = await retrieveMultiples(lg, 2025);
            const by = Object.fromEntries(reads.mock.calls.map((c) => [c[1], c]));
            expect(by.team_opponent_splits[2]).toEqual({ season: '2025', select: lg === 'nfl' ? MULTIPLES_COLUMNS : `${MULTIPLES_COLUMNS},opponent`, limit: '5000' });
            expect(by.team_summaries[2]).toEqual({ season: '2025', select: `team_id,pos_team,conference${lg === 'nfl' ? ',division' : ''}`, limit: '400' });
            for (const c of reads.mock.calls) expect([c[0].schema, c[4], c[5]]).toEqual([lg, true, 8000]);
            expect(splits.every((r) => [r.game_id, r.team_id, r.opponent_id].every((v) => typeof v === 'string'))).toBe(true);
            expect(teams.every((t) => typeof t.team_id === 'string')).toBe(true);
            expect(Object.keys(colors)).toHaveLength(teams.length);
            // KV keeps an empty answer a minute
            expect([by.team_opponent_splits[3]({ data: [] }), by.team_opponent_splits[3]({ data: [{}] }), by.team_summaries[3]({ data: [] })]).toEqual([60, 10_800, 60]);
        }
    });
    test('a read at its limit is a cut one, no teams is an outage, and no colors is neither', async () => {
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? FX.nfl.teams : Array.from({ length: 5000 }, () => FX.nfl.splits[0])));
        await expect(retrieveMultiples('nfl', 2025)).rejects.toThrow('5000-row limit');
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? [] : FX.nfl.splits));
        await expect(retrieveMultiples('nfl', 2025)).rejects.toThrow('no nfl teams for 2025');
        serve();
        colorReads.mockRejectedValue(new Error('500'));
        expect((await retrieveMultiples('nfl', 2025)).colors).toEqual({});
    });
});

function fakeAstro(path: string) {
    const cache: unknown[] = [];
    const headers = new Headers();
    return {
        astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers, status: 200 } } as any,
        cache, headers,
    };
}

describe('the loader', () => {
    test('a malformed or unserved season is a 404, and nothing is read', async () => {
        for (const [s, lg] of [['20x5', 'cfb'], ['2003', 'cfb'], ['2001', 'nfl'], ['2099', 'nfl']] as const) expect(await prepareMultiples(fakeAstro(`/charts/league?season=${s}`).astro, lg), s).toEqual({ notFound: true });
        expect(reads).not.toHaveBeenCalled();
    });
    test('the current season and first conference by default, held an hour', async () => {
        const { astro, cache } = fakeAstro('/nfl/charts/league');
        expect(await prepareMultiples(astro, 'nfl')).toMatchObject({ league: 'nfl', season: METRIC_YEAR, metric: 'off', conference: { name: 'AFC' } });
        expect(cache).toEqual([MULTIPLES_CACHE]);
        expect(MULTIPLES_CACHE).toEqual({ maxAge: 3600, swr: 21_600, tags: ['season'] });
        expect(astro.locals.league).toBe('nfl');
    });
    test('a made-up conference draws the first, uncached; so is a season without games', async () => {
        const { astro, cache } = fakeAstro('/charts/league?season=2025&conference=junk');
        expect(await prepareMultiples(astro, 'cfb')).toMatchObject({ conference: { name: 'ACC' } });
        expect(cache).toEqual([false]);
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? FX.cfb.teams : []));
        const none = fakeAstro('/charts/league?season=2025&conference=sec');
        expect(await prepareMultiples(none.astro, 'cfb')).toMatchObject({ conference: { name: 'SEC' }, charts: { weeks: [], median: [] } });
        expect([none.cache, none.astro.response.status]).toEqual([[false], 200]);
    });
    test('without the team colors the page still renders, and is not kept', async () => {
        for (const fail of [async () => ({}), async () => { throw new Error('500'); }]) {
            colorReads.mockImplementation(fail);
            const { astro, cache, headers } = fakeAstro('/charts/league?season=2025&conference=sec');
            const r = await prepareMultiples(astro, 'cfb') as any;
            expect([r.charts.teams.length, r.colors]).toEqual([16, {}]);
            expect([cache, astro.response.status, headers.get('Cache-Control')]).toEqual([[false], 200, 'no-store']);
        }
    });
    test.each(BOTH)("%s: a season whose metrics are not out goes to the current one, keeping the view, /preview and an admin's overrides", async (lg) => {
        released.year = 2025;
        const p = lg === 'nfl' ? '/nfl' : '';
        const view = 'season=2025&conference=sec&metric=def';
        expect(await prepareMultiples(fakeAstro(`${p}/charts/league?season=2026&conference=sec&metric=def&utm_source=x`).astro, lg)).toEqual({ redirect: `${p}/charts/league?${view}` });
        const { astro } = fakeAstro(`${p}/charts/league?season=2026&conference=sec&metric=def&admin_view=preview`);
        astro.originPathname = `/preview${p}/charts/league`;
        expect(await prepareMultiples(astro, lg)).toEqual({ redirect: `/preview${p}/charts/league?${view}&admin_view=preview` });
        expect(reads).not.toHaveBeenCalled();
    });
    test('a failed read: a 503, uncacheable', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        const { astro, cache, headers } = fakeAstro('/charts/league?season=2025&conference=sec');
        expect(await prepareMultiples(astro, 'cfb')).toMatchObject({ charts: null, conferences: [], asked: 'sec' });
        expect([cache, astro.response.status, headers.get('Cache-Control'), headers.get('Retry-After')]).toEqual([[false], 503, 'no-store', '60']);
    });
});

describe('the page', { timeout: 60_000 }, () => {
    const PAGES = { cfb: () => import('../src/pages/charts/league.astro'), nfl: () => import('../src/pages/nfl/charts/league.astro') };
    const render = async (lg: MultiplesLeague, query: string) => withoutRoot(await container.renderToString((await PAGES[lg]()).default, {
        request: new Request(`https://gameonpaper.com${lg === 'nfl' ? '/nfl' : ''}/charts/league${query}`), locals: { preview: true } as any,
    }));
    const text = (s: string) => s.replace(/<!--[\s\S]*?-->|<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const options = (html: string) => [...html.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1].replace(/&(amp|#38);/g, '&'));
    const tableRows = (html: string) => html.split('id="multiples-table"')[1].split('</table>')[0].split('<tr').slice(1).map((r) => r.split(/<t[hd](?=[ >])/).slice(1).map((c) => text(`<td${c}`)));

    test('SEC 2025: 16 buttons that name their team, one island, the scale in words and the numbers as a table', async () => {
        const html = await render('cfb', '?season=2025&conference=sec');
        expect(html.match(/<h1/g)).toHaveLength(1);
        expect(html).toContain('2025 SEC Off EPA/Play by Week</h1>');
        expect(html.match(/aria-label="Enlarge /g)).toHaveLength(16);
        expect(html).toContain('aria-label="Enlarge georgia"');
        expect(html.match(/<astro-island[^>]*LeagueMultiples/g)).toHaveLength(1);
        expect(html).toContain('img.team-logo-333 {'); // DarkModeLogos' dark-mode rule
        expect(text(html.split('id="multiples-scale">')[1].split('</p>')[0])).toBe('Every chart runs from -0.50 to 0.75 EPA/play, bottom to top. Select a team to compare it with the median of these teams. Data shown is from every game, FCS opponents and the postseason (P) included.');
        const rows = tableRows(html);
        expect(rows).toHaveLength(18); // the head, 16 teams, the median
        expect(new Set(rows.map((r) => r.length))).toEqual(new Set([20]));
        expect(rows[1].slice(0, 6)).toEqual(['Alabama', '-0.01', '0.59', '0.30', '—', '0.10']);
        for (const bad of ['NaN', 'undefined']) expect(text(html.split('data-flag="league-multiples"')[1]), bad).not.toContain(bad);
    });
    test('the selects are links that keep the rest of the view', async () => {
        const links = options(await render('nfl', '?season=2025&conference=nfc-south&metric=def'));
        expect(links).toContain('/nfl/charts/league?season=2024&conference=nfc-south&metric=def');
        expect(links).toContain('/nfl/charts/league?season=2025&conference=afc&metric=def');
        expect(links).toContain('/nfl/charts/league?season=2025&conference=nfc-south&metric=margin');
    });
    test('the NFL: a division by abbreviation, its own logos; defense says its axis is flipped, net is signed, has no median and says what zero means', async () => {
        const def = await render('nfl', '?season=2025&conference=nfc-south&metric=def');
        expect([...def.matchAll(/aria-label="Enlarge (\w+)"/g)].map((m) => m[1])).toEqual(['ATL', 'CAR', 'NO', 'TB']);
        expect(def).toContain('teamlogos/nfl/500/car.png');
        const intro = (html: string) => text(html.split('id="multiples-scale">')[1].split('</p>')[0]).replace(/&#39;/g, "'");
        expect(intro(def)).toBe("Every chart runs from 0.50 to -0.50 EPA/play, bottom to top. NOTE: y-axis is flipped to ensure 'good' performances are towards the top and 'bad' performances are towards the bottom. Select a team to compare it with the median of these teams. Data shown is from regular season games only.");
        expect(tableRows(def).at(-1)![0]).toBe('Median');
        const page = await render('nfl', '?season=2025&conference=nfc-south&metric=margin');
        expect(intro(page)).toMatch(/bottom to top\. Zero is the line to compare with: above it, a team gained more EPA\/play than it allowed\. Select a team to enlarge it\. Data/);
        const net = tableRows(page);
        expect(net.map((r) => r[0])).toEqual(['Team', 'ATL', 'CAR', 'NO', 'TB']);
        // Carolina's 17 games, each the row's EPA/play minus its opponent's, around its week 14 bye
        expect(net[2].slice(1)).toEqual(['-0.41', '-0.14', '+0.37', '-0.42', '+0.08', '-0.01', '+0.20', '-0.70', '+0.03', '-0.58', '-0.02', '-0.19', '+0.12', '—', '+0.01', '+0.03', '-0.43', '-0.03']);
    });
    test('two games in one week share a cell', async () => {
        const row = tableRows(await render('cfb', '?season=2025&conference=big-12')).find((r) => r[0] === 'Kansas State')!;
        expect(row[1]).toMatch(/^-?\d\.\d\d \/ -?\d\.\d\d$/);
    });
    test('no games and a failed read say so, under the controls', async () => {
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? FX.cfb.teams : []));
        const empty = await render('cfb', '?season=2025');
        expect(empty).toContain('id="multiples-empty"');
        expect(empty).not.toContain('id="multiples-grid"');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        const down = await render('nfl', '?season=2025&conference=afc');
        expect(down).toContain('id="multiples-unavailable"');
        expect(down.match(/<select id="multiples-/g)).toHaveLength(2);
        expect(options(down)).toContain('/nfl/charts/league?season=2024&conference=afc&metric=off');
    });
});

describe("the pages behind 'league-multiples'", () => {
    async function run(path: string, cookie?: string) {
        let rewrittenTo: string | undefined = 'never-called';
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }),
            locals: {}, cache: { set: () => {} },
            redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
        };
        await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
        return rewrittenTo;
    }
    const PATHS = ['/charts/league', '/charts/league/', '/charts/league?season=2025&conference=sec', '/nfl/charts/league', '/nfl/charts/league/'];

    test("everyone gets the page; back in preview only a preview viewer does, and off nobody does; the other charts are untouched", async () => {
        expect(FLAGS['league-multiples']).toBe('on');
        const preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        for (const p of PATHS) expect(await run(p), p).not.toBe('/404');
        for (const p of ['/charts/trends', '/charts/builder', '/nfl/charts/builder']) expect(await run(p), p).not.toBe('/404');
        for (const p of ['/charts/leagues', '/charts/league/x', '/nba/charts/league', '/league']) expect(isMultiplesPath(p), p).toBe(false);
        try {
            FLAGS['league-multiples'] = 'preview';
            for (const p of PATHS) {
                expect(await run(p), p).toBe('/404');
                expect(await run(p, preview), p).not.toBe('/404');
            }
            FLAGS['league-multiples'] = 'off';
            for (const p of PATHS) expect(await run(p, preview), p).toBe('/404');
        } finally { FLAGS['league-multiples'] = 'on'; }
    });
    test('the Charts menu and the sitemap list it only while the flag is public', async () => {
        const xml = async () => ((sitemap as any)({} as any) as Response).text();
        for (const [lg, href] of [['cfb', '/charts/league'], ['nfl', '/nfl/charts/league']] as const) {
            expect(await container.renderToString(Header, { locals: { league: lg } as App.Locals })).toContain(`href="${href}" id="nav-league-charts">`);
            expect(await container.renderToString(Header, { locals: { league: lg, flagOverrides: { 'league-multiples': false } } as any })).not.toContain('/charts/league');
        }
        const body = await xml();
        for (const p of ['/charts/league', '/nfl/charts/league']) expect(body).toContain(`<loc>https://gameonpaper.com${p}</loc>`);
        FLAGS['league-multiples'] = 'preview';
        try { expect(await xml()).not.toContain('/charts/league'); } finally { FLAGS['league-multiples'] = 'on'; }
    }, 60_000);
});
