// S10, 'rankings-analytics': the Movement, Volatility and GoP vs Polls views of /rankings and the NFL's GoP Power Rankings
// (/nfl/rankings): the week alignment, the rows each view shows, the loaders, the templates, the gate and the Plus teaser, on
// real Data API rows. fixtures/rankings-analytics.json.gz holds the page's own reads (see fixtures/README.md); the numbers
// typed here were read off the raw rows.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { FetchState } from 'astro/fetch';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CfbRating, NflRating, PollRow, PollSummary } from '../src/utils/rankings';
import { withoutRoot } from './helpers/astroRoot';
import { checkMoreBoard } from './helpers/columnPicker';

type Id<T> = Omit<T, 'team_id'> & { team_id: string | number };
const FX: {
    cfb: { poll_analytics: Record<string, Id<PollRow>[]>; poll_week_summary: Record<string, PollSummary[]>; ratings_weekly: Record<string, Id<CfbRating>[]> };
    nfl: { ratings_weekly: Record<string, NflRating[]> };
    espn: any;
} = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/rankings-analytics.json.gz', import.meta.url))).toString());

const reads = vi.fn();
const espn = vi.fn();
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
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => reads(...a) }));
vi.mock('../src/resources/espn', async (orig) => ({ ...(await orig<typeof import('../src/resources/espn')>()), retrieveRankings: () => espn() }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : 'test') }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

const R = await import('../src/utils/rankings');
const { RANKINGS_LIMIT, retrieveNflRatingsByWeek, retrievePollSummaries, retrievePolls } = await import('../src/resources/rankings');
const { RANKINGS_CACHE, pollPicker, preparePowerRankings, prepareRankings } = await import('../src/routes/rankings');
const { CACHE_KEY_PARAMS, plusGatedForEveryone } = await import('../src/utils/cacheKey');
const { METRIC_YEAR } = await import('../src/utils/constants');
const { FLAGS } = await import('../src/utils/features');
const { isPlusGatedPage, plusTeaserPage, PLUS_TEASER_ROWS } = await import('../src/utils/plus');
const { onRequest } = await import('../src/middleware');
const { PREVIEW_COOKIE, mintPreviewCookie } = await import('../src/utils/preview');
const { default: Header } = await import('../src/components/Header.astro');
const { GET: sitemap } = await import('../src/pages/sitemap.xml');

const INDIANA = '84', NOTRE_DAME = '87', ALABAMA = '333';
const str = <T extends { team_id: string | number }>(rows: T[]) => rows.map((r) => ({ ...r, team_id: String(r.team_id) }));
const polls2025 = str(FX.cfb.poll_analytics[2025]) as PollRow[];
const polls2004 = str(FX.cfb.poll_analytics[2004]) as PollRow[];
const ratings2025 = str(FX.cfb.ratings_weekly[2025]) as CfbRating[];
const ap = polls2025.filter((r) => r.poll === 'ap');
/** a 2025 poll's week against the ratings through the week before */
const compare = (poll: PollRow['poll'], week: number) => R.comparePoll(polls2025, ratings2025, { poll, season_type: 2, week, through: week - 1 });
/** the committee's rows as the producer files them */
const committee = (year: number) => (str(FX.cfb.poll_analytics[year]) as PollRow[]).filter((r) => r.poll === 'cfp');
// 'cfb-poll-ratings' has its own tests (cfbPollRatings.test.ts); off, the GoP vs Polls view is as it was
const ON = { preview: true, flagOverrides: { 'gop-plus': false, 'cfb-poll-ratings': false } };

let container: AstroContainer;
// the container registers no cache provider: this one keeps what each page asked for
const kept: unknown[] = [];
const states = Object.getPrototypeOf(FetchState.prototype);
const define = states.defineProviderGetters;
beforeAll(() => {
    states.defineProviderGetters = function (this: unknown, target: object) {
        define.call(this, target);
        if (!('cache' in target)) Object.defineProperty(target, 'cache', { value: { set: (v: unknown) => kept.push(v) }, enumerable: true, configurable: true });
    };
});
afterAll(() => { states.defineProviderGetters = define; });
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => {
    kept.length = 0;
    reads.mockReset();
    reads.mockImplementation(async (src: { schema: 'cfb' | 'nfl' }, table: string, q: Record<string, string>) => (FX[src.schema] as any)[table]?.[q.season] ?? []);
    espn.mockReset();
    espn.mockResolvedValue(FX.espn);
});
afterEach(() => { released.year = undefined; vi.useRealTimers(); vi.restoreAllMocks(); });

const q = (s: string) => new URLSearchParams(s);
function fakeAstro(path: string, locals: object = ON) {
    const cache: unknown[] = [];
    const headers = new Headers();
    return {
        astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: { ...locals } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers, status: 200 } } as any,
        cache, headers,
    };
}

describe('the weeks', () => {
    test('a season in order, the final poll last, and what each is called', () => {
        const weeks = R.pollWeeks(ap.toReversed());
        expect(weeks.map(R.weekSlug)).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', 'final']);
        expect(weeks.map(R.pollWeekTick)).toEqual(['2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13', '14', '15', '16', 'Final']);
        expect([R.pollWeekName(weeks[0]), R.pollWeekName(weeks[15]), R.pollWeekName({ poll: 'ap', season_type: 2, week: 1 }), R.pollWeekTick({ poll: 'ap', season_type: 2, week: 1 })]).toEqual(['Week 2', 'Final', 'Preseason', 'Pre']);
    });
    test("2004's AP poll has no week 2: the axis steps over it and the page can say so", () => {
        const weeks = R.pollWeeks(polls2004.filter((r) => r.poll === 'ap'));
        expect(weeks.slice(0, 3).map(R.pollWeekTick)).toEqual(['Pre', '3', '4']);
        expect(R.missingWeeks(weeks)).toEqual([2]);
        expect(R.missingWeeks(R.pollWeeks(ap))).toEqual([]);
        expect(R.missingWeeks([])).toEqual([]);
    });
});

describe('Movement', () => {
    const series = R.bumpSeries(ap);
    test('every ranked team once, a rank in at least one week, null exactly where the rows do not rank it', () => {
        expect(series).toHaveLength(47);
        for (const s of series) {
            expect(s.points.map(([x]) => x)).toEqual(Array.from({ length: 16 }, (_, i) => i));
            expect(s.points.some(([, rank]) => rank !== null), s.team_id).toBe(true);
        }
        const of = (id: string) => series.find((s) => s.team_id === id)!.points.map(([, rank]) => rank);
        expect(of(INDIANA)).toEqual([23, 22, 19, 11, 8, 7, 3, 2, 2, 2, 2, 2, 2, 2, 1, 1]);
        expect(of(ALABAMA)).toEqual([21, 19, 14, 17, 10, 8, 6, 4, 4, 4, 4, 10, 10, 10, 11, 9]);
        const cells = ap.filter((r) => r.rank !== null).length;
        expect(series.flatMap((s) => s.points).filter(([, rank]) => rank !== null)).toHaveLength(cells);
    });
    test('latest poll first, then the teams that dropped out, best rank first', () => {
        const last = ap.filter((r) => r.season_type === 3 && r.rank !== null).sort((a, b) => a.rank! - b.rank!).map((r) => r.team_id);
        expect(new Set(series.slice(0, 25).map((s) => s.team_id))).toEqual(new Set(last));
        expect(series[0].team_id).toBe(INDIANA);
        const best = series.slice(25).map((s) => Math.min(...s.points.map(([, rank]) => rank ?? 99)));
        expect(best).toEqual(best.toSorted((a, b) => a - b));
    });
    test('five places at a time, or one team; anything else is the top five', () => {
        const ranks = (asked: string | null) => R.pickSeries(series, asked).lines.map((s) => s.points.at(-1)![1]);
        expect(ranks(null)).toEqual([1, 2, 3, 4, 5]);
        expect(ranks('21-25').every((r) => r! >= 21)).toBe(true);
        expect(R.SHOW_GROUPS.flatMap((g) => R.pickSeries(series, g).lines)).toEqual(series.slice(0, 25));
        expect(R.pickSeries(series, ALABAMA)).toMatchObject({ show: ALABAMA, known: true, lines: [{ team_id: ALABAMA }] });
        expect(R.pickSeries(series, null)).toMatchObject({ show: '1-5', known: true });
        for (const bad of ['1-25', '9999999', 'toString']) expect(R.pickSeries(series, bad), bad).toMatchObject({ show: '1-5', known: false });
    });
    test('in and out: newest first, each with its place, as the producer flags and counts them', () => {
        const changes = R.pollChanges(ap);
        expect(changes).toHaveLength(15); // sixteen polls; the first has nobody to come in over
        expect(changes[0].week).toEqual({ poll: 'ap', season_type: 3, week: 1 });
        for (const c of changes) {
            const s = FX.cfb.poll_week_summary[2025].find((x) => x.poll === 'ap' && x.season_type === c.week.season_type && x.week === c.week.week)!;
            expect([c.entered.length, c.exited.length], R.pollWeekName(c.week)).toEqual([s.entries, s.exits]);
        }
        const raw = ap.filter((r) => r.season_type === 2 && r.week === 9);
        const nine = changes.find((c) => c.week.season_type === 2 && c.week.week === 9)!;
        expect(nine.exited).toEqual(raw.filter((r) => r.rank === null).sort((a, b) => a.prev_rank! - b.prev_rank!).map((r) => ({ team_id: r.team_id, place: r.prev_rank })));
        expect(nine.entered).toEqual(raw.filter((r) => r.rank !== null && r.prev_rank === null).sort((a, b) => a.rank! - b.rank!).map((r) => ({ team_id: r.team_id, place: r.rank })));
        expect(nine.entered).toHaveLength(4);
    });
});

describe('GoP vs Polls', () => {
    test("a week's poll goes with the ratings through the week before; no final poll, and no preseason one", () => {
        const weeks = (...a: Parameters<typeof R.compareWeeks>) => R.compareWeeks(...a).map((w) => { expect(w.through).toBe(w.week - 1); return w.week; });
        expect(weeks(polls2025, ratings2025, 'ap')).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
        expect(weeks(polls2025, ratings2025, 'cfp')).toEqual([11, 12, 13, 14, 15, 16]);
        // the final poll is ESPN's postseason week 1: a rating through "week 0" must not pair with it
        expect(weeks(polls2025, [...ratings2025, { ...ratings2025[0], through_week: 0 }], 'ap')).not.toContain(1);
        // ratings a week behind the poll: that week waits for them
        expect(weeks(polls2025, ratings2025.filter((r) => r.through_week < 15), 'ap').at(-1)).toBe(15);
        expect(weeks(polls2004, ratings2025, 'ap')).not.toContain(1);
        const c = compare('ap', 16);
        const row = (id: string) => c.ranked.find((r) => r.team_id === id);
        // the raw rows: through week 15 Indiana is GoP's No. 4, Notre Dame No. 1 and Alabama No. 11
        expect(row(INDIANA)).toEqual({ team_id: INDIANA, rank: 1, gop: 4, diff: -3, others: { coaches: 1, cfp: 1 } });
        expect(row(NOTRE_DAME)).toEqual({ team_id: NOTRE_DAME, rank: 9, gop: 1, diff: 8, others: { coaches: 9, cfp: 11 } });
        expect(row(ALABAMA)).toEqual({ team_id: ALABAMA, rank: 11, gop: 11, diff: 0, others: { coaches: 11, cfp: 9 } });
        expect([c.rated, c.others]).toEqual([136, ['coaches', 'cfp']]);
    });
    test("the poll's 25 in its order, then GoP's top 25 it leaves out", () => {
        for (const poll of R.POLL_KEYS) {
            const c = compare(poll, 14);
            expect(c.ranked.map((r) => r.rank), poll).toEqual(polls2025.filter((r) => r.poll === poll && r.season_type === 2 && r.week === 14 && r.rank !== null).map((r) => r.rank).sort((a, b) => a! - b!));
            const top = ratings2025.filter((r) => r.through_week === 13 && r.net_rank <= 25).map((r) => r.team_id);
            const polled = new Set(c.ranked.map((r) => r.team_id));
            expect(c.unranked.map((r) => r.team_id).toSorted(), poll).toEqual(top.filter((t) => !polled.has(t)).toSorted());
            expect(c.unranked.length, poll).toBeGreaterThan(0);
            expect(c.unranked.every((r) => r.rank === null && r.diff === null), poll).toBe(true);
            expect(c.unranked.map((r) => r.gop), poll).toEqual(c.unranked.map((r) => r.gop).toSorted((a, b) => a! - b!));
        }
    });
    test('a poll that is not out that week has no column; a team with no FBS game yet has no rating and no difference', () => {
        expect(compare('ap', 10).others).toEqual(['coaches']);
        const two = compare('ap', 2);
        const rated = new Set(ratings2025.filter((r) => r.through_week === 1).map((r) => r.team_id));
        const without = two.ranked.filter((r) => !rated.has(r.team_id));
        expect(without.length).toBeGreaterThan(0);
        for (const r of without) expect([r.gop, r.diff]).toEqual([null, null]);
        expect([two.rated, two.games]).toEqual([93, [1, 1]]);
    });
});

// ESPN files a committee ranking under the postseason in 2014 and 2020 alone, and neither has seen a bowl
describe("the committee's postseason row", () => {
    test('2014: the week 16 ranking filed twice, so it is dropped from the polls and the summaries', async () => {
        const raw = committee(2014);
        const order = (type: number, week: number) => raw.filter((r) => r.season_type === type && r.week === week && r.rank !== null).sort((a, b) => a.rank! - b.rank!).map((r) => r.team_id);
        expect(order(3, 1)).toHaveLength(25);
        expect(order(3, 1)).toEqual(order(2, 16));
        const rows = await retrievePolls(2014);
        expect(R.pollWeeks(rows.filter((r) => r.poll === 'cfp')).map(R.pollWeekTick)).toEqual(['10', '11', '12', '13', '14', '15', '16']);
        expect(R.pollWeeks(rows.filter((r) => r.poll === 'ap')).map(R.pollWeekTick).at(-1)).toBe('Final'); // the AP's is a real one
        const sums = await retrievePollSummaries(2014);
        expect(FX.cfb.poll_week_summary[2014].filter((r) => r.poll === 'cfp' && r.season_type === 3)).toMatchObject([{ chaos: 0 }]);
        expect(sums.filter((r) => r.season_type === 3).map((r) => r.poll).toSorted()).toEqual(['ap', 'coaches']);
    });
    test('2020: a new order, kept as Selection and set against the ratings through week 16, beside no other poll', async () => {
        const rows = await retrievePolls(2020);
        const ratings = str(FX.cfb.ratings_weekly[2020]) as CfbRating[];
        expect(R.pollWeeks(rows.filter((r) => r.poll === 'cfp')).map(R.pollWeekName)).toEqual(['Week 13', 'Week 14', 'Week 15', 'Week 16', 'Selection']);
        expect(R.missingWeeks(R.pollWeeks(rows.filter((r) => r.poll === 'cfp')))).toEqual([]);
        const weeks = R.compareWeeks(rows, ratings, 'cfp');
        expect(weeks.map((w) => [R.weekSlug(w), w.through])).toEqual([['13', 12], ['14', 13], ['15', 14], ['16', 15], ['selection', 16]]);
        const c = R.comparePoll(rows, ratings, weeks.at(-1)!);
        // the raw rows: Notre Dame is the committee's No. 4 after the ACC title game, and GoP's No. 9 through week 16 (No. 7 through week 15)
        expect(c.ranked.find((r) => r.team_id === NOTRE_DAME)).toEqual({ team_id: NOTRE_DAME, rank: 4, gop: 9, diff: -5, others: {} });
        expect([c.others, c.rated, c.ranked.length]).toEqual([[], 127, 25]);
        // a Selection waits for its own week's ratings
        expect(R.compareWeeks(rows, ratings.filter((r) => r.through_week < 16), 'cfp').map(R.weekSlug)).not.toContain('selection');
        expect(R.compareWeeks(rows, ratings, 'ap').every((w) => w.season_type === 2)).toBe(true);
        expect((await retrievePollSummaries(2020)).filter((r) => r.poll === 'cfp').at(-1)).toMatchObject({ season_type: 3, chaos: 28 });
    });
});

describe('GoP Power Rankings', () => {
    test('a week in the producer\'s order, each move against the week before, keyed by ESPN id', async () => {
        const rows = await retrieveNflRatingsByWeek(2025);
        const weeks = R.ratingWeeks(rows);
        expect([weeks[0], weeks.at(-1), weeks.length]).toEqual([2, 22, 21]);
        const last = R.powerRankings(rows, 22);
        expect(last.map((r) => r.net_rank)).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
        // the raw rows: LA 2nd both weeks, KC 18th then 19th, SF 8th both weeks
        const of = (id: string) => last.find((r) => r.team_id === id)!;
        expect([of('14').net_rank, of('14').move, of('12').net_rank, of('12').move, of('25').move]).toEqual([2, 0, 19, -1, 0]);
        expect(last.reduce((s, r) => s + r.move!, 0)).toBe(0); // places are only traded
        expect(R.powerRankings(rows, 2).every((r) => r.move === null)).toBe(true);
        // a hole in the weeks is never bridged
        expect(R.powerRankings(rows.filter((r) => r.as_of_week !== 21), 22).every((r) => r.move === null)).toBe(true);
    });
    test('the weeks read as the league names them', () => {
        expect([R.nflWeekName(18, 2025), R.nflWeekName(19, 2025), R.nflWeekName(22, 2025), R.nflWeekName(18, 2019), R.nflWeekName(21, 2019)])
            .toEqual(['Week 18', 'Wild Card', 'Super Bowl', 'Wild Card', 'Super Bowl']);
    });
    test('places: up is green, down is purple, none is a dash', () => {
        expect([R.places(3), R.places(-2), R.places(0), R.places(null)]).toEqual([
            { label: '▲ 3', class: 'hulk-text-green' }, { label: '▼ 2', class: 'hulk-text-purple' }, { label: '—', class: 'text-muted' }, { label: '—', class: 'text-muted' },
        ]);
    });
});

describe('the reads', () => {
    test("one season a read, ids as strings, the table's own columns", async () => {
        expect((await retrievePolls(2025))[0].team_id).toBeTypeOf('string');
        const [src, table, query, , strict] = reads.mock.calls[0];
        expect([src.schema, table, strict]).toEqual(['cfb', 'poll_analytics', true]);
        expect(query).toEqual({ season: '2025', select: 'season_type,week,poll,team_id,rank,prev_rank,entered,exited,points,first_place_votes', limit: '5000' });
        // a column the rows lack would fail the whole read
        for (const c of query.select.split(',')) expect(c in FX.cfb.poll_analytics[2025][0], c).toBe(true);
    });
    test('rows are kept three hours in KV, an answer without any for a minute', async () => {
        await retrievePolls(2025);
        const ttl = reads.mock.calls[0][3] as (v: unknown) => number;
        expect([ttl({ data: [] }), ttl({ data: [{}] })]).toEqual([60, 3 * 60 * 60]);
    });
    test('a read at the limit is a cut one, and an NFL team nobody knows is an error, not a blank row', async () => {
        reads.mockResolvedValue(Array.from({ length: RANKINGS_LIMIT }, () => FX.cfb.poll_analytics[2025][0]));
        await expect(retrievePolls(2025)).rejects.toThrow('truncated');
        reads.mockResolvedValue([{ ...FX.nfl.ratings_weekly[2025][0], team_id: 'XYZ' }]);
        await expect(retrieveNflRatingsByWeek(2025)).rejects.toThrow('XYZ');
    });
});

describe('the loaders', () => {
    test("flag off, or today's poll table: nothing is read and no policy is set", async () => {
        for (const [path, locals] of [['/rankings?view=movement', {}], ['/rankings?poll=ap&season=2025&week=9', {}], ['/rankings?view=gop', { preview: true, flagOverrides: { 'rankings-analytics': false } }], ['/rankings', ON], ['/rankings?view=poll', ON], ['/rankings?view=toString', ON]] as const) {
            const { astro, cache } = fakeAstro(path, locals);
            expect(await prepareRankings(astro), path).toBeNull();
            expect(cache, path).toEqual([]);
        }
        expect(await pollPicker(fakeAstro('/rankings', {}).astro)).toBeNull();
        expect(reads).not.toHaveBeenCalled();
    });
    test('the free table of a week: one read, kept as the views are; a season alone is its latest week', async () => {
        for (const [path, poll, week, first] of [
            ['poll=ap&season=2025&week=final', 'ap', { season_type: 3, week: 1 }, INDIANA], ['poll=ap&season=2025', 'ap', { season_type: 3, week: 1 }, INDIANA],
            ['poll=cfp&season=2020&week=selection', 'cfp', { season_type: 3, week: 1 }, ALABAMA], ['view=poll&season=2004&week=1', 'ap', { season_type: 2, week: 1 }, '30'],
        ] as const) {
            reads.mockClear();
            const { astro, cache } = fakeAstro(`/rankings?${path}`);
            const r: any = await prepareRankings(astro);
            expect(r, path).toMatchObject({ view: 'poll', poll, week });
            expect([r.rows.length, r.rows[0].team_id], path).toEqual([25, first]);
            expect([cache, reads.mock.calls.map((c) => c[1])], path).toEqual([[RANKINGS_CACHE], ['poll_analytics']]);
        }
        // a week alone is the current season's
        reads.mockClear();
        await prepareRankings(fakeAstro('/rankings?week=9').astro);
        expect(reads.mock.calls[0][2].season).toBe(String(METRIC_YEAR));
    });
    test("each view reads only its own tables", async () => {
        for (const [view, tables] of [['movement', ['poll_analytics']], ['volatility', ['poll_week_summary']], ['gop', ['poll_analytics', 'ratings_weekly']]] as const) {
            reads.mockClear();
            const { astro, cache } = fakeAstro(`/rankings?view=${view}&season=2025`);
            expect(await prepareRankings(astro), view).toMatchObject({ view, season: 2025, poll: 'ap', polls: ['ap', 'coaches', 'cfp'], data: { view } });
            expect(reads.mock.calls.map((c) => c[1]), view).toEqual(tables);
            expect(cache, view).toEqual([RANKINGS_CACHE]);
        }
    });
    test('a season the site does not serve is a 404; one whose metrics are not out goes to the current one, /preview and overrides kept', async () => {
        for (const s of ['2003', '1999', '20x5', '2099']) for (const v of ['view=movement&', '']) expect(await prepareRankings(fakeAstro(`/rankings?${v}season=${s}`).astro), s).toEqual({ notFound: true });
        for (const s of ['2001', '2099', 'x']) expect(await preparePowerRankings(fakeAstro(`/nfl/rankings?season=${s}`).astro), s).toEqual({ notFound: true });
        released.year = METRIC_YEAR - 1;
        const { astro } = fakeAstro(`/rankings?view=gop&poll=cfp&season=${METRIC_YEAR}&flags=rankings-analytics:on`);
        astro.originPathname = '/preview/rankings';
        expect(await prepareRankings(astro)).toEqual({ redirect: `/preview/rankings?view=gop&poll=cfp&season=${METRIC_YEAR - 1}&flags=rankings-analytics%3Aon` });
        expect(await preparePowerRankings(fakeAstro(`/nfl/rankings?season=${METRIC_YEAR}`).astro)).toEqual({ redirect: '/nfl/rankings' });
        expect(await prepareRankings(fakeAstro(`/rankings?poll=cfp&season=${METRIC_YEAR}&week=3`).astro)).toEqual({ redirect: '/rankings?poll=cfp' });
        expect(reads).not.toHaveBeenCalled();
    });
    test('the stand-in for a poll, week or team the season lacks, and an empty season, are never kept', async () => {
        for (const path of ['view=movement&season=2004&poll=cfp', 'view=movement&season=2025&show=9999999', 'view=gop&season=2025&week=99', 'view=gop&season=2025&poll=cfp&week=5', 'view=movement&season=2010', 'view=volatility&season=2010', 'poll=ap&season=2025&week=99', 'poll=ap&season=2004&week=2', 'poll=cfp&season=2014&week=selection', 'poll=cfp&season=2004', 'poll=nope&season=2025', 'season=2010']) {
            const { astro, cache, headers } = fakeAstro(`/rankings?${path}`);
            expect(await prepareRankings(astro), path).toHaveProperty('view');
            expect([cache, astro.response.status, headers.get('Cache-Control')], path).toEqual([[false], 200, 'no-store']);
        }
        expect(await prepareRankings(fakeAstro('/rankings?view=movement&season=2010').astro)).toMatchObject({ data: { view: 'empty' }, polls: R.POLL_KEYS });
        expect(await prepareRankings(fakeAstro('/rankings?view=movement&season=2004&poll=cfp').astro)).toMatchObject({ poll: 'ap', polls: ['ap', 'coaches'] });
        for (const path of ['?season=2010', '?season=2025&week=99']) {
            const { astro, cache } = fakeAstro(`/nfl/rankings${path}`);
            await preparePowerRankings(astro);
            expect(cache, path).toEqual([false]);
        }
        const { astro, cache } = fakeAstro('/nfl/rankings?season=2025&week=10');
        expect(await preparePowerRankings(astro)).toMatchObject({ week: 10 });
        expect(cache).toEqual([RANKINGS_CACHE]);
    });
    test("today's table waits three seconds for its weeks, and a slower read still ends in KV", async () => {
        vi.useFakeTimers();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const end of ['answers', 'fails'] as const) {
            let settle = () => {};
            reads.mockImplementation(() => new Promise((ok, no) => { settle = () => (end === 'answers' ? ok(FX.cfb.poll_analytics[2025]) : no(new Error('503'))); }));
            const background: Promise<unknown>[] = [];
            const { astro } = fakeAstro('/rankings', { ...ON, cfContext: { waitUntil: (p: Promise<unknown>) => background.push(p) } });
            let picked: unknown, done = false;
            void pollPicker(astro).then((p) => { picked = p; });
            await vi.advanceTimersByTimeAsync(2999);
            expect(picked, end).toBeUndefined();
            await vi.advanceTimersByTimeAsync(1);
            expect(picked, end).toMatchObject({ weeks: {} });
            expect(background, end).toHaveLength(1);
            void background[0].then(() => { done = true; });
            await vi.advanceTimersByTimeAsync(0);
            expect(done, end).toBe(false); // the Worker is held until the read itself is done
            settle();
            await vi.advanceTimersByTimeAsync(0);
            expect(done, end).toBe(true); // a failure too: nothing is left to reject unheard
        }
    });
    test('every parameter a link writes reaches the cache key', () => {
        for (const s of [{ view: 'movement', poll: 'cfp', season: 2025, show: '6-10' }, { view: 'gop', poll: 'ap', season: 2025, week: '9' }, { view: 'poll', poll: 'ap', season: 2025, week: 'final' }] as const) {
            for (const k of new URL(R.rankingsHref(s), 'https://x').searchParams.keys()) expect(CACHE_KEY_PARAMS.has(k), k).toBe(true);
        }
        expect(R.rankingsHref({ view: 'poll', poll: 'cfp' })).toBe('/rankings?poll=cfp');
        expect(R.rankingsHref({ view: 'poll', poll: 'cfp', season: 2025, show: '6-10', week: '12' })).toBe('/rankings?poll=cfp&season=2025&week=12');
        expect(R.rankingsHref({ view: 'movement', poll: 'ap', season: 2025, show: '6-10', week: '3' })).toBe('/rankings?view=movement&poll=ap&season=2025&show=6-10');
    });
});

const text = (cell: string) => cell.replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const table = (html: string, id: string) => html.split(`id="${id}"`)[1].split('</table>')[0];
const bodyRows = (html: string, id: string) => table(html, id).split('<tbody>')[1].split('<tr').slice(1);
const cells = (row: string) => row.split('<td').slice(1).map((c) => text(`<td${c}`));
const options = (html: string, id: string) => [...html.split(`id="${id}"`)[1].split('</select>')[0].matchAll(/<option value="([^"]*)"([^>]*)>([^<]*)/g)].map((m) => ({ href: m[1].replace(/&(amp|#38);/g, '&'), selected: m[2].includes('selected'), text: m[3] }));
const jsonLd = (html: string) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flat();

describe('the pages', { timeout: 60_000 }, () => {
    const respond = async (path: string, locals: object = ON) => {
        const { default: Page } = path.startsWith('/nfl') ? await import('../src/pages/nfl/rankings.astro') : await import('../src/pages/rankings.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}`), locals: { ...locals } as any });
    };
    const render = async (path: string, locals?: object) => withoutRoot(await (await respond(path, locals)).text());

    test("flag off: main's page, whatever ?view= says; flag on: the same page plus the selects", async () => {
        const off = await render('/rankings?poll=ap', {});
        expect(await render('/rankings?poll=ap&view=movement&season=1999&show=6-10', {})).toBe(off);
        expect(off).not.toContain('rankings-view');
        expect(off).not.toContain('data-flag="rankings-analytics"');
        expect(await render('/rankings?poll=ap&season=2025&week=9', {})).toBe(off);
        expect(reads).not.toHaveBeenCalled();
        // a preview viewer with the flag overridden off against one with it on: only the selects are new
        reads.mockImplementation(async (_src: unknown, _table: string, query: Record<string, string>) => (query.season === String(METRIC_YEAR) ? FX.cfb.poll_analytics[2025] : []));
        const locals = (on: boolean) => ({ preview: true, flagOverrides: { 'gop-plus': false, 'rankings-analytics': on } });
        const on = await render('/rankings?poll=ap', locals(true));
        expect(on.replace(/<select id="rankings-(view|season|week)"[\s\S]*?<\/select>/g, '').replace(/\s+/g, '')).toBe((await render('/rankings?poll=ap', locals(false))).replace(/\s+/g, ''));
        expect(options(on, 'rankings-view')).toEqual([
            { href: '/rankings?poll=ap', selected: true, text: 'Poll' },
            ...(['movement', 'volatility', 'gop'] as const).map((v) => ({ href: `/rankings?view=${v}&poll=ap&season=${METRIC_YEAR}`, selected: false, text: R.RANKINGS_VIEWS[v] })),
        ]);
        expect(options(on, 'rankings-season').map((o) => o.href)).toEqual(Array.from({ length: METRIC_YEAR - 2003 }, (_, i) => `/rankings?poll=ap&season=${METRIC_YEAR - i}`));
        const weeks = options(on, 'rankings-week');
        expect(weeks.slice(0, 3)).toEqual([
            { href: '/rankings?poll=ap', selected: true, text: 'Current' },
            { href: `/rankings?poll=ap&season=${METRIC_YEAR}&week=final`, selected: false, text: 'Final' },
            { href: `/rankings?poll=ap&season=${METRIC_YEAR}&week=16`, selected: false, text: 'Week 16' },
        ]);
        expect(weeks).toHaveLength(17);
    });
    test("today's table is kept an hour with its week list, a minute without it and never without ESPN's table", async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const hour = { maxAge: 3600, swr: 7200, tags: ['rankings'] };
        await render('/rankings?poll=ap', {});
        expect(kept.splice(0)).toEqual([hour]);
        reads.mockImplementation(async () => FX.cfb.poll_analytics[2025]);
        await render('/rankings?poll=ap');
        expect(kept.splice(0)).toEqual([hour]);
        espn.mockResolvedValue(null);
        for (const rows of [FX.cfb.poll_analytics[2025], []]) { // with the week list and without
            reads.mockImplementation(async () => rows);
            expect((await respond('/rankings?poll=ap')).headers.get('Cache-Control')).toBe('no-store');
            expect(kept.splice(0)).toEqual([false]);
        }
        espn.mockResolvedValue(FX.espn);
        for (const answer of [() => Promise.reject(new Error('503')), async () => []]) {
            reads.mockImplementation(answer);
            const res = await respond('/rankings?poll=ap');
            expect([res.status, res.headers.get('Cache-Control')]).toEqual([200, null]);
            expect(kept.splice(0)).toEqual([{ maxAge: 60, swr: 60, tags: ['rankings'] }]);
            const html = await res.text();
            expect(html).toContain('Others receiving votes');
            expect(html).toContain('id="rankings-season"');
            expect(html).not.toContain('id="rankings-week"');
        }
        // the weeks of the poll on show count, not another's: a first committee ranking ESPN has and the Data API does not yet
        const early = FX.cfb.poll_analytics[2025].filter((r) => r.poll !== 'cfp');
        reads.mockImplementation(async () => early);
        const minute = { maxAge: 60, swr: 60, tags: ['rankings'] };
        for (const [poll, weeks, policy] of [['cfp', false, minute], ['ap', true, hour], ['coaches', true, hour]] as const) {
            const html = await render(`/rankings?poll=${poll}`);
            expect([html.includes('id="rankings-week"'), kept.splice(0)], poll).toEqual([weeks, [policy]]);
        }
        // before the committee's first ranking ESPN has no CFP table either: the page is the AP's, whatever was asked for
        espn.mockResolvedValue({ ...FX.espn, rankings: FX.espn.rankings.filter((p: any) => String(p.id) !== '21') });
        for (const path of ['/rankings', '/rankings?poll=cfp', '/rankings?poll=ap', '/rankings?poll=coaches']) {
            expect(await render(path), path).toContain('id="rankings-week"');
            expect(kept.splice(0), path).toEqual([hour]);
        }
        espn.mockResolvedValue(FX.espn);
        // ESPN's season ahead of the Data API's current one: last season's weeks are not this table's
        reads.mockImplementation(async () => FX.cfb.poll_analytics[2025]);
        released.year = METRIC_YEAR - 1;
        const html = await render('/rankings?poll=ap');
        expect(options(html, 'rankings-season').slice(0, 2).map((o) => [o.text, o.selected])).toEqual([[String(METRIC_YEAR), true], [String(METRIC_YEAR - 1), false]]);
        expect(html).not.toContain('id="rankings-week"');
    });

    test("a week's poll table, free: the raw rows in order, points and first-place votes where the poll has them, no move", async () => {
        const plus = { preview: true, flagOverrides: { 'gop-plus': true, 'plus-teasers': true } };
        const html = await render('/rankings?poll=ap&season=2025&week=final', plus);
        expect(html.match(/<h1/g)).toHaveLength(1);
        expect(html).toContain('2025 AP Poll: Final</h1>');
        expect(html.match(/<link[^>]*rel="canonical"[^>]*>/)![0].replace(/&(amp|#38);/g, '&')).toContain('https://gameonpaper.com/rankings?poll=ap&season=2025&week=final"');
        expect(html).not.toContain('id="plus-teaser"');
        const rows = bodyRows(html, 'rankings-poll-table').map(cells);
        expect(rows).toHaveLength(25);
        const logos = table(html, 'rankings-poll-table').match(/<img [^>]*>/g) ?? [];
        expect(logos).toHaveLength(25);
        for (const img of logos) expect(img.replaceAll('&amp;', '&')).toContain('&w=100&h=100');
        const raw = ap.filter((r) => r.season_type === 3 && r.rank !== null).sort((a, b) => a.rank! - b.rank!);
        expect(rows[0]).toEqual(['1', `Indiana (${raw[0].first_place_votes})`, String(raw[0].points)]);
        expect(rows.map(([rank, , points]) => [rank, points])).toEqual(raw.map((r) => [String(r.rank), String(r.points)]));
        expect(text(table(html, 'rankings-poll-table').split('</thead>')[0].split('<thead>')[1].replaceAll('</th>', ' </th>'))).toBe('# Team Pts');
        expect(jsonLd(html).find((x) => x['@type'] === 'ItemList')).toMatchObject({ numberOfItems: 25, itemListElement: { 0: { position: 1, name: 'Indiana' } } });
        expect(options(html, 'rankings-view').map((o) => o.href)).toEqual(['/rankings?poll=ap&season=2025&week=final', '/rankings?view=movement&poll=ap&season=2025', '/rankings?view=volatility&poll=ap&season=2025', '/rankings?view=gop&poll=ap&season=2025']);
        // the other polls keep the week where they have it
        expect(options(html, 'rankings-poll').map((o) => o.href)).toEqual(['/rankings?poll=ap&season=2025&week=final', '/rankings?poll=coaches&season=2025&week=final', '/rankings?poll=cfp&season=2025']);
        expect(options(html, 'rankings-week').filter((o) => o.selected)).toEqual([{ href: '/rankings?poll=ap&season=2025&week=final', selected: true, text: 'Final' }]);
        // the way back to ESPN's table claims no season and no week
        expect(options(html, 'rankings-season').slice(0, 2)).toEqual([{ href: '/rankings?poll=ap', selected: false, text: 'Current' }, { href: `/rankings?poll=ap&season=${METRIC_YEAR}`, selected: false, text: String(METRIC_YEAR) }]);
        expect(options(html, 'rankings-week').map((o) => o.text)).not.toContain('Current');
        const before = "A week's poll comes out before its games.", bowls = "The committee's last ranking, before the bowls.";
        const says = (h: string) => [before, bowls].map((s) => text(h).includes(s));
        expect(says(html)).toEqual([false, false]);
        const nine = await render('/rankings?poll=ap&season=2025&week=9');
        expect(says(nine)).toEqual([true, false]);
        expect(options(nine, 'rankings-view')[3].href).toBe('/rankings?view=gop&poll=ap&season=2025&week=9');
        const cfp = await render('/rankings?poll=cfp&season=2020&week=selection');
        expect(cfp).toContain('2020 CFP Rankings: Selection</h1>');
        expect(text(table(cfp, 'rankings-poll-table').split('</thead>')[0].split('<thead>')[1].replaceAll('</th>', ' </th>'))).toBe('# Team');
        expect(cfp).not.toContain('First-place votes');
        expect(says(cfp)).toEqual([false, true]);
        expect(options(cfp, 'rankings-view')[3].href).toBe('/rankings?view=gop&poll=cfp&season=2020&week=selection');
        // the 2004 AP poll has its first-place votes on record and no points
        const old = await render('/rankings?poll=ap&season=2004&week=1');
        expect(cells(bodyRows(old, 'rankings-poll-table')[0])).toEqual(['1', 'USC (48)']);
        expect(old).toContain('First-place votes in parentheses.');
        expect(says(old)).toEqual([false, false]);
        // the preseason poll is never compared
        expect(options(old, 'rankings-view')[3].href).toBe('/rankings?view=gop&poll=ap&season=2004');
    });

    test("the Poll option and the full poll's link keep the season, the current one too, and /preview keeps its links", async () => {
        reads.mockImplementation(async (src: { schema: 'cfb' | 'nfl' }, name: string) => (FX[src.schema] as any)[name][2025]);
        const full = (html: string) => html.split('id="rankings-full-poll"')[1].split('</p>')[0].match(/<a href="([^"]*)">([^<]*)</)!.slice(1).map((s) => s.replace(/&(amp|#38);/g, '&'));
        for (const [view, week, name] of [['movement', 'final', 'Final'], ['volatility'], ['gop', '16', 'Week 16']] as const) {
            const html = await render(`/rankings?view=${view}&poll=ap&season=${METRIC_YEAR}`);
            expect(options(html, 'rankings-view')[0], view).toEqual({ href: `/rankings?poll=ap&season=${METRIC_YEAR}${view === 'gop' ? '&week=16' : ''}`, selected: false, text: 'Poll' });
            if (week) expect(full(html), view).toEqual([`/rankings?poll=ap&season=${METRIC_YEAR}&week=${week}`, `Full AP Poll, ${name}`]);
            const links = [...(await render(`/preview/rankings?view=${view}&poll=ap&season=2025&flags=rankings-analytics:on`)).matchAll(/<a href="([^"]*\/rankings\?[^"]*week=[^"]*)"/g)].map((m) => m[1]);
            expect(links.length, view).toBeGreaterThan(3);
            for (const l of links) expect(l, view).toMatch(/^\/preview\/rankings\?.*flags=rankings-analytics/);
        }
    });

    test('Movement: the top five, their numbers as a table, who came in and out, and the flipped-axis note', async () => {
        const html = await render('/rankings?view=movement&season=2025');
        expect(espn).not.toHaveBeenCalled();
        expect(html.match(/<h1/g)).toHaveLength(1);
        expect(html).toContain('2025 AP Poll Movement</h1>');
        expect(text(html)).toContain("NOTE: y-axis is flipped to ensure 'good' performances are towards the top and 'bad' performances are towards the bottom.");
        const rows = bodyRows(html, 'movement-table');
        expect(rows).toHaveLength(5);
        expect(rows[0]).toContain(`data-team="${INDIANA}"`);
        expect(cells(rows[0])).toEqual(['23', '22', '19', '11', '8', '7', '3', '2', '2', '2', '2', '2', '2', '2', '1', '1']);
        const changes = bodyRows(html, 'rankings-changes');
        expect(changes).toHaveLength(15);
        expect(cells(changes[0])[0]).toBe('Final');
        const groups = options(html, 'rankings-show');
        expect(groups.slice(0, 5).map((o) => o.text)).toEqual(['Nos. 1 to 5', 'Nos. 6 to 10', 'Nos. 11 to 15', 'Nos. 16 to 20', 'Nos. 21 to 25']);
        expect(groups).toHaveLength(5 + 47);
        expect(html).not.toContain('poll on record');
        expect(await render('/rankings?view=movement&season=2004')).toContain('There is no Week 2 poll on record.');
    });
    test('Movement for one team keeps it across views, not across polls', async () => {
        const html = await render(`/rankings?view=movement&season=2025&show=${ALABAMA}`);
        expect(bodyRows(html, 'movement-table')).toHaveLength(1);
        expect(options(html, 'rankings-show').find((o) => o.selected)).toMatchObject({ text: 'Alabama' });
        expect(options(html, 'rankings-poll')[1].href).toBe('/rankings?view=movement&poll=coaches&season=2025');
        expect(options(await render('/rankings?view=movement&season=2025&show=6-10'), 'rankings-poll')[2].href).toBe('/rankings?view=movement&poll=cfp&season=2025&show=6-10');
    });

    test('Volatility: a row a week, newest first, the first one blank', async () => {
        const rows = bodyRows(await render('/rankings?view=volatility&season=2025'), 'rankings-volatility').map(cells);
        expect(rows).toHaveLength(16);
        expect(rows[0]).toEqual(['Final', '3.4', '72', '3', '3']);
        expect(rows.at(-2)).toEqual(['Week 3', '5.2', '102', '3', '3']);
        expect(rows.at(-1)).toEqual(['Week 2', '—', '—', '—', '—']);
    });

    test('GoP vs Polls: the row, the alignment it states, the committee beside AP and Coaches', async () => {
        const html = await render('/rankings?view=gop&season=2025');
        const rows = bodyRows(html, 'rankings-gop');
        // the team cell holds the short name phones show and the full one
        const row = (id: string) => cells(rows.find((r) => r.includes(`data-team="${id}"`))!);
        expect(row(INDIANA)).toEqual(['1', 'IUIndiana', '4', '▼ 3', '1', '1']);
        expect(row(NOTRE_DAME)).toEqual(['9', 'NDNotre Dame', '1', '▲ 8', '9', '11']);
        expect(row(ALABAMA)).toEqual(['11', 'ALAAlabama', '11', '—', '11', '9']);
        expect(text(table(html, 'rankings-gop').split('<thead>')[1].split('</thead>')[0].replaceAll('</th>', ' </th>'))).toBe('AP Team GoP Diff Coaches CFP');
        const note = text(html.split('id="rankings-alignment"')[1].split('>').slice(1).join('>').split('</p>')[0]);
        expect(note).toContain("The Week 16 polls came out before that week's games, so they are set against GoP ratings through Week 15: opponent-adjusted net EPA/play, from FBS vs FBS games only, 10 to 13 a team here.");
        expect(note).toContain('The CFP committee usually ranks later in the week than the AP and Coaches polls.');
        expect(note).toContain('The final poll counts the postseason');
        expect(table(html, 'rankings-gop')).toContain('rank among 136 FBS teams through Week 15');
        // the committee has no final poll that season, so nothing is said of one
        expect(await render('/rankings?view=gop&poll=cfp&season=2025')).not.toContain('The final poll counts');
        const divider = rows.findIndex((r) => r.includes('table-secondary'));
        expect(divider).toBe(25);
        expect(cells(rows[divider])).toEqual(['GoP Top 25, Unranked in the AP Poll']);
        expect(cells(rows[26])[0]).toBe('NR');
        expect(options(html, 'rankings-week').map((o) => o.text)).toEqual(Array.from({ length: 15 }, (_, i) => `Week ${16 - i}`));
        expect(html).not.toContain('has a dash');
        expect(await render('/rankings?view=gop&season=2025&week=2')).toContain('A team with no such game yet has a dash.');
        // before the committee starts there is no CFP column and no word of it
        const ten = await render('/rankings?view=gop&season=2025&week=10');
        expect(table(ten, 'rankings-gop')).not.toContain('CFP');
        expect(ten.split('id="rankings-alignment"')[1].split('</p>')[0]).not.toContain('CFP');
    });

    test('the committee in 2014 and 2020: no Final, no word of the postseason, and 2020 opens on Selection', async () => {
        for (const y of [2014, 2020]) for (const v of ['movement', 'volatility', 'gop']) {
            const html = await render(`/rankings?view=${v}&poll=cfp&season=${y}`);
            const body = html.split('data-flag="rankings-analytics"')[1].split('<footer')[0];
            expect(body, `${y} ${v}`).not.toContain('Final');
            expect(body, `${y} ${v}`).not.toContain('final poll');
            expect(body.includes('Selection'), `${y} ${v}`).toBe(y === 2020);
        }
        const html = await render('/rankings?view=gop&poll=cfp&season=2020');
        expect(options(html, 'rankings-week')[0]).toEqual({ href: '/rankings?view=gop&poll=cfp&season=2020&week=selection', selected: true, text: 'Selection' });
        expect(text(html.split('id="rankings-alignment"')[1].split('</p>')[0])).toContain("The committee's Selection ranking came out after the Week 16 games and before the bowls, so it is set against GoP ratings through Week 16:");
        expect(text(table(html, 'rankings-gop').split('<thead>')[1].split('</thead>')[0].replaceAll('</th>', ' </th>'))).toBe('CFP Team GoP Diff');
        expect(options(await render('/rankings?view=gop&poll=cfp&season=2014'), 'rankings-week')[0]).toMatchObject({ text: 'Week 16', selected: true });
        // the AP's own final poll is still one, and still left out
        expect(await render('/rankings?view=gop&poll=ap&season=2020')).toContain('The final poll counts the postseason');
        const { astro, cache } = fakeAstro('/rankings?view=gop&poll=cfp&season=2020&week=selection');
        expect(await prepareRankings(astro)).toMatchObject({ data: { week: { season_type: 3, through: 16 } } });
        expect(cache).toEqual([RANKINGS_CACHE]);
    });

    test.each([
        ['/rankings', { names: ['Record', 'Pts', 'Move'] }],
        ['/rankings?view=volatility&season=2025', { names: ['Volatility', 'Chaos', 'In', 'Out'] }],
        ['/rankings?view=gop&season=2025', { names: ['GoP', 'Diff', 'Coaches', 'CFP'] }],
        ['/nfl/rankings?season=2025', { names: ['Move', 'Adj EPA/Play', 'Off Rk', 'Def Rk'], locked: ['Adj EPA/Play'] }],
    ])("'hide-columns-more' (ACC-2026-0454): %s hides every column but the rank and the team", async (path, want) => {
        await checkMoreBoard((flags) => render(path, { preview: true, flagOverrides: { ...ON.flagOverrides, ...flags } }), `https://gameonpaper.com${path}`, want);
    });

    test('GoP Power Rankings: 32 teams, the move, the week named, no college logo', async () => {
        const html = await render('/nfl/rankings?season=2025');
        const rows = bodyRows(html, 'power-rankings').map((r) => ({ id: r.match(/data-team="(\d+)"/)![1], cells: cells(r) }));
        expect(rows).toHaveLength(32);
        const of = (id: string) => rows.find((r) => r.id === id)!.cells;
        expect([of('14')[0], ...of('14').slice(2)]).toEqual(['2', '—', '+0.19', '1', '8']);
        expect([of('12')[0], ...of('12').slice(2)]).toEqual(['19', '▼ 1', '+0.01', '14', '18']);
        expect(html).toContain('2025 GoP Power Rankings</h1>');
        expect(html).toContain('over every game before the Super Bowl. Move is the change since the ranking before the Conference Championship round.');
        expect(html).toContain('teamlogos/nfl/500/lar.png');
        expect(html).not.toContain('teamlogos/ncaa/');
        expect(await render('/nfl/rankings?season=2025&week=2')).toContain('so no team has moved yet.');
        for (const bad of ['NaN', 'undefined']) expect(text(html.split('data-flag="rankings-analytics"')[1].split('</table>')[0]), bad).not.toContain(bad);
    });

    test('a failed read is a 503 page with its controls; an empty season says so', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        for (const [path, id, selects] of [['/rankings?view=movement', 'rankings-unavailable', 3], ['/rankings?view=volatility', 'rankings-unavailable', 3], ['/rankings?view=gop', 'rankings-unavailable', 3], ['/rankings?poll=ap&season=2025&week=9', 'rankings-unavailable', 3], ['/nfl/rankings', 'power-unavailable', 1]] as const) {
            const res = await respond(path);
            expect([res.status, res.headers.get('Cache-Control'), res.headers.get('Retry-After')], path).toEqual([503, 'no-store', '60']);
            const html = await res.text();
            expect(html, path).toContain(`id="${id}"`);
            expect(html.match(/<select/g), path).toHaveLength(selects);
        }
        reads.mockResolvedValue([]);
        for (const p of ['view=gop&', '']) expect(await render(`/rankings?${p}season=2012`)).toContain('id="rankings-empty"');
        expect(await render('/nfl/rankings?season=2012')).toContain('id="power-empty"');
    });

    test('a reader without Plus gets the first five of each view, nobody past them, and the Plus card', async () => {
        const teaser = { preview: true, plusTeaser: true, flagOverrides: { 'gop-plus': true, 'plus-teasers': true, 'cfb-poll-ratings': false } };
        const dataset = (html: string) => jsonLd(html).find((x) => [x['@type']].flat().includes('Dataset'));
        for (const [path, id] of [['/rankings?view=movement&season=2025&show=21-25', 'movement-table'], ['/rankings?view=volatility&season=2025', 'rankings-volatility'], ['/rankings?view=gop&season=2025', 'rankings-gop'], ['/nfl/rankings?season=2025', 'power-rankings']] as const) {
            const html = await render(path, teaser);
            const full = await render(path.replace('&show=21-25', ''), { ...teaser, plusTeaser: undefined });
            expect(bodyRows(html, id).map(cells), path).toEqual(bodyRows(full, id).slice(0, id === 'rankings-volatility' ? 3 : PLUS_TEASER_ROWS).map(cells));
            expect(html, path).toContain('id="plus-teaser"');
            expect([dataset(html).isAccessibleForFree, dataset(full).isAccessibleForFree], path).toEqual([false, true]);
            expect(full, path).not.toContain('id="plus-teaser"');
        }
        // whatever the shared link asked for, the select names what is drawn and lists no other team
        for (const show of ['', '&show=21-25', `&show=${ALABAMA}`]) {
            const html = await render(`/rankings?view=movement&season=2025${show}`, teaser);
            expect(options(html, 'rankings-show'), show).toEqual([{ href: '/rankings?view=movement&poll=ap&season=2025&show=1-5', selected: true, text: 'Nos. 1 to 5' }]);
            expect(html, show).not.toContain('Alabama');
            expect(cells(bodyRows(html, 'movement-table')[0]).at(-1), show).toBe('1');
        }
        // the range of games is counted on the rows past the cut
        expect(await render('/rankings?view=gop&season=2025')).toContain('10 to 13 a team here');
        expect(await render('/rankings?view=gop&season=2025', teaser)).not.toContain('a team here');
        const movement = await render('/rankings?view=movement&season=2025', teaser);
        expect(movement).not.toContain('rankings-changes');
        // the island's props too: its five teams and no other
        const props = movement.match(/props="([^"]*)"[^>]*>/g)!.find((p) => p.includes('ranks'))!;
        expect(props.match(/ranks/g)).toHaveLength(5);
        const shown = new Set(R.bumpSeries(ap).slice(0, 5).map((s) => s.team_id));
        const gop = await render('/rankings?view=gop&season=2025', teaser);
        const top = new Set(compare('ap', 16).ranked.slice(0, 5).map((r) => r.team_id));
        for (const s of R.bumpSeries(ap).slice(25)) {
            if (!shown.has(s.team_id) && !['59', '61'].includes(s.team_id)) expect(movement, s.team_id).not.toContain(`team-logo-${s.team_id}"`);
            if (!top.has(s.team_id)) expect(gop, s.team_id).not.toContain(`/team/${s.team_id}"`);
        }
    });

    test('a view with few rows is never shown whole: at most half of them, three weeks of Volatility, and always the card', async () => {
        expect([[16, 3], [5, 3], [2, 3], [1, 3], [25, 5], [6, 5]].map(([rows, most]) => R.teaserRows(rows, most))).toEqual([3, 2, 1, 0, 5, 3]);
        const teaser = { preview: true, plusTeaser: true, flagOverrides: { 'gop-plus': true, 'plus-teasers': true, 'cfb-poll-ratings': false } };
        const card = (html: string) => html.includes('id="plus-teaser"');
        const cfp = '/rankings?view=volatility&poll=cfp&season=2020';
        expect(bodyRows(await render(cfp), 'rankings-volatility')).toHaveLength(5);
        const five = await render(cfp, teaser);
        expect(bodyRows(five, 'rankings-volatility').map((r) => cells(r)[0])).toEqual(['Selection', 'Week 16']);
        expect(card(five)).toBe(true);
        // a season's first poll weeks
        const through = (week: number) => reads.mockImplementation(async (src: { schema: 'cfb' | 'nfl' }, name: string) =>
            (FX[src.schema] as any)[name][2025].filter((r: any) => (r.season_type ?? 2) === 2 && (r.week ?? r.through_week ?? r.as_of_week) <= week));
        for (const [week, shown] of [[4, 1], [3, 1], [2, null]] as const) { // null: no table, the card alone
            through(week);
            const html = await render('/rankings?view=volatility&poll=ap&season=2025', teaser);
            expect([html.includes('id="rankings-volatility"') ? bodyRows(html, 'rankings-volatility').length : null, card(html)], `week ${week}`).toEqual([shown, true]);
        }
        for (const [path, id] of [['/rankings?view=movement&season=2025', 'movement-table'], ['/rankings?view=gop&season=2025', 'rankings-gop'], ['/nfl/rankings?season=2025', 'power-rankings']] as const) {
            const html = await render(path, teaser);
            expect([bodyRows(html, id).length, card(html)], path).toEqual([5, true]);
        }
        // four teams rated, not 32
        reads.mockImplementation(async () => FX.nfl.ratings_weekly[2025].filter((r) => r.as_of_week === 2 && r.net_rank <= 4));
        const four = await render('/nfl/rankings?season=2025', teaser);
        expect([bodyRows(four, 'power-rankings').length, card(four)]).toEqual([2, true]);
        // nothing to show is nothing to sell
        reads.mockResolvedValue([]);
        expect(card(await render('/rankings?view=volatility&season=2025', teaser))).toBe(false);
    });

    // the owner's rule (2026-12-16): the analysis is Plus, the poll ranks are free
    test('every poll rank a Plus view or its teaser prints is in the free table of the week it links to', async () => {
        const plain = (s: string) => s.replace(/&(amp|#38);/g, '&');
        const href = (html: string) => plain(html.match(/<a href="(\/rankings\?[^"]*)"/)![1]);
        const free = new Map<string, Map<string, string>>();
        const freeTable = async (url: string) => {
            if (!free.has(url)) {
                expect(url).toMatch(/^\/rankings\?poll=(ap|coaches|cfp)&season=\d{4}&week=(\d+|final|selection)$/);
                const { astro, cache } = fakeAstro(url, teaser);
                expect([isPlusGatedPage('/rankings', teaser, new URL(url, 'https://x').searchParams), await prepareRankings(astro) && cache], url).toEqual([false, [RANKINGS_CACHE]]);
                const html = await render(url, teaser);
                expect(html, url).not.toContain('id="plus-teaser"');
                free.set(url, new Map(bodyRows(html, 'rankings-poll-table').map((r) => [r.match(/data-team="(\d+)"/)![1], cells(r)[0]])));
            }
            return free.get(url)!;
        };
        const teaser = { preview: true, flagOverrides: { 'gop-plus': true, 'plus-teasers': true, 'cfb-poll-ratings': false } };
        let checked = 0;
        const same = async (url: string, team: string, rank: string) => { checked++; expect((await freeTable(url)).get(team) ?? 'NR', `${url} ${team}`).toBe(rank); };
        for (const season of [2004, 2014, 2020, 2025]) for (const poll of R.POLL_KEYS) {
            if (season === 2004 && poll === 'cfp') continue;
            const url = (view: string, more = '') => `/rankings?view=${view}&poll=${poll}&season=${season}${more}`;
            const weeks = new Set<string>();
            for (const [locals, shows] of [[ON, R.SHOW_GROUPS], [{ ...teaser, plusTeaser: true }, [R.SHOW_GROUPS[0]]]] as const) {
                for (const show of shows) {
                    const html = await render(url('movement', `&show=${show}`), locals);
                    const heads = table(html, 'movement-table').split('</thead>')[0].split('<th').filter((h) => h.includes('/rankings?')).map(href);
                    heads.forEach((h) => weeks.add(h));
                    for (const row of bodyRows(html, 'movement-table')) {
                        const ranks = cells(row);
                        expect(ranks).toHaveLength(heads.length);
                        for (const [i, rank] of ranks.entries()) await same(heads[i], row.match(/data-team="(\d+)"/)![1], rank === '—' ? 'NR' : rank);
                    }
                    if (show !== R.SHOW_GROUPS[0] || !html.includes('rankings-changes')) continue;
                    // newest week first: a team's place before it dropped out is the week before's, the next row down
                    const changes = bodyRows(html, 'rankings-changes');
                    for (const [i, row] of changes.entries()) {
                        const week = href(row), before = changes[i + 1] ? href(changes[i + 1]) : heads[0];
                        for (const [j, cell] of row.split('<td').slice(2).entries()) {
                            for (const [, id, place] of cell.matchAll(/\/team\/(\d+)"[\s\S]*?numeral text-muted">(\d+)</g)) {
                                await same(j === 0 ? week : before, id, place);
                                await same(j === 0 ? before : week, id, 'NR');
                            }
                        }
                    }
                }
                for (const row of bodyRows(await render(url('volatility'), locals), 'rankings-volatility')) weeks.add(href(row));
                const latest = await render(url('gop'), locals);
                for (const { href: at } of options(latest, 'rankings-week')) {
                    const html = await render(at, locals);
                    const heads = table(html, 'rankings-gop').split('</thead>')[0].split('<th').filter((h) => h.includes('/rankings?')).map(href);
                    heads.forEach((h) => weeks.add(h));
                    for (const row of bodyRows(html, 'rankings-gop').filter((r) => r.includes('data-team'))) {
                        const c = cells(row), id = row.match(/data-team="(\d+)"/)![1];
                        for (const [i, rank] of [c[0], ...c.slice(4)].entries()) await same(heads[i], id, rank);
                    }
                }
            }
            // the chart draws one team's line too: every series the team select offers
            const rows = (await retrievePolls(season)).filter((r) => r.poll === poll);
            for (const s of R.bumpSeries(rows)) for (const [i, rank] of s.points) await same(R.rankingsHref({ view: 'poll', poll, season, week: R.weekSlug(R.pollWeeks(rows)[i]) }), s.team_id, String(rank ?? 'NR'));
            // a teaser of three weeks names fewer of them, the whole views every one: the free table's week select offers exactly the weeks the Plus views name
            const picks = options(await render(`/rankings?poll=${poll}&season=${season}`), 'rankings-week').map((o) => o.href);
            expect(new Set(picks), `${season} ${poll}`).toEqual(new Set([...weeks].filter((w) => w.includes(`poll=${poll}&`))));
        }
        expect(free.size).toBe(38 + 33 + 41 + 37); // every poll week of the four seasons: the summaries' rows less 2014's repeat
        expect(checked).toBeGreaterThan(20_000);
    }, 240_000);
});

describe("behind 'rankings-analytics'", () => {
    async function run(path: string, cookie?: string) {
        let rewrittenTo: string | undefined = 'never-called';
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }),
            locals: {}, cache: { set: () => {} },
            redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
        };
        const res: Response = await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
        return { rewrittenTo, res, locals: ctx.locals };
    }
    test('ships as preview; /nfl/rankings is the 404 without it, and /rankings always answers', async () => {
        expect(FLAGS['rankings-analytics']).toBe('preview');
        const preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        for (const p of ['/nfl/rankings', '/nfl/rankings/', '/nfl/rankings?week=3']) {
            expect((await run(p)).rewrittenTo, p).toBe('/404');
            expect((await run(p, preview)).rewrittenTo, p).not.toBe('/404');
        }
        for (const p of ['/rankings', '/rankings?view=movement']) expect((await run(p)).rewrittenTo, p).not.toBe('/404');
        FLAGS['rankings-analytics'] = 'off';
        try { expect((await run('/nfl/rankings', preview)).rewrittenTo).toBe('/404'); } finally { FLAGS['rankings-analytics'] = 'preview'; }
    });
    test('Plus pages while gop-plus is on for the viewer: the new views and the NFL page, never the poll table', async () => {
        const on = { flagOverrides: { 'rankings-analytics': true, 'gop-plus': true, 'plus-teasers': true } };
        for (const [path, query, gated] of [['/rankings', '', false], ['/rankings', 'view=poll', false], ['/rankings', 'view=bogus', false], ['/rankings', 'poll=ap&season=2025&week=9', false], ['/rankings', 'view=poll&season=2004', false], ['/rankings', 'view=movement', true], ['/rankings/', 'view=volatility', true], ['/rankings', 'view=gop&week=3', true], ['/nfl/rankings', '', true], ['/rankingsx', 'view=gop', false]] as const) {
            expect(isPlusGatedPage(path, on, q(query)), `${path}?${query}`).toBe(gated);
            expect(plusTeaserPage(path, on, q(query)), `${path}?${query}`).toBe(gated);
            expect(isPlusGatedPage(path, {}, q(query)), 'flag off').toBe(false);
        }
        expect(isPlusGatedPage('/nfl/rankings', { flagOverrides: { ...on.flagOverrides, nfl: false } })).toBe(false);
        // a preview viewer without Plus: 'gop-plus' and 'plus-teasers' are in preview too
        const preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        for (const p of ['/rankings?view=movement', '/nfl/rankings']) {
            const { res, locals } = await run(p, preview);
            expect([res.status, locals.plusTeaser, res.headers.get('Cache-Control')], p).toEqual([200, true, 'no-store']);
        }
        for (const p of ['/rankings', '/rankings?poll=cfp&season=2020&week=selection']) expect((await run(p, preview)).locals.plusTeaser, p).toBeUndefined();
        // once both flags are public the gated views skip the shared cache and the free table does not
        const was = { p: FLAGS['gop-plus'] };
        FLAGS['gop-plus'] = 'on'; FLAGS['rankings-analytics'] = 'on';
        try {
            expect(plusGatedForEveryone(new URL('https://x/rankings?view=gop'))).toBe(true);
            for (const p of ['poll=ap', 'poll=ap&season=2025&week=9']) expect(plusGatedForEveryone(new URL(`https://x/rankings?${p}`)), p).toBe(false);
        } finally { FLAGS['gop-plus'] = was.p; FLAGS['rankings-analytics'] = 'preview'; }
    });
    test("the NFL menu and the sitemap list the page only once the flag is public", async () => {
        const header = (locals: object) => container.renderToString(Header, { locals: { league: 'nfl', ...locals } as any });
        expect(await header({ preview: true })).not.toContain('/nfl/rankings');
        expect(await header({ flagOverrides: { 'rankings-analytics': true } })).toContain('href="/nfl/rankings" id="nav-power-rankings"');
        const xml = async () => ((sitemap as any)({} as any) as Response).text();
        expect(await xml()).not.toContain('/nfl/rankings');
        const was = { p: FLAGS['gop-plus'] };
        FLAGS['rankings-analytics'] = 'on';
        try {
            expect((await xml()).match(/<loc>[^<]*\/nfl\/rankings<\/loc>/g)).toEqual(['<loc>https://gameonpaper.com/nfl/rankings</loc>']);
            FLAGS['gop-plus'] = 'on'; // a crawler would get the redirect to the Plus card
            expect(await xml()).not.toContain('/nfl/rankings');
        } finally { FLAGS['gop-plus'] = was.p; FLAGS['rankings-analytics'] = 'preview'; }
    }, 60_000);
});
