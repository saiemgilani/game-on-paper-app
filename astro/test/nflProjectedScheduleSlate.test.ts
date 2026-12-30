// ACC-2026-0361: the NFL team page's Schedule panel ('nfl-projected-schedule') and the NFL scoreboard's sort row
// ('nfl-slate-sorts'), both on the NFL pregame fit (resources/sdv.ts NFL_PREGAME_PREDICTION). Real rows: Kansas City's
// and Seattle's 2026 schedules and every team's 2026 team_summaries, read 2026-12-12 (fixtures/README.md), and the
// real 2026 week-13 NFL scoreboard. The golden numbers were computed by a separate Python script from the same files
// (slope by the fewer valid_games, 2.1231 off neutral sites, p = Phi(margin / 12.7683) via math.erf), not by this code.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import fixture from './fixtures/projected-schedule-nfl-2026.json';
import type { SDVGame } from '../src/resources/sdv';
import { projectedSchedule, ratingsByTeam, scheduleSummary } from '../src/utils/projectedSchedule';
import { slateMetrics, sortSlate } from '../src/utils/slateSort';
import { liveSlate } from './helpers/liveSlate';
import { prepareSlate } from '../src/routes/scoreboard';
import ProjectedSchedule from '../src/components/team/ProjectedSchedule.astro';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const { nflCalls, cfbCalls, nflEmpty } = vi.hoisted(() => ({ nflCalls: [] as unknown[][], cfbCalls: [] as unknown[][], nflEmpty: { on: false } }));
// METRIC_YEAR a season behind CURRENT_YEAR (as in a new season's first weeks): college's slate reads summaryYearFor's
// year, the NFL's must still read the games' own season
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2025 }));
const SUMMARIES = (fixture as any).summaries as { team_id: number; net_adj_epa: number; net_adj_epa_rank: number; valid_games: number }[];
vi.mock('../src/resources/predictions', async () => {
    const fx = (await import('./fixtures/projected-schedule-nfl-2026.json')).default as any;
    return {
        nflRatingsBySeason: async (...a: unknown[]) => { nflCalls.push(a); if (nflEmpty.on) return new Map(); return new Map(fx.summaries.map((r: any) => [String(r.team_id), { net: r.net_adj_epa, games: r.valid_games }])); },
        netAdjEpaBySeason: async (...a: unknown[]) => { cfbCalls.push(a); return new Map(); },
    };
});
beforeEach(() => { nflCalls.length = 0; cfbCalls.length = 0; nflEmpty.on = false; });

const events = (id: '12' | '26') => (fixture as any).events[id] as SDVGame[];
const NOW = Date.parse('2026-12-12T12:00:00Z');
const ratings = () => ratingsByTeam(SUMMARIES);

describe('Schedule panel: the NFL projection', () => {
    test.each([
        ['12', 'Kansas City', 9, 3, 3.50898],
        ['26', 'Seattle', 7, 5, 2.848724],
    ])('%s (%s) on 2026-12-12: record, five projected games, expected wins', (id, _name, w, l, sumP) => {
        const s = projectedSchedule(events(id as '12' | '26'), id, ratings(), null, NOW, 'nfl')!;
        expect([s.wins, s.losses, s.remaining.length, s.projected, s.unprojected]).toEqual([w, l, 5, 5, 0]);
        expect(s.expectedWins).toBeCloseTo(sumP, 5);
        // no projected score for the NFL: the scoring-average total was measured on college games only
        expect(s.remaining.every((r) => r.score === null)).toBe(true);
    });

    test("Kansas City's week 16 game: margin and win % as the Python check", () => {
        const r = projectedSchedule(events('12'), '12', ratings(), null, NOW, 'nfl')!.remaining.find((g) => g.week === 16)!;
        expect(r.oppId).toBe(25);
        expect(r.margin).toBeCloseTo(0.2124, 3);
        expect(r.p).toBeCloseTo(0.506635, 5);
    });

    test('a side under 4 rated games: listed, no projection, said in the NFL wording', () => {
        const thin = ratingsByTeam(SUMMARIES.map((r) => (r.team_id === 25 ? { ...r, valid_games: 3 } : r)));
        const s = projectedSchedule(events('12'), '12', thin, null, NOW, 'nfl')!;
        expect([s.projected, s.unprojected]).toEqual([4, 1]);
        const wk16 = s.remaining.find((g) => g.week === 16)!;
        expect([wk16.margin, wk16.p, wk16.opp?.games]).toEqual([null, null, 3]);
        expect(scheduleSummary('Kansas City', s, 'nfl')).toMatch(/^Kansas City is 9-3 with 5 games to play\. Expected wins in the 4 games with a projection: 3\.00, the sum of the win probabilities, for a projected 12\.0 wins before the unprojected game\. 1 game has no projection, since a team in it has no rating yet or fewer than 4 rated games, and is not counted\.$/);
        // a missing count is no projection either, as the pregame page
        const none = ratingsByTeam(SUMMARIES.map((r) => ({ ...r, valid_games: null as unknown as number })));
        expect(projectedSchedule(events('12'), '12', none, null, NOW, 'nfl')!.projected).toBe(0);
    });

    // the season's end by the real schedule rows; the playoff game is one of them relabelled, for the wording alone
    test('nothing left to play: "no game scheduled" until the Super Bowl, then "finished"; playoff games are said to count', () => {
        const at = (iso: string) => ({ season: 2026, now: Date.parse(iso) });
        const finals = events('12').filter((g) => g.completed);
        const s = projectedSchedule(finals, '12', ratings(), null, NOW, 'nfl')!;
        expect(scheduleSummary('Kansas City', s, 'nfl', at('2027-01-12T12:00:00Z'))).toBe('Kansas City is 9-3, with no game scheduled.');
        expect(scheduleSummary('Kansas City', s, 'nfl', at('2027-02-15T03:00:00Z'))).toBe('Kansas City is 9-3, with no game scheduled.');
        expect(scheduleSummary('Kansas City', s, 'nfl', at('2027-02-16T12:00:00Z'))).toBe('Kansas City finished 9-3.');
        const wk16 = events('12').find((g) => g.week === 16)!;
        const p = projectedSchedule([...finals, { ...wk16, season_type: 'postseason' }], '12', ratings(), null, NOW, 'nfl')!;
        expect(scheduleSummary('Kansas City', p, 'nfl', at('2027-01-12T12:00:00Z'))).toBe('Kansas City is 9-3 with 1 game to play. Expected wins in the 1 game with a projection: 0.51, the sum of the win probabilities, for a projected 9.5 wins, playoffs included.');
    });

    test('a season the table holds no game of: no panel, not "finished 0-0"', () => {
        expect(projectedSchedule([], '12', ratings(), null, NOW, 'nfl')).toBeNull();
    });

    test('ratingsByTeam keeps valid_games only when the read carried it (college rows stay as they were)', () => {
        const kc = SUMMARIES.find((r) => r.team_id === 12)!;
        expect(ratings().get('12')).toEqual({ net: kc.net_adj_epa, rank: kc.net_adj_epa_rank, games: 12 });
        expect(ratingsByTeam([{ team_id: 61, net_adj_epa: 0.2, net_adj_epa_rank: 3 }]).get('61')).toEqual({ net: 0.2, rank: 3 });
    });

    test("the panel: the NFL fit's slopes, league rank, NFL game links, and no projected-score column", async () => {
        const container = await AstroContainer.create();
        const html = await container.renderToString(ProjectedSchedule, { props: { team: 'Kansas City', schedule: projectedSchedule(events('12'), '12', ratings(), null, NOW, 'nfl')!, season: 2026, league: 'nfl' } });
        expect(html).toContain("the margin is 1.80 points with 4-5, 2.25 with 6-8 and 2.95 with 9 or more rated games (the fewer of the two teams'), for every 0.10 of difference");
        expect(html).toContain('plus 2.12 to the home team off a neutral site');
        expect(html).toContain('the normal curve at the margin over 12.77 points, a scale fit on which team won. No projection until both teams have 4 rated games.');
        expect(html).toContain('fit with a home-field term in regular season games');
        expect(html).toContain('title="The opponent\'s season-to-date Net Adj EPA/Play and its league rank"');
        expect(html).not.toContain('Proj. score');
        expect(html).not.toContain('projected score');
        expect(html).toMatch(/href="\/nfl\/game\/\d+"/);
        expect(html).not.toMatch(/href="\/game\//);
    });
});

const NFL_W13: any[] = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/scoreboard-nfl-2026-w13.json.gz', import.meta.url))).toString());
// the Python script's order of the 16 games by |projected margin|
const NFL_MARGIN_ORDER = ['401873092', '401873083', '401873082', '401873081', '401873094', '401873089', '401873086', '401873088', '401873093', '401873079', '401873085', '401873084', '401873080', '401873091', '401873087', '401873090'];
const nflRatings = () => new Map(SUMMARIES.map((r) => [String(r.team_id), { net: r.net_adj_epa, games: r.valid_games }]));

describe('slate sorts: the NFL', () => {
    test('slateMetrics uses the NFL fit with the fewer games; under 4 games, no number', () => {
        const m = new Map(NFL_W13.map((g) => [String(g.id), slateMetrics(g, nflRatings(), 'nfl')]));
        expect(sortSlate(NFL_W13, 'margin', m).map((g) => String(g.id))).toEqual(NFL_MARGIN_ORDER);
        const thin = new Map([...nflRatings()].map(([k, v]) => [k, { ...v, games: 3 }]));
        expect(NFL_W13.map((g) => slateMetrics(g, thin, 'nfl')).every((x) => x.margin === null && x.quality === null)).toBe(true);
    });

    test("the slope is the fewer games' bucket: one side on 5 games takes the 4-5 slope (17.9739)", () => {
        const g = NFL_W13[0], c = g.competitions[0];
        const home = String(c.competitors.find((x: any) => x.homeAway === 'home').id), away = String(c.competitors.find((x: any) => x.homeAway === 'away').id);
        const r = nflRatings();
        const mixed = new Map(r).set(home, { ...r.get(home)!, games: 5 }).set(away, { ...r.get(away)!, games: 12 });
        const expected = 17.9739 * (r.get(home)!.net - r.get(away)!.net) + (c.neutralSite ? 0 : 2.1231);
        expect(slateMetrics(g, mixed, 'nfl').margin).toBeCloseTo(expected, 9);
    });

    const pageAstro = (path: string, overrides: Record<string, boolean>) => ({
        url: new URL(`https://gameonpaper.com${path}`), locals: { league: 'nfl', flagOverrides: overrides } as any,
        cache: { set: () => {} }, response: { headers: new Headers() },
    });
    test("prepareSlate: off, or the NFL projection off, reads nothing; on, it reads the games' own season", async () => {
        expect(await prepareSlate(pageAstro('/nfl?sort=margin', { 'nfl-slate-sorts': false }) as any, 'nfl', 2026, NFL_W13)).toBeUndefined();
        expect(await prepareSlate(pageAstro('/nfl?sort=margin', { 'nfl-slate-sorts': true, 'nfl-pregame-projection': false }) as any, 'nfl', 2026, NFL_W13)).toBeUndefined();
        // the college flag does not turn the NFL's on
        expect(await prepareSlate(pageAstro('/nfl?sort=margin', { 'slate-sorts': true, 'nfl-slate-sorts': false }) as any, 'nfl', 2026, NFL_W13)).toBeUndefined();
        expect(nflCalls).toEqual([]);
        expect(await prepareSlate(pageAstro('/nfl', { 'nfl-slate-sorts': true }) as any, 'nfl', 2026, NFL_W13)).toEqual({ sort: 'live', ratings: null, unavailable: false });
        // public: an anonymous viewer has the row with no override
        expect(await prepareSlate(pageAstro('/nfl', {}) as any, 'nfl', 2026, NFL_W13)).toEqual({ sort: 'live', ratings: null, unavailable: false });
        const on = await prepareSlate(pageAstro('/nfl?sort=margin', { 'nfl-slate-sorts': true }) as any, 'nfl', 2026, NFL_W13);
        expect([on?.sort, on?.unavailable, on?.ratings?.size]).toEqual(['margin', false, 32]);
        // the games' own 2026, not summaryYearFor(2026) = 2025 under the mocked METRIC_YEAR
        expect(nflCalls).toEqual([[2026]]);
        expect(cfbCalls).toEqual([]);
    });

    test('no NFL ratings (an outage or the preseason: the read answers [] for both): live first, "unavailable", never cached', async () => {
        nflEmpty.on = true;
        const calls: unknown[] = [];
        const page = { ...pageAstro('/nfl?sort=margin', { 'nfl-slate-sorts': true }), cache: { set: (c: unknown) => { calls.push(c); } } };
        expect(await prepareSlate(page as any, 'nfl', 2026, NFL_W13)).toEqual({ sort: 'live', ratings: null, unavailable: true });
        expect(calls).toContainEqual(false);
        expect(page.response.headers.get('Cache-Control')).toBe('no-store');
    });

    test('a live Sunday kickoff leads both lists, with the red-zone link outside the lists', async () => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const locals = { league: 'nfl', flagOverrides: {} } as App.Locals;
        const id = String(NFL_W13.find(g => g.date > NFL_W13[0].date)!.id);
        const games = liveSlate(NFL_W13, { [id]: { homeWp: 0.62, ball: 'home', text: '1st and goal', redZone: true } });
        const slate = await prepareSlate({ ...pageAstro('/nfl', {}), locals } as any, 'nfl', 2026, games);
        const html = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, seasontype: 2, isScoreboard: true, games, slate },
            request: new Request('https://gameonpaper.com/nfl'), locals,
        });
        const [before, lists] = html.split('game-compact-list');
        expect(before).toContain('id="red-zone-now"');
        expect(before).toContain(`href="/nfl/game/${id}"`);
        const [phone, grid] = lists.split('<div class="row mb-3 d-none d-md-flex">');
        const ids = (s: string) => [...s.matchAll(/href="\/nfl\/game\/(\d+)"/g)].map(m => m[1]);
        expect(ids(phone)[0]).toBe(id);
        expect(new Set(ids(phone)).size).toBe(NFL_W13.length);
        expect([...new Set(ids(phone))]).toEqual([...new Set(ids(grid))]);
        // NM-0646: the game under way has a "Live now" header of its own, a label and not a kickoff to localize; the rest
        // keep their dated ones
        const headers = [...phone.matchAll(/<h6 class="gb-slot[^"]*"([^>]*)>\s*([^<]+)</g)].map((m) => [m[2].trim(), m[1].includes('data-gb-utc')]);
        expect(headers[0]).toEqual(['Live now', false]);
        expect(headers.length).toBeGreaterThan(2);
        for (const [label, dated] of headers.slice(1)) { expect(label).toMatch(/^\w{3}, \d+\/\d+ - .+ ET$/); expect(dated).toBe(true); }
        expect(phone.split('gb-slot')[2]).not.toContain(`/nfl/game/${id}"`);
        // sorted another way the list has no headers at all, live games or not
        const sorted = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, seasontype: 2, isScoreboard: true, games, slate: { sort: 'margin', ratings: nflRatings(), unavailable: false } },
            request: new Request('https://gameonpaper.com/nfl?sort=margin'), locals,
        });
        expect(sorted).not.toContain('Live now');
    });

    test('the NFL scoreboard sorted by margin: its own flag on the row, the under-4-games note, the Python order', async () => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const locals = { league: 'nfl', flagOverrides: { 'nfl-slate-sorts': true, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false } } as any;
        const slate = await prepareSlate({ ...pageAstro('/nfl?sort=margin', {}), locals } as any, 'nfl', 2026, structuredClone(NFL_W13));
        const html = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, seasontype: 2, isScoreboard: true, games: structuredClone(NFL_W13), slate },
            request: new Request('https://gameonpaper.com/nfl?sort=margin'), locals,
        });
        expect(html).toContain('<nav class="mb-3" id="slate-sort" aria-label="Sort games" data-flag="nfl-slate-sorts">');
        expect(html).toContain('A game with a team under 4 rated games has no projection and goes last.');
        const grid = html.slice(html.indexOf('<div class="row mb-3 d-none d-md-flex">'));
        expect([...new Set([...grid.matchAll(/href="\/nfl\/game\/(\d+)"/g)].map((x) => x[1]))].slice(0, 16)).toEqual(NFL_MARGIN_ORDER);
    });
});

describe('projection inputs on the 2026 Chiefs schedule', () => {
    const games = events('12');
    const panel = (rows: SDVGame[], teamRatings = ratings()) => projectedSchedule(rows, '12', teamRatings, null, NOW, 'nfl');
    const first = games[0];
    test('a foreign game or a team playing itself cannot change projected wins', () => {
        expect(panel([events('26')[0]])).toBeNull();
        expect(panel([{ ...first, away_id: first.home_id }])).toBeNull();
        expect(panel([...games, events('26')[0]])).toEqual(panel(games));
    });
    test('repeating a final or remaining game does not add another win probability', () => {
        expect(panel([...games, first, games.at(-1)!])).toEqual(panel(games));
        const conflict = { ...first, away_points: first.home_points! + 1 };
        for (const rows of [[first, conflict], [conflict, first]]) expect(panel(rows)).toBeNull();
    });
    test('a corrupt recent final must not become a projection or a win', () => {
        for (const home_points of [null, -1, 31.5, Number.NaN]) {
            const now = Date.parse(first.start_date) + 3_600_000;
            expect(projectedSchedule([{ ...first, home_points } as SDVGame], '12', ratings(), null, now, 'nfl')).toBeNull();
        }
    });
    test('fractional valid games cannot set the NFL model slope', () => {
        const counts = ratingsByTeam(SUMMARIES.map(r => r.team_id === 25 ? { ...r, valid_games: 4.5 } : r));
        expect(panel(games, counts)?.remaining.find(g => g.week === 16)?.p).toBeNull();
        expect(panel(games, counts)?.projected).toBe(4);
    });
    test('conflicting ratings leave only that opponent unprojected in either order', () => {
        const row = SUMMARIES.find(r => r.team_id === 25)!;
        const changed = { ...row, net_adj_epa: row.net_adj_epa + 0.01 };
        for (const rows of [[...SUMMARIES, changed, row], [changed, ...SUMMARIES]]) {
            expect(panel(games, ratingsByTeam(rows))?.projected).toBe(4);
        }
        expect(panel(games, ratingsByTeam([...SUMMARIES, row]))).toEqual(panel(games));
    });
});
