// The college what-if pages: /playoff/pick ('cfb-bracket-picker'), /playoff/formats ('cfb-playoff-formats'), /schedule-swap
// ('cfb-schedule-swap'), /bowl-eligibility ('cfb-bowl-eligibility') and /rankings/build ('cfb-rank-builder') on real ratings, committee rankings and schedules (test/fixtures/README.md, cfb-what-if.json.gz). `oracle` is a second
// calculation in Python: each format's title chances by recursion over a tree of pairs, each swap, bowl chance and ranking by table joins.
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-what-if.json.gz', import.meta.url))).toString()) as Record<string, any>;
const table = (p: { columns: string[]; rows: unknown[][] }): Row[] => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])));
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) => [k, table(p)]));
const oracle = raw.oracle as { formats: Record<string, Record<string, number[]>>; swap: Record<string, Record<'a_on_a' | 'a_on_b' | 'b_on_a' | 'b_on_b', [number, number, number]>>; bowls: Record<string, [number, number, number, number, number, boolean]>; realign: Record<'was' | 'now', Record<string, [number, number | null, number]>>; rank: { top: string[]; scores: number[]; z: Record<string, number[]>; bowls: number; right: number } };
const POSTSEASON = table(JSON.parse(readFileSync(new URL('./fixtures/cfp-schedule-2026.json', import.meta.url)).toString()));

const feed = { fail: [] as string[], empty: [] as string[], failOnce: '' };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, name: string, query: Row) => {
        if (feed.fail.includes(name)) throw new Error('down');
        if (feed.failOnce === name) { feed.failOnce = ''; throw new Error('down'); }
        if (feed.empty.includes(name)) return [];
        return query.season__gte ? POSTSEASON : DATA[name].filter((r) => ['season', 'poll', 'season_type'].every((k) => query[k] === undefined || String(r[k]) === query[k]));
    },
}));
const { atLeast, bracketChances, bracketOrder, winChance, winDistribution } = await import('../src/utils/whatIf');
const { choose, decodePicks, encodePicks, favorites, gameCount, oneIn, pickGames, pickOdds, waitingOn } = await import('../src/utils/bracketPick');
const { FORMATS, newestRanking, playoffFormats, ranksGroup } = await import('../src/utils/playoffFormats');
const { scheduleSwap, teamSchedule } = await import('../src/utils/scheduleSwap');
const { FCS_CHANCE, bowlBoard } = await import('../src/utils/bowlEligibility');
const { EVEN, PARTS, bowlsRight, buildRanking, decodeWeights, encodeWeights, rankBoard, shared } = await import('../src/utils/rankBuilder');
const { INDEPENDENT, decodeMoves, encodeMoves, keptRivalries, middleOf, moveTeam, nearestTown, onTheMap, realign, trip } = await import('../src/utils/realignment');
const { prepareRealignment, prepareBowls, prepareBracketPicker, prepareFormats, prepareRankBuilder, prepareSwap, pickResults } = await import('../src/routes/whatIf');
const { default: PickPage } = await import('../src/components/teamtools/BracketPick.astro');
const { default: FormatsPage } = await import('../src/components/teamtools/PlayoffFormats.astro');
const { default: SwapPage } = await import('../src/components/teamtools/ScheduleSwap.astro');

/** The site's normal curve (utils/misc.ts calculateNormCdf) is a polynomial good to 1.5e-7; the second calculation uses the error function. */
const DIGITS = 5;
const { default: BowlsPage } = await import('../src/components/teamtools/BowlEligibility.astro');
const { default: RealignPage } = await import('../src/components/teamtools/RealignmentPage.astro');
const { default: RankPage } = await import('../src/components/teamtools/RankBuilder.astro');

const NOW = Date.parse('2026-12-24T12:00:00Z');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.failOnce = ''; vi.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string) {
    const cache: Row[] = [];
    return { cache, astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any };
}
const html = async (Page: unknown, props: unknown, path: string) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);
function rated(season: number) {
    const rows = DATA.ratings_weekly.filter((r) => r.season === season);
    const last = Math.max(...rows.map((r) => r.through_week));
    const names = new Map(DATA.team_summaries.filter((r) => r.season === season).map((r) => [r.team_id, r]));
    return rows.filter((r) => r.through_week === last).map((r) => ({ id: String(r.team_id), name: names.get(r.team_id)!.pos_team, conference: names.get(r.team_id)!.conference, rating: r.adj_net }));
}
const polls = (season: number) => DATA.poll_analytics.filter((r) => r.season === season && r.poll === 'cfp') as any[];

describe('the arithmetic', () => {
    test("both sides of a game add up to 1, at home, away and neutral", () => {
        for (const site of ['home', 'away', 'neutral'] as const) {
            const back = { home: 'away', away: 'home', neutral: 'neutral' } as const;
            expect(winChance(0.3, 0.1, site) + winChance(0.1, 0.3, back[site])).toBeCloseTo(1, DIGITS);
        }
        expect(winChance(0.2, 0.2)).toBeCloseTo(0.5, DIGITS);
        expect(winChance(0.2, 0.2, 'home')).toBeGreaterThan(0.5);
    });
    test('the chance of each number of wins', () => {
        const d = winDistribution([0.5, 0.5, 1]);
        expect(d).toEqual([0, 0.25, 0.5, 0.25]);
        expect(atLeast(d, 2)).toBeCloseTo(0.75, 12);
        expect(atLeast(d, 0)).toBeCloseTo(1, 12);
        expect(atLeast(d, 4)).toBe(0);
    });
    test('the bracket keeps the best seeds apart and draws the real first round', () => {
        const order = bracketOrder(16);
        expect(order).toEqual([1, 16, 8, 9, 4, 13, 5, 12, 2, 15, 7, 10, 3, 14, 6, 11]);
        expect([...bracketOrder(32)].sort((a, b) => a - b)).toEqual(Array.from({ length: 32 }, (_, i) => i + 1));
    });
    test('even teams split a bracket evenly, byes aside', () => {
        const even = bracketChances(4, () => 0.5);
        expect([...even.values()].map((v) => v.at(-1))).toEqual([0.25, 0.25, 0.25, 0.25]);
        const byes = bracketChances(12, () => 0.5);
        expect(byes.get(1)!.at(-1)).toBeCloseTo(1 / 8, 12);
        expect(byes.get(12)!.at(-1)).toBeCloseTo(1 / 16, 12);
    });
});

describe('formats', () => {
    test('every title chance matches the second calculation, and each format adds up to 1', () => {
        for (const season of [2014, 2024, 2025, 2026]) {
            const board = playoffFormats(newestRanking(polls(season))!.ids, rated(season), season, season === 2026 ? ['61', '68'] : [])!;
            for (const f of FORMATS) {
                const mine = board.teams.filter((t) => t.title[f] !== null).map((t) => t.title[f]!);
                expect(mine).toHaveLength(f);
                expect(mine.reduce((a, b) => a + b, 0)).toBeCloseTo(1, DIGITS);
                mine.forEach((p, i) => expect(p, `${season} ${f} no. ${i + 1}`).toBeCloseTo(oracle.formats[season][f][i], DIGITS));
            }
        }
    });
    test('past 4 teams the top Group of 6 team has a place, the last one when its rank is too low', () => {
        const board = (season: number, field?: string[]) => playoffFormats(newestRanking(polls(season))!.ids, rated(season), season, field)!;
        const last = (b: ReturnType<typeof board>, f: 4 | 12 | 16 | 24) => b.brackets[f].rounds.flatMap((r) => r.games.flat()).find((s) => s.seed === f)!.teamId;
        // 2025: Tulane, No. 20. Notre Dame at No. 11 is no Group of 6 team
        const y25 = board(2025);
        const ids = newestRanking(polls(2025))!.ids;
        expect(y25.given).toEqual({ 4: null, 12: { to: '2655', from: ids[11] }, 16: { to: '2655', from: ids[15] }, 24: null });
        expect([last(y25, 4), last(y25, 12), last(y25, 16), last(y25, 24)]).toEqual([ids[3], '2655', '2655', ids[23]]);
        expect([y25.groupBy, y25.teams.length]).toEqual(['ranking', 24]);
        // 2014: Boise State, No. 20, from the Group of 5; 2024: No. 9, in on its rank
        expect([board(2014).given[12]!.to, board(2024).given]).toEqual(['68', { 4: null, 12: null, 16: null, 24: null }]);
        // 2026: none ranked, so the real field's (Boise State for USC); before a field is set, the best rated (Liberty)
        const none = newestRanking(polls(2026))!.ids;
        expect([ranksGroup(none, rated(2026), 2026), ranksGroup(ids, rated(2025), 2025)]).toEqual([false, true]);
        const y26 = board(2026, ['61', '254', '68']);
        expect([y26.groupBy, y26.given[12], y26.given[24]!.to]).toEqual(['playoff', { to: '68', from: '30' }, '68']);
        expect([y26.teams.length, y26.teams.at(-1)!.id, y26.teams.at(-1)!.rank, y26.teams.at(-1)!.title[4]]).toEqual([25, '68', null, null]);
        expect([board(2026).groupBy, board(2026).given[16]!.to]).toEqual(['rating', '2335']);
        // a team of the real field without a rating is no reason to pick another one
        expect(playoffFormats(none, rated(2026).filter((t) => t.id !== '68'), 2026, ['61', '68'])).toBeNull();
    });
    test('the final ranking wins over the week before it, even when it is filed under the postseason', () => {
        const last = newestRanking(polls(2014))!;
        expect([last.seasonType, last.week]).toEqual([3, 1]);
        expect(last.ids.slice(0, 4)).toEqual(['333', '2483', '52', '194']);
        expect(newestRanking([])).toBeNull();
    });
    test('a ranked team without a rating, or a short ranking, gives no board', () => {
        const ids = newestRanking(polls(2026))!.ids;
        expect(playoffFormats(ids, rated(2026).filter((t) => t.id !== ids[20]), 2026)).toBeNull();
        // No. 25 is outside every field
        expect(playoffFormats(ids, rated(2026).filter((t) => t.id !== ids[24]), 2026)?.teams).toHaveLength(25);
        expect(playoffFormats(ids.slice(0, 12), rated(2026), 2026)).toBeNull();
    });
    test('the rounds are named from the end, and the byes play nobody in the first', () => {
        const board = playoffFormats(newestRanking(polls(2026))!.ids, rated(2026), 2026)!;
        const names = (f: 4 | 12 | 16 | 24) => board.brackets[f].rounds.map((r) => `${r.name} ${r.games.length}`);
        expect(names(4)).toEqual(['Semifinals 2', 'National Championship 1']);
        expect(names(12)).toEqual(['First Round 4', 'Quarterfinals 4', 'Semifinals 2', 'National Championship 1']);
        expect(names(16)).toEqual(['First Round 8', 'Quarterfinals 4', 'Semifinals 2', 'National Championship 1']);
        expect(names(24)).toEqual(['First Round 8', 'Second Round 8', 'Quarterfinals 4', 'Semifinals 2', 'National Championship 1']);
        expect(board.brackets[24].rounds[0].games.flat().every((s) => s.seed > 8)).toBe(true);
    });
    test('the page', async () => {
        const { astro, cache } = request('/playoff/formats?format=24&season=2024');
        const props = await prepareFormats(astro);
        expect(props.format).toBe(24);
        expect(held(cache)).toBe(true);
        const h = await html(FormatsPage, props, '/playoff/formats?format=24&season=2024');
        const text = shown(h);
        expect(h).toContain('data-flag="cfb-playoff-formats"');
        expect(text).toContain('No. 1 Oregon would win the title 23% of the time with 4 teams, 13% with 12, 8% with 16 and 9% with 24.');
        const page = JSDOM.fragment(h);
        const table = new Set(Array.from(page.querySelectorAll<HTMLImageElement>('#formats-table img'), (img) => img.src));
        const logos = Array.from(page.querySelectorAll<HTMLImageElement>('[aria-labelledby="formats-bracket-heading"] img'));
        expect(logos.length).toBe(2 * (23 * 2 + 1)); // desktop and phone each render 23 games and a champion
        expect(logos.every((img) => table.has(img.src) && img.getAttribute('loading') === 'lazy')).toBe(true);
        expect(text).toContain('The top 8 skip the first round. The better seed is at home in the first two rounds, and every later game is on a neutral field.');
        expect(text).toContain('it gave its favorites 61% on average, and they won 57%');
        expect(text).not.toMatch(/NaN|undefined|null|Infinity/);
    });
    test("the real bracket's button: only with that page on, and only for a season whose bracket is set", async () => {
        const path = '/playoff/formats?season=2024', props = await prepareFormats(request(path).astro);
        expect(await html(FormatsPage, props, path)).not.toContain('formats-real');
        const page = async (p: typeof props) => withoutRoot(await container.renderToString(FormatsPage as any, { props: p as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb', flagOverrides: { 'cfb-playoff-history': true } } as any }));
        expect(await page(props)).toMatch(/id="formats-real" href="\/playoff\/history\?season=2024"/);
        expect(await page({ ...props, played: false })).not.toContain('formats-real');
    });
    test('a first read of the later playoffs that fails and then works still has the link', async () => {
        expect((await prepareFormats(request('/playoff/formats').astro)).played).toBe(true);
        feed.failOnce = 'schedule';
        const { astro } = request('/playoff/formats');
        const props = await prepareFormats(astro);
        expect([props.board?.groupBy, props.played]).toEqual(['playoff', true]);
    });
    test('the page names the team that got the place, whose it was and why', async () => {
        const text = async (path: string) => shown(await html(FormatsPage, await prepareFormats(request(path).astro), path));
        const y26 = await text('/playoff/formats?format=12');
        expect(y26).toContain('Past 4 teams, the top Group of 6 team always gets a place: the last one if its rank is too low.');
        expect(y26).toContain('The committee ranked no Group of 6 team, so Boise State, which made the real playoff, takes the last place from USC.');
        expect(await text('/playoff/formats?season=2025')).toContain('Tulane takes the last place from USC, as the best-ranked Group of 6 team.');
        const y14 = await text('/playoff/formats?season=2014&format=24');
        expect(y14).toContain('the top Group of 5 team always gets a place');
        expect(y14).not.toContain('takes the last place');
        for (const t of [y26, y14]) expect(t).not.toMatch(/NaN|undefined|null|Infinity/);
    });
    test('an unknown format falls back; no ranking and a failed read are not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect((await prepareFormats(request('/playoff/formats?format=99').astro)).format).toBe(16);
        feed.empty = ['poll_analytics'];
        const none = request('/playoff/formats');
        const props = await prepareFormats(none.astro);
        expect([props.board, held(none.cache)]).toEqual([undefined, false]);
        expect(shown(await html(FormatsPage, props, '/playoff/formats'))).toContain('The committee has not ranked the 2026 season yet.');
        feed.fail = ['ratings_weekly'];
        const down = request('/playoff/formats');
        expect((await prepareFormats(down.astro)).board).toBeNull();
        expect([down.astro.response.status, held(down.cache)]).toEqual([503, false]);
    });
});

describe('the bracket picker', async () => {
    const board = (await prepareBracketPicker(request('/playoff/pick?season=2024').astro)).board!;
    const teams = board.teams;
    test('a twelve-team field has eleven games, a four-team field three', () => {
        expect([gameCount(12), gameCount(4)]).toEqual([11, 3]);
        expect(teams.map((t) => t.seed)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
        expect(pickGames(teams, []).filter((g) => g.round === 0).map((g) => g.sides)).toEqual([[8, 9], [5, 12], [7, 10], [6, 11]]);
    });
    test('a 24-team field (from 2027) has 23 games, two rounds of them at home, and its link holds every seed', () => {
        const field = rated(2026).toSorted((a, b) => b.rating - a.rating).slice(0, 24).map((t, i) => ({ seed: i + 1, id: t.id, name: t.name, abbr: t.name, rating: t.rating }));
        expect(gameCount(24)).toBe(23);
        const open = pickGames(field, []);
        expect(open.filter((g) => g.round === 0).map((g) => g.sides)).toEqual([[16, 17], [9, 24], [13, 20], [12, 21], [15, 18], [10, 23], [14, 19], [11, 22]]);
        expect(open.filter((g) => g.round === 1).map((g) => g.sides[0])).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
        // every game to the worse seed, so the link carries seeds 17 to 24
        const upsets = Array.from({ length: 23 }).reduce<(number | null)[]>((picks, _, i) => choose(field, picks, i, Math.max(...(pickGames(field, picks)[i].sides as number[]))), []);
        expect(upsets.at(-1)).toBe(24);
        expect(decodePicks(field, encodePicks(upsets))).toEqual(upsets);
        const games = pickGames(field, upsets), rate = (s: number | null) => field[s! - 1].rating;
        for (const g of games) expect(g.chances![0], `game ${g.index}`).toBeCloseTo(winChance(rate(g.sides[0]), rate(g.sides[1]), g.round < 2 ? 'home' : 'neutral'), 12);
        const results = pickResults(field, [{ season: 2027, round: 'second', gameId: '1', date: '2027-12-17', note: null, teams: [{ id: 'a', name: 'a', conference: null, seed: 8, points: 3 }, { id: 'b', name: 'b', conference: null, seed: 24, points: 10 }] },
            { season: 2027, round: 'first', gameId: '2', date: '2027-12-10', note: null, teams: [{ id: 'c', name: 'c', conference: null, seed: 9, points: 3 }, { id: 'b', name: 'b', conference: null, seed: 24, points: 10 }] }]);
        expect([results[1], results[9]]).toEqual([24, 24]);
    });
    test("2024's results, by seed", () => {
        // Ohio State, Texas, Notre Dame, Penn State; then the same four; then Ohio State, Notre Dame; then Ohio State
        expect(board.results).toEqual([8, 5, 7, 6, 8, 5, 7, 6, 8, 7, 8]);
        expect(encodePicks(board.results)).toBe('85768576878');
    });
    test('an empty slot names the two teams it waits on, or the round while they are open', () => {
        const wait = (picks: (number | null)[]) => { const all = pickGames(teams, picks); return all.map((g) => g.sides.map((s, i) => (s === null ? waitingOn(all[g.feeds[i]!].sides.map((x) => (x === null ? null : `No. ${x}`)), 'quarterfinal') : s))); };
        const none = wait(Array(11).fill(null));
        expect(none[4]).toContain('Winner of No. 8 vs. No. 9');
        expect(none.at(-1)).toEqual(['Winner of quarterfinal game', 'Winner of quarterfinal game']);
        expect(wait(board.results).flat().every((s) => typeof s === 'number')).toBe(true);
    });
    test('changing an early pick clears the later ones that rested on it, and no others', () => {
        const next = choose(teams, board.results, 0, 9);
        expect(next).toEqual([9, 5, 7, 6, null, 5, 7, 6, null, 7, null]);
        // choosing the same team again takes the pick back
        expect(choose(teams, next, 0, 9)[0]).toBeNull();
    });
    test('a link round-trips; a broken one keeps only what holds', () => {
        expect(decodePicks(teams, '85768576878')).toEqual(board.results);
        expect(decodePicks(teams, null)).toEqual(Array(11).fill(null));
        expect(decodePicks(teams, '857')).toEqual(Array(11).fill(null));
        expect(decodePicks(teams, '1zz<8576878')).toEqual([null, null, null, null, null, null, null, null, null, null, null]);
        // No. 12 can't be in the final without its first game
        expect(decodePicks(teams, '8576857687c').at(-1)).toBeNull();
    });
    test('the odds are the product of the picks, and the favorites fill what is open', () => {
        const all = pickGames(teams, board.results);
        expect(pickOdds(all)).toBeCloseTo(all.reduce((p, g) => p * g.chances![g.sides.indexOf(g.pick)], 1), 12);
        expect(pickOdds(pickGames(teams, []))).toBeNull();
        const chalk = favorites(teams, [9, ...Array(10).fill(null)]);
        expect(chalk[0]).toBe(9);
        expect(chalk.every((p) => p !== null)).toBe(true);
        expect(pickGames(teams, chalk).slice(1).every((g) => g.chances![g.sides.indexOf(g.pick)] >= 0.5)).toBe(true);
    });
    test('the home side of a first-round game is the better seed', () => {
        const [g] = pickGames(teams, []);
        const [a, b] = [teams[7], teams[8]];
        expect(g.chances![0]).toBeCloseTo(winChance(a.rating, b.rating, 'home'), 12);
    });
    test('one in', () => {
        expect([oneIn(0.4), oneIn(0.5), oneIn(1 / 5312), oneIn(1 / 43.7)]).toEqual(['about 1 in 2.5', 'about 1 in 2', 'about 1 in 5,300', 'about 1 in 44']);
    });
    test('the page is served empty, with every team in its first game', async () => {
        const { astro, cache } = request('/playoff/pick');
        const props = await prepareBracketPicker(astro);
        expect(held(cache)).toBe(true);
        // the four first-round games are over, nothing after them
        expect(props.board!.results).toEqual([8, 5, 7, 11, null, null, null, null, null, null, null]);
        const h = await html(PickPage, props, '/playoff/pick');
        const text = shown(h);
        expect(h).toContain('data-flag="cfb-bracket-picker"');
        expect(text).toContain('Pick a winner in any game to start.');
        for (const t of props.board!.teams) expect(text).toContain(t.name);
        expect(text).toContain('Winner of semifinal game');
        expect(text).not.toContain('earlier game');
        // nothing can be pressed before the script runs
        expect((h.match(/<button[^>]*class="[^"]*pick-slot[^>]*>/g) ?? []).every((b) => / disabled/.test(b))).toBe(true);
        expect(text).not.toMatch(/NaN|undefined|null|Infinity/);
    });
    test('a four-team season, a field not set yet and a failed read', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const four = await prepareBracketPicker(request('/playoff/pick?season=2014').astro);
        expect([four.board!.teams.length, four.board!.results]).toEqual([4, [4, 2, 4]]);
        feed.empty = ['schedule'];
        const live = request('/playoff/pick');
        feed.fail = [];
        const spy = POSTSEASON.splice(0);
        const early = await prepareBracketPicker(live.astro);
        POSTSEASON.push(...spy);
        expect([early.board, held(live.cache)]).toEqual([undefined, false]);
        expect(shown(await html(PickPage, early, '/playoff/pick'))).toContain('The 2026 field is not set yet.');
        feed.fail = ['ratings_weekly'];
        const down = request('/playoff/pick');
        expect((await prepareBracketPicker(down.astro)).board).toBeNull();
        expect([down.astro.response.status, held(down.cache)]).toEqual([503, false]);
    });
});

describe('the schedule swap', () => {
    const rows = (season: number) => DATA.schedule.filter((r) => r.season === season) as any[];
    test('both teams on both schedules match the second calculation', () => {
        for (const [key, want] of Object.entries(oracle.swap)) {
            const [season, a, b] = key.split(':');
            const swap = scheduleSwap(rows(Number(season)), rated(Number(season)), a, b, NOW)!;
            const got = { a_on_b: swap.halves[0].borrowerSide, b_on_b: swap.halves[0].ownerSide, b_on_a: swap.halves[1].borrowerSide, a_on_a: swap.halves[1].ownerSide };
            for (const [side, [listed, counted, expected]] of Object.entries(want)) {
                const s = got[side as keyof typeof got];
                expect([s.chances.length, s.games], `${key} ${side}`).toEqual([listed, counted]);
                expect(s.expected).toBeCloseTo(expected, DIGITS);
            }
        }
    });
    test('a team never plays itself: Alabama meets Georgia in the Georgia game of the 2025 schedule it borrows', () => {
        const swap = scheduleSwap(rows(2025), rated(2025), '333', '61', NOW)!;
        const i = swap.halves[0].games.findIndex((g) => g.opponent.id === '333');
        const [bama, uga] = ['333', '61'].map((id) => rated(2025).find((t) => t.id === id)!);
        expect(swap.halves[0].borrowerSide.chances[i]).toBeCloseTo(winChance(bama.rating, uga.rating, swap.halves[0].games[i].site), 12);
    });
    test('conference title games and games that were never played are left out', () => {
        const games = teamSchedule(rows(2025), '61', NOW);
        expect(games).toHaveLength(12);
        const called = { ...rows(2025).find((r) => r.home_id === 61), game_id: 9, completed: false, start_date: '2025-10-01T00:00Z' };
        expect(teamSchedule([...rows(2025), called], '61', NOW)).toHaveLength(12);
        // a game still ahead counts, without a result
        const ahead = { ...called, start_date: '2026-12-30T00:00Z' };
        expect(teamSchedule([...rows(2025), ahead], '61', NOW).at(-1)!.result).toBeNull();
    });
    test('the schedule ranks run from 1 to the number of FBS teams', () => {
        const swap = scheduleSwap(rows(2025), rated(2025), '333', '61', NOW)!;
        for (const h of swap.halves) { expect(h.hardest.of).toBe(136); expect(h.hardest.place).toBeGreaterThanOrEqual(1); expect(h.hardest.place).toBeLessThanOrEqual(136); }
        expect(scheduleSwap(rows(2025), rated(2025), '61', '61', NOW)).toBeNull();
    });
    test('the page', async () => {
        const { astro, cache } = request('/schedule-swap?team=333&opponent=61&season=2025');
        const props = await prepareSwap(astro);
        expect(held(cache)).toBe(true);
        const h = await html(SwapPage, props, '/schedule-swap?team=333&opponent=61&season=2025');
        const text = shown(h);
        expect(h).toContain('data-flag="cfb-schedule-swap"');
        expect(text).toMatch(/Alabama would be expected to win 7\.8 of 11, against 8\.0 for [Gg]eorgia\. [Gg]eorgia went 10-1 in them\./);
        expect(text).toContain('eorgia instead)');
        expect(text).not.toMatch(/NaN|undefined|null|Infinity/);
        // choosing the team already on the other side trades places
        expect(h).toContain('value="/schedule-swap?team=61&amp;opponent=333&amp;season=2025"');
    });
    test('a bare address opens on two different teams, and a failed read is not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const bare = await prepareSwap(request('/schedule-swap').astro);
        expect([bare.season, bare.team, bare.other]).toEqual([2026, '61', '84']);
        const same = await prepareSwap(request('/schedule-swap?team=84').astro);
        expect([same.team, same.other]).toEqual(['84', '61']);
        feed.fail = ['schedule'];
        const down = request('/schedule-swap');
        const props = await prepareSwap(down.astro);
        expect([props.swap, down.astro.response.status, held(down.cache)]).toEqual([null, 503, false]);
        expect(shown(await html(SwapPage, props, '/schedule-swap'))).toContain('unavailable right now');
    });
});

describe('bowl eligibility', () => {
    const rows = DATA.schedule.filter((r) => r.season === 2025) as any[];
    const names = new Map(DATA.team_summaries.filter((r) => r.season === 2025).map((r) => [r.team_id, r]));
    const ratings = new Map<number, any[]>();
    for (const r of DATA.ratings_weekly.filter((x) => x.season === 2025)) {
        ratings.set(r.through_week, [...(ratings.get(r.through_week) ?? []), { id: String(r.team_id), name: names.get(r.team_id)!.pos_team, conference: names.get(r.team_id)!.conference, rating: r.adj_net }]);
    }
    test('after Week 9 of 2025, every record, count and chance matches the second calculation', () => {
        const board = bowlBoard(rows, ratings, 9, NOW)!;
        const all = [...board.inAlready, ...board.alive, ...board.out];
        expect([board.inAlready.length, board.alive.length, board.out.length]).toEqual([40, 87, 9]);
        expect(all).toHaveLength(Object.keys(oracle.bowls).length);
        for (const t of all) {
            const [wins, losses, countable, left, chance, made] = oracle.bowls[t.id];
            expect([t.wins, t.losses, t.countable, t.left, t.made], t.name).toEqual([wins, losses, countable, left, made]);
            expect(t.chance, t.name).toBeCloseTo(chance, DIGITS);
        }
    });
    test('the newest week by default, and once the season is over nobody is left in the middle', () => {
        const board = bowlBoard(rows, ratings, null, NOW)!;
        expect([board.week, board.over, board.alive.length]).toEqual([16, true, 0]);
        expect(board.inAlready.every((t) => t.made)).toBe(true);
        expect(board.out.every((t) => t.made === false && t.left === 0)).toBe(true);
        expect(bowlBoard(rows, ratings, 3, NOW)!.week).toBe(16);
        expect(bowlBoard(rows, new Map([[4, ratings.get(9)!]]), null, NOW)).toBeNull();
    });
    test('one FCS win counts, a second does not, and an FCS game left is worth its own rate only while none has', () => {
        const team = { id: '1', name: 'A', conference: null, rating: 0 };
        const game = (id: number, week: number, home: string, away: string, points: [number, number] | null) => ({ game_id: id, week, season_type_id: 2, start_date: points ? '2026-09-05T16:00Z' : '2026-12-30T16:00Z', completed: points !== null, neutral_site: false, notes: null, home_id: home, home_points: points?.[0] ?? null, away_id: away, away_points: points?.[1] ?? null });
        const others = Array.from({ length: 6 }, (_, i) => ({ ...team, id: String(i + 2), name: `T${i}` }));
        const week = new Map([[6, [team, ...others]]]);
        const wins = (n: number) => Array.from({ length: n }, (_, i) => game(i + 1, i + 1, '1', String(i + 2), [20, 10]));
        const line = (extra: any[], n = 5) => { const b = bowlBoard([...wins(n), ...extra], week, 6, NOW)!; return [...b.inAlready, ...b.alive, ...b.out].find((t) => t.id === '1')!; };
        expect(line([game(90, 6, '1', '900', [40, 0])]).countable).toBe(6);
        expect(line([game(90, 5, '1', '900', [40, 0]), game(91, 6, '1', '901', [40, 0])], 4).countable).toBe(5);
        expect(line([game(90, 9, '1', '900', null)]).chance).toBeCloseTo(FCS_CHANCE, 12);
        expect(line([game(90, 5, '1', '900', [40, 0]), game(91, 9, '1', '901', null)], 4).chance).toBe(0);
    });
    test('the page, in the middle of a season and at its end', async () => {
        const { astro, cache } = request('/bowl-eligibility?season=2025&week=9');
        const props = await prepareBowls(astro);
        expect(held(cache)).toBe(true);
        const h = await html(BowlsPage, props, '/bowl-eligibility?season=2025&week=9');
        const text = shown(h);
        expect(h).toContain('data-flag="cfb-bowl-eligibility"');
        expect(text).toContain("After Week 9, 40 teams have six countable wins , 87 teams can still get there and 9 can't.".replace(' ,', ','));
        const headings = (page: string) => [...new JSDOM(page).window.document.querySelectorAll('section > h2')].map((e) => e.textContent);
        expect(headings(h)).toEqual(['Seeking Bowl Eligibility', 'Bowl Eligible', "Can't reach six wins"]);
        expect(text).toContain('Made it');
        expect(text).not.toMatch(/NaN|undefined|null|Infinity/);
        const end = shown(await html(BowlsPage, await prepareBowls(request('/bowl-eligibility').astro), '/bowl-eligibility'));
        expect(end).not.toContain('Made it');
        expect(end).not.toContain('can still get there and');
        // 2026 has teams the headings alone would be wrong about: one new to the FBS, and one at 6-6 with two wins over FCS teams
        expect(end).toMatch(/Not considered here: postseason bans, seasons that also asked for a winning or \.500 record, the rules for teams new to the FBS, .*Bowl Eligible These teams have the wins they need\. .*North Dakota State.*Can't reach six wins .*A second win over an FCS team does not\..*Massachusetts.* 6-6 5 0 /);
    });
    test('2020, when no wins were needed, is not offered', async () => {
        const props = await prepareBowls(request('/bowl-eligibility?season=2020').astro);
        expect([props.season, props.seasons.includes(2020)]).toEqual([2026, false]);
    });
    test('a failed read is not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.fail = ['schedule'];
        const { astro, cache } = request('/bowl-eligibility');
        expect((await prepareBowls(astro)).board).toBeNull();
        expect([astro.response.status, held(cache)]).toEqual([503, false]);
    });
});

describe('the rank builder', async () => {
    const board = (await prepareRankBuilder(request('/rankings/build?season=2025').astro)).board!;
    test('with even weights, the order, scores, parts and bowl count match the second calculation', () => {
        const ranking = buildRanking(board.teams, EVEN)!;
        expect(ranking.slice(0, 10).map((l) => l.team.id)).toEqual(oracle.rank.top);
        // the page keeps two decimals of each part
        ranking.slice(0, 10).forEach((l, i) => expect(Math.abs(l.score - oracle.rank.scores[i])).toBeLessThan(0.006));
        for (const [id, z] of Object.entries(oracle.rank.z)) {
            const t = board.teams.find((x) => x.id === id)!;
            PARTS.forEach((p, i) => expect(Math.abs(t.z[p] - z[i]), `${t.name} ${p}`).toBeLessThan(0.0051));
        }
        expect([board.bowls.length, bowlsRight(board, ranking)]).toEqual([oracle.rank.bowls, oracle.rank.right]);
    });
    test("beside the committee's order where it has one, else the AP's", async () => {
        expect(board.poll).toBe('cfp');
        expect(board.teams.find((t) => t.poll === 1)!.name).toBe('Indiana');
        const best = buildRanking(board.teams, EVEN)!;
        expect(shared(best)).toBeGreaterThan(15);
        const { teams: rows2025 } = { teams: rated(2025) };
        const ap = rankBoard(DATA.schedule.filter((r) => r.season === 2025) as any[], rows2025, { name: 'ap', ranks: new Map([['84', 1]]) })!;
        expect(ap.poll).toBe('ap');
        expect(rankBoard(DATA.schedule.filter((r) => r.season === 2025) as any[], rows2025, null)!.teams.every((t) => t.poll === null)).toBe(true);
    });
    test('one part alone orders by that part, and no weight at all ranks nobody', () => {
        const only = buildRanking(board.teams, { results: 0, schedule: 0, efficiency: 80, margin: 0 })!;
        expect(only.map((l) => l.team.z.efficiency)).toEqual([...only.map((l) => l.team.z.efficiency)].sort((a, b) => b - a));
        expect(buildRanking(board.teams, { results: 0, schedule: 0, efficiency: 0, margin: 0 })).toBeNull();
    });
    test('weights in a link', () => {
        const w = { results: 100, schedule: 0, efficiency: 35, margin: 5 };
        expect(decodeWeights(encodeWeights(w))).toEqual(w);
        for (const bad of [null, '', '1-2-3', '1-2-3-101', 'a-b-c-d', '1-2-3-4-5', '-1-2-3-4']) expect(decodeWeights(bad)).toEqual(EVEN);
    });
    test('the page is served with even weights and its sliders off until the script runs', async () => {
        const { astro, cache } = request('/rankings/build?season=2025');
        const props = await prepareRankBuilder(astro);
        expect(held(cache)).toBe(true);
        const h = await html(RankPage, props, '/rankings/build?season=2025');
        const text = shown(h);
        expect(h).toContain('data-flag="cfb-rank-builder"');
        expect(text).toContain(`Your order has the winner higher in ${oracle.rank.right} of ${oracle.rank.bowls} bowl and playoff games (57%).`);
        expect((h.match(/<input type="range"[^>]*>/g) ?? []).map((i) => / disabled/.test(i))).toEqual([true, true, true, true]);
        expect(text).not.toMatch(/NaN|undefined|null|Infinity/);
    });
    test('a failed read is not held, and too few games gives no board', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(rankBoard([], rated(2025), null)).toBeNull();
        feed.fail = ['poll_analytics'];
        const { astro, cache } = request('/rankings/build');
        expect((await prepareRankBuilder(astro)).board).toBeNull();
        expect([astro.response.status, held(cache)]).toEqual([503, false]);
    });
});

describe('realignment', async () => {
    const teams = (await prepareRealignment(request('/realignment').astro)).teams!;
    // UCLA and USC to the Pac-12, Notre Dame to the ACC
    const moves = moveTeam(teams, moveTeam(teams, moveTeam(teams, {}, '26', 'Pac-12'), '30', 'Pac-12'), '87', 'ACC');
    test('each league matches the second calculation, before and after three moves', () => {
        const leagues = realign(teams, moves);
        expect(teams).toHaveLength(138);
        for (const side of ['was', 'now'] as const) for (const l of leagues) {
            const want = oracle.realign[side][l.name];
            expect(l[side].teams.length, `${side} ${l.name}`).toBe(want[0]);
            // the page sends ratings to four places
            expect(Math.abs(l[side].rating! - want[2])).toBeLessThan(1e-4);
            if (l.name === INDEPENDENT) expect(l[side].miles).toBeNull();
            else expect(l[side].miles!, `${side} ${l.name}`).toBeCloseTo(want[1]!, 1);
        }
    });
    test("a league's middle and its nearest town match a second calculation in Python; UCLA and USC leaving pull the Big Ten's east", async () => {
        const towns = (await import('../src/static/us-towns.json')).default as any;
        const at = (name: string, side: 'was' | 'now' = 'was') => middleOf(realign(teams, moves).find((l) => l.name === name)![side].teams)!;
        for (const [name, lat, lon, town] of [['ACC', 37.057, -85.784, 'Glasgow, KY'], ['Big 12', 36.549, -98.195, 'Enid, OK'], ['Big Ten', 42.006, -93.295, 'Nevada, IA'], ['Mountain West', 38.487, -113.087, 'Enoch, UT'], ['SEC', 34.042, -88.925, 'Pontotoc, MS']] as const) {
            expect([at(name).lat.toFixed(3), at(name).lon.toFixed(3)], name).toEqual([lat.toFixed(3), lon.toFixed(3)]);
            expect(nearestTown(towns, at(name))).toBe(town);
        }
        expect(at('Big Ten', 'now').lon).toBeGreaterThan(at('Big Ten').lon + 1);
        expect(middleOf([])).toBeNull();
        // New England's towns are not incorporated places
        expect(nearestTown(towns, { lat: 41.763, lon: -72.613 })).toBe('East Hartford, CT');
        // Hawaii and San José State alone meet in the Pacific, where the map has nothing
        const pair = teams.filter((t) => ['62', '23'].includes(t.id));
        expect(pair).toHaveLength(2);
        expect(onTheMap(middleOf(pair)!)).toBe(false);
        for (const t of teams) expect(onTheMap(t), t.name).toBe(true);
    });
    test("a team's own distance, and none for an independent", () => {
        const ucla = trip(teams, moves, '26');
        expect(ucla.now!).toBeLessThan(ucla.was!);
        expect(trip(teams, moves, '87').was).toBeNull();
        expect(trip(teams, moves, '87').now!).toBeGreaterThan(0);
    });
    test('the rivalries that stay, stop and start being league games', async () => {
        const { rivalries } = await prepareRealignment(request('/realignment').astro);
        expect(rivalries.length).toBeGreaterThan(100);
        const before = keptRivalries(teams, {}, rivalries), after = keptRivalries(teams, moves, rivalries);
        expect([before.lost, before.gained]).toEqual([[], []]);
        expect(before.was).toEqual(before.now);
        // counted a second way: every pair inside a league
        const home = (t: (typeof teams)[number]) => moves[t.id] ?? t.conference;
        const inside = (of: (t: (typeof teams)[number]) => string) => rivalries.filter((r) => { const [a, b] = [r.a, r.b].map((id) => of(teams.find((t) => t.id === id)!)); return a === b && a !== INDEPENDENT; });
        expect(Object.values(after.now).reduce((a, b) => a + b, 0)).toBe(inside(home).length);
        expect(after.gained.length - after.lost.length).toBe(inside(home).length - inside((t) => t.conference).length);
        // UCLA and USC move together, so theirs stays; Notre Dame and USC never share a league here
        expect(after.lost.some((r) => r.a !== r.b && [r.a, r.b].sort().join() === '26,30')).toBe(false);
        expect(after.gained.every((r) => [r.a, r.b].some((id) => id in moves))).toBe(true);
        expect(after.lost.every((r) => [r.a, r.b].some((id) => id in moves))).toBe(true);
        // two independents who share nothing but the label
        const loose = keptRivalries(teams, { 2: INDEPENDENT, 333: INDEPENDENT }, rivalries);
        expect(loose.lost.some((r) => [r.a, r.b].sort().join() === '2,333')).toBe(true);
        expect(loose.now[INDEPENDENT]).toBeUndefined();
    });
    test('sending a team home drops its move, and a link round-trips', () => {
        expect(Object.keys(moveTeam(teams, moves, '26', 'Big Ten'))).not.toContain('26');
        expect(decodeMoves(teams, encodeMoves(teams, moves))).toEqual(moves);
        expect(decodeMoves(teams, null)).toEqual({});
        expect(decodeMoves(teams, '26.99-1.0-x-87.0')).toEqual({ 87: 'ACC' });
    });
    test('the page', async () => {
        const { astro, cache } = request('/realignment');
        const props = await prepareRealignment(astro);
        expect(held(cache)).toBe(true);
        const h = await html(RealignPage, props, '/realignment');
        expect(h).toContain('data-flag="cfb-realignment"');
        expect(shown(h)).toContain('Start from the 2026 conferences');
        // the first league is on the map, every member once
        expect((h.match(/realign-dot/g) ?? []).length).toBe(teams.filter((t) => t.conference === [...new Set(teams.map((x) => x.conference))].sort()[0]).length);
        expect(h).toContain('id="realign-middle"');
        // Each dot chooses one compact source. Per-team CSS for every conference
        // would also download the default light image on dark screens.
        const doc = new JSDOM(h).window.document;
        const mapDots = doc.querySelectorAll<HTMLImageElement>('#realign-map picture > img.realign-dot');
        expect(mapDots).toHaveLength((h.match(/realign-dot/g) ?? []).length);
        for (const dot of mapDots) {
            const source = dot.parentElement!.querySelector('source')!;
            expect(source.media).toBe('screen and (prefers-color-scheme: dark)');
            expect([dot.width, dot.height, dot.dataset.fallback]).toEqual([28, 28, 'team']);
            if (!dot.src.startsWith('/assets/img/')) {
                expect(dot.src).toMatch(/combiner\/i\?img=.*\/500\/\d+\.png&w=64&h=64$/);
                expect(source.srcset).toMatch(/combiner\/i\?img=.*\/500-dark\/\d+\.png&w=64&h=64$/);
            }
        }
        expect(shown(h)).not.toMatch(/NaN|undefined|null|Infinity/);
    });
    test('a team without a stadium fails the page rather than leaving its league', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const [gone] = DATA.team_info.splice(0, 1);
        const { astro, cache } = request('/realignment');
        const props = await prepareRealignment(astro);
        DATA.team_info.unshift(gone);
        expect([props.teams, astro.response.status, held(cache)]).toEqual([null, 503, false]);
    });
});

describe('once Plus launched, a reader without it gets one fixed answer of each tool', () => {
    /** The page as that reader gets it: what the address asked for is in the props only when the part is free. */
    async function freeOf(prepare: (a: any) => Promise<any>, Page: unknown, path: string) {
        const { astro, cache } = request(path);
        astro.locals.flagOverrides = { 'gop-plus': true };
        const props = await prepare(astro);
        return { props, cache, h: await html(Page, props, path) };
    }
    const rowsOf = (h: string, id: string) => new JSDOM(h).window.document.querySelectorAll(`#${id} tbody tr`).length;
    test('the formats: five teams of the default format, and no bracket sizes to pick', async () => {
        const { props, h, cache } = await freeOf(prepareFormats, FormatsPage, '/playoff/formats?format=24&season=2024');
        const bare = await freeOf(prepareFormats, FormatsPage, '/playoff/formats?season=2024');
        expect(props.locked).toBe(true);
        expect(props.format).toBe(bare.props.format);
        expect(h).toContain('id="formats-plus"');
        expect(h).not.toContain('name="format"');
        expect(new JSDOM(h).window.document.querySelectorAll('table tbody tr')).toHaveLength(5);
        expect(held(cache)).toBe(true);
    });
    test('the swap: the pair the page opens on, whoever the address names', async () => {
        const { props, h } = await freeOf(prepareSwap, SwapPage, '/schedule-swap?team=333&opponent=61&season=2025');
        const bare = await freeOf(prepareSwap, SwapPage, '/schedule-swap?season=2025');
        expect(props).toEqual(bare.props);
        expect(h).toContain('id="swap-plus"');
        expect(h).not.toMatch(/name="(team|opponent)"/);
    });
    test('the ranking: five teams by even weights, with no other team, bowl or slider in the page', async () => {
        const { props, h } = await freeOf(prepareRankBuilder, RankPage, '/rankings/build?season=2025&w=100-0-0-0');
        const full = (await prepareRankBuilder(request('/rankings/build?season=2025').astro)).board as any;
        const order = buildRanking(full.teams, EVEN)!;
        const doc = new JSDOM(h).window.document;
        expect([...doc.querySelectorAll('#rank-table tbody tr')].map((r) => r.children[1].textContent!.trim())).toHaveLength(5);
        expect(props.board.teams.map((t: Row) => t.id)).toEqual(order.slice(0, 5).map((l) => l.team.id));
        expect(props.board.bowls).toEqual([]);
        expect(shown(h)).toContain(order[0].team.name);
        expect(h).not.toContain(order[5].team.name);
        expect(h).not.toMatch(/type="range"|client="load"/);
        expect(h).toContain('id="rank-plus"');
        expect(h).not.toMatch(/NaN|undefined/);
    });
    test('realignment: five conferences as they stand, and nobody to move', async () => {
        const { props, h } = await freeOf(prepareRealignment, RealignPage, '/realignment?season=2026&moves=61-Big%20Ten');
        expect(props.sample).toHaveLength(5);
        expect(props.teams).toBeUndefined();
        expect(props.rivalries).toEqual([]);
        expect(rowsOf(h, 'realign-table')).toBe(5);
        expect(h).toContain('id="realign-plus"');
        expect(h).not.toMatch(/client="load"|NaN|undefined/);
    });
    test('a failed read is still a failed read, with no card', async () => {
        feed.fail = Object.keys(DATA);
        for (const [prepare, Page, path] of [[prepareFormats, FormatsPage, '/playoff/formats'], [prepareSwap, SwapPage, '/schedule-swap'], [prepareRankBuilder, RankPage, '/rankings/build'], [prepareRealignment, RealignPage, '/realignment']] as const) {
            const { h, cache } = await freeOf(prepare, Page, path);
            expect(h, path).not.toMatch(/id="[a-z]+-plus"/);
            expect(held(cache), path).toBe(false);
        }
    });
});
