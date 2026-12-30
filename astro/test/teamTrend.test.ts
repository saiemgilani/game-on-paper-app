// ACC-2026-0067, 'bball-team-trend': the team page's trend board (record vs. margin) and the starting-five split, on real
// Data API reads (fixtures/README.md: team-trend-*.json.gz, team-split-nba-2026.json.gz). The board's totals are checked
// against the league's own arithmetic (every game is between two league teams), the curve against the producer's
// exp_wins, the split's ratings against a hand sum of the fixture rows. Every read is mocked and fetch throws.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiSeasonPlayerRows } from './nba/rows';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
vi.stubGlobal('fetch', (input: unknown) => { throw new Error(`unmocked fetch: ${String(input)}`); });
afterAll(() => { vi.unstubAllGlobals(); });

const capture = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const NBA = capture('team-trend-nba-2026'); // nba_stats.team_luck 2025-26, all 30 teams
const MBB = capture('team-trend-mbb-2026'); // mbb.team_luck 2025-26 kept to the ACC (18), the season's conference rows
const BOS = capture('team-split-nba-2026'); // Boston Celtics 2025-26 (stats 1610612738, ESPN 2): schedule, rates, box
const CELTICS = 1610612738, CELTICS_ESPN = 2, DUKE = 150;
// the route tests' page: a team with shots in the shot fixture (the season block is mocked)
const NETS = 1610612751;

const sdv = vi.hoisted(() => ({ calls: [] as string[], fail: new Set<string>() }));
vi.mock('../src/resources/sdv', async (orig) => {
    const real = await orig<typeof import('../src/resources/sdv')>();
    // team_luck is read through retrieveRows (the league's season schema)
    return { ...real, retrieveRows: async (league: string, table: string, q: Record<string, string>, ...rest: unknown[]) => {
        const key = `${league}.${table}`;
        if (key !== 'nba.team_luck') return (real.retrieveRows as any)(league, table, q, ...rest);
        sdv.calls.push(key);
        if (q.season !== '2026') throw new Error(`unfiltered ${key}`);
        // the fixture was captured with exactly this projection and a limit above every league-season's rows
        if (q.select !== 'team_id,games,wins,losses,pts,opp_pts,exp_wins,luck_wins,pbp_games' || q.limit !== '1000') throw new Error(`query ${JSON.stringify(q)}`);
        if (sdv.fail.has(key)) throw new Error(`503 ${key}`);
        return NBA.luck;
    } };
});
const block = vi.hoisted(() => ({ fn: vi.fn(), league: vi.fn() }));
vi.mock('../src/resources/teamSeason', async (orig) => ({
    ...(await orig<typeof import('../src/resources/teamSeason')>()),
    retrieveTeamSeason: (...a: unknown[]) => block.fn(...a),
    retrieveLeagueGameRates: (...a: unknown[]) => block.league(...a),
}));
const oracle = JSON.parse(readFileSync(new URL('./fixtures/nba/league_context.json', import.meta.url)).toString());
const shots = JSON.parse(readFileSync(new URL('./fixtures/nba/shots.json', import.meta.url)).toString()) as any[];
const lite = (s: any) => ({ game_id: s.game_id, x_legacy: s.x_legacy, y_legacy: s.y_legacy, shot_distance: s.shot_distance, shot_value: s.shot_value, shot_result: s.shot_result });
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => apiSeasonPlayerRows(),
    retrieveLeagueContextRows: async () => [
        ...oracle.hexes.map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 })),
        { season: 2026, kind: 'total', key1: null, key2: null, attempts: 2000, makes: 890, fg3a: 0, fg3m: 0 },
    ],
    retrieveTeamShots: async (_s: number, teamId: number) => shots.filter((s) => s.team_id === teamId).map(lite),
}));

import BbTeamRotation from '../src/components/nba/BbTeamRotation.astro';
import TeamTrendBoard from '../src/components/nba/TeamTrendBoard.astro';
import { BASKETBALL } from '../src/basketball/config';
import { prepareNbaTeam } from '../src/routes/nba/team';
import { FIVE_MIN_RUN, startingFiveSplit } from '../src/utils/bballScheduleContext';
import { FLAGS } from '../src/utils/features';
import { labelBox, logoBox, overlaps, scopeTrendRows, trendBoard, trendSentence, TREND_H, TREND_W } from '../src/utils/teamTrend';
import { scheduleRows } from '../src/utils/teamSeason';
import { bballOnly } from './helpers/flags';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { sdv.calls.length = 0; sdv.fail.clear(); block.fn.mockReset(); block.fn.mockResolvedValue({ rates: [], strength: { adj_net_rtg_rank: 9 }, games: [...BOS.home, ...BOS.away], gameRates: BOS.gameRates }); });

const nbaAbbr = (id: number) => BASKETBALL.nba.teams.inSeason(id, 2026)?.tricode;
const mbbAbbr = (id: number) => BASKETBALL.mbb.teams.inSeason(id, 2026)?.tricode;
const render = (C: any, props: Record<string, unknown>, league: string, path: string) =>
    container.renderToString(C, { props, request: new Request(`https://gameonpaper.com${path}`), locals: { league } as App.Locals });
const sched = (games = [...BOS.home, ...BOS.away]) => scheduleRows(games, BOS.gameRates, CELTICS_ESPN);
const isTrue = (v: unknown) => v === true || v === 'true';

describe('trend board, NBA 2025-26', () => {
    test('1. totals: wins equal losses, margins sum to zero; every dot is its row; the sentence is the team row', () => {
        const rows = NBA.luck as any[];
        expect(rows.length).toBe(30);
        const sum = (f: (r: any) => number) => rows.reduce((a, r) => a + f(r), 0);
        expect(sum((r) => r.wins)).toBe(sum((r) => r.losses));
        expect(sum((r) => r.pts - r.opp_pts)).toBe(0);
        const b = trendBoard(rows, CELTICS, nbaAbbr)!;
        expect(b.dots.length).toBe(30);
        for (const r of rows) {
            const d = b.dots.find((x) => x.id === r.team_id)!;
            expect(d.x).toBe((r.pts - r.opp_pts) / r.games);
            expect(d.y).toBe(r.wins / r.games);
        }
        const r = rows.find((x) => x.team_id === CELTICS)!;
        const luck = `${r.luck_wins > 0 ? '+' : ''}${r.luck_wins.toFixed(1)} ${r.luck_wins > 0 ? 'above' : 'below'}`;
        const margin = (r.pts - r.opp_pts) / r.games;
        expect(trendSentence(b.team, 9)).toBe(`${r.wins}-${r.losses}, ${margin >= 0 ? '+' : ''}${margin.toFixed(1)} per game. Margin says ${r.exp_wins.toFixed(1)} wins (${luck}). 9th in adjusted net rating.`);
    });

    test("2. the curve is the producer's: one point per team at its exp_wins / games, in x order; moving exp_wins moves it", () => {
        const b = trendBoard(NBA.luck, CELTICS, nbaAbbr)!;
        for (const d of b.dots) {
            const r = NBA.luck.find((x: any) => x.team_id === d.id);
            expect(d.exp).toBe(r.exp_wins / r.games);
        }
        const pts = b.curve.split(' ').map((p) => p.split(',').map(Number));
        expect(pts).toEqual([...b.dots].sort((a, c) => a.x - c.x || a.id - c.id).map((d) => [d.px, d.pe]));
        // the line plots what the producer published, not a formula the page evaluates
        const nudged = NBA.luck.map((r: any) => (r.team_id === CELTICS ? { ...r, exp_wins: r.exp_wins - 8 } : r));
        expect(trendBoard(nudged, CELTICS, nbaAbbr)!.curve).not.toBe(b.curve);
    });

    test('7. ids: the stats-to-team map is total for 2025-26; a missing id drops one dot and logs once; nothing renders NaN', async () => {
        expect(NBA.luck.every((r: any) => nbaAbbr(r.team_id))).toBe(true);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const missing = NBA.luck[0].team_id;
        const b = trendBoard(NBA.luck, CELTICS, (id) => (id === missing ? undefined : nbaAbbr(id)))!;
        expect(b.dots.length).toBe(29);
        expect(b.dropped).toBe(1);
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
        const html = await render(TeamTrendBoard, { data: { board: b }, rank: 9, season: 2026, current: 2027, espnId: CELTICS_ESPN, teamName: 'Boston Celtics', label: '2025-26', basePath: `/nba/team/${CELTICS}` }, 'nba', `/nba/team/${CELTICS}`);
        expect(html).not.toMatch(/NaN|undefined/);
        expect(html).toContain('data-teams="29"');
    });

    test('8. layout: for every team as the highlighted one, no label overlaps its logo or another label, all inside the plot', () => {
        for (const [rows, abbr] of [[NBA.luck, nbaAbbr], [MBB.luck, mbbAbbr]] as const) {
            for (const r of rows as any[]) {
                const b = trendBoard(rows, r.team_id, abbr)!;
                const boxes = b.labels.map(labelBox);
                expect(b.labels.length).toBeGreaterThanOrEqual(3);
                for (const [i, x] of boxes.entries()) {
                    expect(overlaps(x, logoBox(b.team))).toBe(false);
                    expect(x.x0 >= 0 && x.x1 <= TREND_W && x.y0 >= 0 && x.y1 <= TREND_H).toBe(true);
                    for (const y of boxes.slice(i + 1)) expect(overlaps(x, y)).toBe(false);
                }
                expect(b.labels.some((l) => l.id === b.team.id)).toBe(false);
            }
        }
    });

    test('labels: the two furthest above and the two furthest below the line, by luck_wins', () => {
        const b = trendBoard(NBA.luck, CELTICS, nbaAbbr)!;
        const order = [...NBA.luck].sort((a: any, c: any) => c.luck_wins - a.luck_wins).map((r: any) => r.team_id);
        const want = [...order.slice(0, 2), ...order.slice(-2)].filter((id) => id !== CELTICS);
        expect(b.labels.map((l) => l.id)).toEqual(want);
    });
});

describe('trend board, college', () => {
    test("Duke's board is the ACC by default and Division I on ?trend=d1; non-D-I rows never plot", () => {
        const conf = scopeTrendRows(MBB.luck, MBB.teams, MBB.groups, DUKE, 'conference');
        expect(conf).toMatchObject({ view: 'conference', conference: 'ACC' });
        expect(conf.rows.length).toBe(18);
        const b = trendBoard(conf.rows, DUKE, mbbAbbr)!;
        expect(b.dots.length).toBe(18);
        expect(b.dropped).toBe(0);
        const d1 = scopeTrendRows([...MBB.luck, { ...MBB.luck[0], team_id: 999999 }], MBB.teams, MBB.groups, DUKE, 'd1');
        expect(d1.view).toBe('d1');
        expect(d1.rows.some((r) => r.team_id === 999999)).toBe(false); // no conference row: not D-I
        // D-I keeps every conference: a member of another conference (its row cloned from an ACC one) is on it, off the ACC board
        const other = Number(MBB.teams.find((r: any) => r.conference_id !== 'mbb:acc').team_id);
        const withOther = [...MBB.luck, { ...MBB.luck[0], team_id: other }];
        expect(scopeTrendRows(withOther, MBB.teams, MBB.groups, DUKE, 'd1').rows.length).toBe(19);
        expect(scopeTrendRows(withOther, MBB.teams, MBB.groups, DUKE, 'conference').rows.some((r) => r.team_id === other)).toBe(false);
        // a team with no conference row falls back to D-I, with no conference to toggle to
        expect(scopeTrendRows(MBB.luck, MBB.teams, MBB.groups, 999999, 'conference')).toMatchObject({ view: 'd1', conference: null });
    });

    test('the toggle links the two views; the conference view is the default URL', async () => {
        const conf = scopeTrendRows(MBB.luck, MBB.teams, MBB.groups, DUKE, 'conference');
        const html = await render(TeamTrendBoard, { data: { board: trendBoard(conf.rows, DUKE, mbbAbbr)!, scope: { view: 'conference', conference: 'ACC' } }, rank: 1, season: 2026, current: 2027, espnId: DUKE, teamName: 'Duke', label: '2025-26', basePath: `/mbb/team/${DUKE}` }, 'mbb', `/mbb/team/${DUKE}`);
        expect(html).toContain(`value="/mbb/team/${DUKE}?season=2026#trend" selected`);
        expect(html).toContain(`value="/mbb/team/${DUKE}?season=2026&amp;trend=d1#trend"`);
        expect(html).toContain('18 teams (ACC): margin per game across');
    });
});

describe('starting-five split, Boston 2025-26', () => {
    const rows = sched();
    const split = startingFiveSplit(rows, BOS.box);
    // the oracle: each final game's starters who played, straight from the box rows
    const fives = rows.filter((g) => g.completed).map((g) => {
        const st = BOS.box.filter((r: any) => String(r.game_id) === g.gameId && isTrue(r.starter) && !isTrue(r.did_not_play) && Number(r.minutes) > 0);
        return { g, key: st.map((r: any) => String(r.athlete_id)).sort().join(','), n: st.length };
    }).filter((x) => x.n === 5);

    test('3. arithmetic: before + after are the counted games; the ratings are a hand sum of the rows; the change is Tatum’s return', () => {
        expect(split.counted).toBe(fives.length);
        expect(split.before!.games + split.after!.games).toBe(split.counted);
        const change = split.current!.from;
        expect(change.date.slice(0, 10)).toBe('2026-03-07');
        expect(split.current!.in).toEqual(['J. Tatum']);
        // the change game opens the current five's run, and the game before it had another five
        const at = fives.findIndex((x) => x.g.gameId === change.gameId);
        expect(fives[at - 1].key).not.toBe(fives[at].key);
        const hand = (games: typeof fives) => {
            let p = 0, o = 0, d = 0;
            for (const { g } of games) { const r = BOS.gameRates.find((x: any) => String(x.game_id) === g.gameId); p += r.possessions; o += r.off_rtg * r.possessions / 100; d += r.def_rtg * r.possessions / 100; }
            return { off: (100 * o) / p, def: (100 * d) / p };
        };
        const before = hand(fives.slice(0, at)), after = hand(fives.slice(at));
        expect(split.before!.off).toBeCloseTo(before.off, 9);
        expect(split.before!.def).toBeCloseTo(before.def, 9);
        expect(split.after!.off).toBeCloseTo(after.off, 9);
        expect(split.after!.net).toBeCloseTo(after.off - after.def, 9);
        expect(split.before!.w + split.before!.l).toBe(split.before!.games);
    });

    test('4. no change: over the first five to start 3+ straight games, alone, the "not changed" line and no card', async () => {
        const s0 = fives.findIndex((x, i) => i + 2 < fives.length && fives[i + 1].key === x.key && fives[i + 2].key === x.key);
        let e = s0;
        while (e + 1 < fives.length && fives[e + 1].key === fives[s0].key) e++;
        const keep = new Set(fives.slice(s0, e + 1).map((x) => x.g.gameId));
        const games = [...BOS.home, ...BOS.away].filter((g: any) => keep.has(String(g.id)));
        const s = startingFiveSplit(sched(games), BOS.box);
        expect(s.before).toBeNull();
        expect(s.current!.starts).toBe(keep.size);
        expect(keep.size).toBeGreaterThanOrEqual(3);
        const html = await renderRotation(games, true);
        expect(html).toContain('id="five-split-unchanged"');
        expect(html).not.toContain('five-split-card');
    });

    test(`5. churn: a one-game five after the last game does not move the change game`, () => {
        const last = rows.filter((g) => g.completed).at(-1)!;
        const extra = { ...last, gameId: '999', date: '2026-04-30T00:00Z' };
        const oneOff = ['1', '2', '3', '4', '5'].map((id) => ({ game_id: '999', athlete_id: id, athlete_short_name: `P${id}`, minutes: 30, starter: true, did_not_play: false }));
        const s = startingFiveSplit([...rows, extra], [...BOS.box, ...oneOff]);
        expect(s.current!.from.gameId).toBe(split.current!.from.gameId);
        expect(s.latest).toBe(false);
        expect(s.after!.games).toBe(split.after!.games + 1);
        expect(FIVE_MIN_RUN).toBe(3);
    });

    // rule tests (synthetic boxes are fine: they pin the run rule, not a result)
    const synthReads = (fives: string[]) => {
        const games = fives.map((_, i) => ({ id: String(900 + i), date: `2026-01-${String(i + 1).padStart(2, '0')}T00:00Z`, status_type_completed: true, neutral_site: false, home_id: CELTICS_ESPN, away_id: 99, home_abbreviation: 'BOS', away_abbreviation: 'OPP', home_display_name: 'Boston', away_display_name: 'Opp', home_score: 100 + i, away_score: 99 }));
        const box = fives.flatMap((f, i) => f.split('').map((p) => ({ game_id: String(900 + i), athlete_id: p, athlete_short_name: `P${p}`, minutes: 30, starter: true, did_not_play: false })));
        return { games, box };
    };
    const synth = (fives: string[]) => { const { games, box } = synthReads(fives); return startingFiveSplit(scheduleRows(games as any, [], CELTICS_ESPN), box); };
    test('an interruption shorter than 3 games is no change: A A A B A A A has one five and no before side', () => {
        const s = synth(['12345', '12345', '12345', '12346', '12345', '12345', '12345']);
        expect(s.runs.length).toBe(1);
        expect(s.before).toBeNull();
        expect(s.current!.starts).toBe(6);
        expect(s.latest).toBe(true);
    });
    test('a new five after a short run is compared with the last five of 3+ straight starts, not the short run', () => {
        const s = synth(['12345', '12345', '12345', '12345', '12345', '12346', '12347', '12347', '12347', '12347', '12347']);
        expect(s.runs.map((r) => r.starts)).toEqual([5, 5]);
        expect(s.current!.in).toEqual(['P7']);
        expect(s.current!.out).toEqual(['P5']);
        expect(s.before!.games).toBe(6);
        expect(s.after!.games).toBe(5);
    });
    test('a change after only 2 earlier games: the short side is the before side, and the line says so', async () => {
        const s = synth(['12346', '12346', '12345', '12345', '12345', '12345', '12345']);
        expect(s.before!.games).toBe(2);
        expect(s.after!.games).toBe(5);
        const { games, box } = synthReads(['12346', '12346', '12345', '12345', '12345', '12345', '12345']);
        const html = await render(BbTeamRotation, { data: { rates: [], strength: null, games, gameRates: [] }, box, season: 2026, espnId: CELTICS_ESPN, split: true }, 'nba', `/nba/team/${CELTICS}`);
        expect(html).toContain('only 2 games came before it, too few to compare.');
        expect(html).not.toContain('five-split-card');
    });
    test('a short after side ending in a one-off five names the most recent 3+ five, never "unchanged"', async () => {
        const fives = ['12345', '12345', '12345', '12345', '12345', '12346', '12346', '12346', '12347'];
        expect(synth(fives)).toMatchObject({ latest: false, after: { games: 4 } });
        const { games, box } = synthReads(fives);
        const html = await render(BbTeamRotation, { data: { rates: [], strength: null, games, gameRates: [] }, box, season: 2026, espnId: CELTICS_ESPN, split: true }, 'nba', `/nba/team/${CELTICS}`);
        expect(html).toContain('The most recent five with 3+ straight starts began');
        expect(html).toContain('4 games ago; too few games to compare.');
        expect(html).not.toContain('unchanged');
    });

    test('6. small sample: a change three games ago hides the card and says so', async () => {
        const at = fives.findIndex((x) => x.g.gameId === split.current!.from.gameId);
        const keep = new Set(fives.slice(0, at + 3).map((x) => x.g.gameId));
        const games = [...BOS.home, ...BOS.away].filter((g: any) => keep.has(String(g.id)));
        const s = startingFiveSplit(sched(games), BOS.box);
        expect(s.after!.games).toBe(3);
        const html = await renderRotation(games, true);
        expect(html).toContain('Starting five unchanged in its last 3 games; too few games to compare.');
        expect(html).not.toContain('five-split-card');
    });

    test('the card: two columns that stack below 576 px, the in/out line, and the season’s fives on expand', async () => {
        const html = await renderRotation([...BOS.home, ...BOS.away], true);
        expect(html.match(/class="col-sm-6 mb-2"/g)?.length).toBe(2);
        expect(html).toContain('In: J. Tatum.');
        expect(html).toMatch(/<details class="small mt-2" id="five-split-runs">/);
        expect((html.match(/<li>/g) ?? []).length).toBe(split.runs.length);
        expect(html).not.toMatch(/NaN|undefined/);
        expect(await renderRotation([...BOS.home, ...BOS.away], false)).not.toContain('five-split');
    });
});

const renderRotation = (games: unknown[], split: boolean) =>
    render(BbTeamRotation, { data: { rates: [], strength: null, games, gameRates: BOS.gameRates }, box: BOS.box, season: 2026, espnId: CELTICS_ESPN, split }, 'nba', `/nba/team/${CELTICS}`);

const fakeAstro = (path: string, locals: Record<string, unknown>) => {
    const cache = { set: vi.fn() };
    return { astro: { params: { id: String(NETS) }, url: new URL(`https://gameonpaper.com${path}`), locals: { ...locals, flagOverrides: { ...bballOnly('bball-team-trend', 'bball-team-season'), ...(locals.flagOverrides as object) } }, cache, response: { headers: new Headers() } } as any, cache };
};
const ok = <T,>(r: T) => { if (r && typeof r === 'object' && ('notFound' in r || 'unavailable' in r)) throw new Error(JSON.stringify(r)); return r as Exclude<T, { notFound: true } | { unavailable: true }>; };
const PAGE = `/nba/team/${NETS}?season=2026`;

describe("the win profile's Plus lock (ACC-2026-0516)", () => {
    const at = async (flagOverrides: Record<string, boolean>, extra: object = {}) =>
        ok(await prepareNbaTeam(fakeAstro(PAGE, { preview: true, flagOverrides: { 'bball-win-profile': true, ...flagOverrides }, ...extra }).astro)).winProfile;
    test("locked for a reader without Plus once 'gop-plus' launched, never without its flag or the season block", async () => {
        const nets = capture('team-season-nba-2026'), games = [...nets.home, ...nets.away], season = (list: any[]) => block.fn.mockResolvedValue({ rates: [], strength: null, games: list, gameRates: nets.gameRates });
        season(games);
        block.league.mockReset().mockRejectedValue(new Error('down'));
        expect(await at({ 'gop-plus': true })).toBe('locked');
        expect(await at({ 'gop-plus': true, 'bball-win-profile': false })).toBeUndefined();
        expect(await at({ 'gop-plus': true, 'bball-team-season': false })).toBeUndefined();
        // four wins: no profile yet for anyone, so nothing to sell
        const won = (g: any) => (g.home_id === 17) === (g.home_score > g.away_score);
        season([...games.filter((g) => !won(g)), ...games.filter(won).slice(0, 4)]);
        expect(await at({ 'gop-plus': true })).toBe('none');
        season([...games.filter((g) => !won(g)), ...games.filter(won).slice(0, 5)]);
        expect(await at({ 'gop-plus': true })).toBe('locked');
        expect(block.league).not.toHaveBeenCalled();
        // a Plus reader, and everyone before the launch: the opponents are read (here that read fails)
        expect(await at({ 'gop-plus': true }, { plus: { email: 'x' } })).toBeNull();
        expect(await at({})).toBeNull();
        expect(block.league).toHaveBeenCalledTimes(2);
    });
});

describe('the flag', () => {
    test("'bball-team-trend' is a preview flag", () => { expect(FLAGS['bball-team-trend']).toBe('preview'); });
    test('9. off, or the season block off: no team_luck read and no board', async () => {
        for (const o of [{ 'bball-team-trend': false }, { 'bball-team-season': false }]) {
            const r = ok(await prepareNbaTeam(fakeAstro(PAGE, { preview: true, flagOverrides: o }).astro));
            expect('trend' in r).toBe(false);
        }
        expect(sdv.calls).toEqual([]);
    });
    test('on: one read by season; a failed read hides the board and the page is not cached', async () => {
        const on = fakeAstro(PAGE, { preview: true });
        const r = ok(await prepareNbaTeam(on.astro));
        expect(sdv.calls).toEqual(['nba.team_luck']);
        expect(r.trend!.board.team.id).toBe(NETS);
        expect(on.cache.set.mock.calls.map((c) => c[0])).not.toContain(false);
        sdv.fail.add('nba.team_luck');
        const failed = fakeAstro(PAGE, { preview: true });
        const f = ok(await prepareNbaTeam(failed.astro));
        expect('trend' in f).toBe(false);
        expect(failed.cache.set.mock.calls.at(-1)![0]).toBe(false);
    });
});
