// The college season tools: /win-totals ('cfb-win-totals'), /team/<id>/wins ('cfb-win-path'), /schedule-strength ('cfb-schedule-strength'),
// /continuity ('cfb-roster-continuity'), /field-matchup ('cfb-field-matchup'), the conference hub's comparison ('cfb-conference-compare') and
// one team's transfers by name ('cfb-transfer-players'), on real rows (test/fixtures/README.md, cfb-season-tools.json.gz). `oracle` is a
// second calculation in Python: the win totals by adding up every outcome of every game left, the rest by table joins.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreePart, tableRows } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Move = [number[], number[] | null, number[] | null];
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-season-tools.json.gz', import.meta.url))).toString()) as Record<string, any>;
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, p.rows.map((r: unknown[]) => Object.fromEntries(p.columns.map((c: string, i: number) => [c, r[i]])))]));
const oracle = raw.oracle as {
    totals: Record<string, Record<string, [number, number, number, number, number, number, number, [number, number] | null, number]>>;
    path: [number, boolean, [number, number, number] | null][];
    strength: Record<string, number[]>;
    continuity: Record<string, Record<string, [number, number, number, number | null]>>;
    conferences: Record<string, [number, number, number, [number, number]]>;
    meetings: Record<string, [[number, number], Record<string, [number, number]>]>;
    moves: { into: Record<string, Move>; out: Record<string, Move> };
};

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        if (feed.fail.includes(table)) throw new Error('down');
        if (feed.empty.includes(table)) return [];
        const keep = Object.entries(query).filter(([k]) => k !== 'select' && k !== 'limit');
        return DATA[table].filter((r) => keep.every(([k, v]) => (k === 'season__gte' ? r.season >= Number(v) : String(r[k]) === v)));
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { likelyRange, winBoard, winChances, blendedWeeks } = await import('../src/utils/winForecast');
const { winChart, winPath, winPathSeasons } = await import('../src/utils/winPath');
const { scheduleStrength } = await import('../src/utils/scheduleStrength');
const { initialed } = await import('../src/utils/fieldMatchup');
const { GROUPS } = await import('../src/utils/depthChart');
const { transferMoves, usageLines } = await import('../src/utils/transferMoves');
const { retrieveForecast } = await import('../src/resources/seasonTools');
const { prepareConferenceCompare, prepareContinuity, prepareField, prepareStrength, prepareWinPath, prepareWinTotals } = await import('../src/routes/seasonTools');
const { prepareTransferClasses } = await import('../src/routes/programBoards');
const { default: TotalsPage } = await import('../src/components/teamtools/WinTotals.astro');
const { default: PathPage } = await import('../src/components/teamtools/WinPath.astro');
const { default: StrengthPage } = await import('../src/components/teamtools/ScheduleStrength.astro');
const { default: ContinuityPage } = await import('../src/components/teamtools/RosterContinuity.astro');
const { default: FieldPage } = await import('../src/components/teamtools/FieldMatchup.astro');
const { default: TransfersPage } = await import('../src/components/teamtools/TransferClasses.astro');
const { default: MoversStrip } = await import('../src/components/schedule/WeekMovers.astro');
const { default: ComparePart } = await import('../src/components/conferences/ConferenceCompareMore.astro');

/** The site's normal curve (utils/misc.ts calculateNormCdf) is a polynomial good to 1.5e-7; the second calculation uses the error function. */
const DIGITS = 5;
const NOW = Date.parse('2026-12-24T12:00:00Z');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; vi.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string, locals: Row = {}, params: Row = {}) {
    const cache: Row[] = [];
    return { cache, astro: { params, url: new URL(`https://gameonpaper.com${path}`), locals, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any };
}
const html = async (Page: unknown, props: unknown, path: string, locals: Row = {}) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb', ...locals } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);
const whole = (page: string) => expect(shown(page)).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('win totals', () => {
    test.each(Object.keys(oracle.totals))('every team agrees with adding up every outcome: %s', async (key) => {
        const [week, wins] = key.split(':'), { board } = await prepareWinTotals(request(`/win-totals?season=2025&week=${week}&wins=${wins}`).astro);
        expect(board).toMatchObject({ week: Number(week), wins: Number(wins), over: true });
        expect(board!.teams).toHaveLength(136);
        for (const t of board!.teams) {
            const [have, lost, left, projected, low, high, chance, game, final] = oracle.totals[key][t.id];
            expect([t.id, t.wins, t.losses, t.left, t.range, t.final]).toEqual([t.id, have, lost, left, [low, high], final]);
            expect(t.projected).toBeCloseTo(projected, DIGITS);
            expect(t.chance).toBeCloseTo(chance, DIGITS);
            expect(t.key === null).toBe(game === null);
            if (t.key && game) { expect(t.key.gameId).toBe(String(game[0])); expect(t.key.swing).toBeCloseTo(game[1], 4); }
        }
    });
    test('a season under way opens on its newest week and says nothing of how it ends', async () => {
        const read = (await retrieveForecast(2025))!, names = read.names.map((t) => ({ id: String(t.team_id), name: t.pos_team!, conference: t.conference }));
        // the tables as they stood after Week 6
        const games = read.games.map((g) => (Number(g.week) > 6 ? { ...g, completed: false, home_points: null, away_points: null } : g));
        const board = winBoard(games as any, blendedWeeks(read.weeks.filter((w) => w.through_week <= 6), read.before, names), { week: null, wins: 8 }, Date.parse('2025-10-06T12:00:00Z'))!;
        expect(board).toMatchObject({ week: 6, over: false });
        for (const t of board.teams) {
            const [have, , , projected, , , , , ] = oracle.totals['6:8'][t.id];
            expect([t.wins, t.final]).toEqual([have, null]);
            expect(t.projected).toBeCloseTo(projected, DIGITS);
        }
    });
    test('the range is the shortest that holds enough, the likelier of two as short', () => {
        expect(likelyRange([0.1, 0.5, 0.3, 0.1])).toEqual([1, 2]);
        expect(likelyRange([0.45, 0.35, 0.2])).toEqual([0, 1]);
        expect(likelyRange([1])).toEqual([0, 0]);
        expect(winChances([[0.5, 0.5], [1, 1]])).toEqual([0.125, 0.25, 0.625]);
    });
    test('the page: picks stay in the links, one conference is that conference, and it is held', async () => {
        const path = '/win-totals?season=2025&week=6&wins=6&conference=SEC', { astro, cache } = request(path);
        const page = await html(TotalsPage, await prepareWinTotals(astro), path), text = shown(page);
        expect(page.match(/<tr data-team=/g)).toHaveLength(16);
        expect(page).toMatch(/<option value="[^"]*week=6[^"]*wins=7[^"]*conference=SEC"/);
        expect(text).toContain('2025 College Football Win Totals');
        expect(text).toMatch(/Alabama 4-1 9\.2 8 to 11 (>|&gt;)99% 10 /);
        whole(page);
        expect(held(cache)).toBe(true);
    });
    test('a week or number that is not on offer is the default', async () => {
        const { board, wins, conference } = await prepareWinTotals(request('/win-totals?season=2025&week=40&wins=99&conference=Nowhere').astro);
        expect([board!.week, wins, conference]).toEqual([0, 8, null]);
    });
    test.each([['fail', 'schedule', 'unavailable'], ['empty', 'schedule', 'unavailable'], ['empty', 'ratings_weekly', 'unavailable']] as const)('%s %s is %s and not held', async (how, table, notice) => {
        quiet(); feed[how] = [table];
        const { astro, cache } = request('/win-totals?season=2025');
        expect(await html(TotalsPage, await prepareWinTotals(astro), '/win-totals')).toContain(`id="totals-${notice}"`);
        expect(held(cache)).toBe(false);
    });
    test('a season with neither teams nor ratings yet says when it starts', async () => {
        feed.empty = ['team_summaries', 'ratings_weekly'];
        const { astro, cache } = request('/win-totals');
        expect(await html(TotalsPage, await prepareWinTotals(astro), '/win-totals')).toContain('id="totals-empty"');
        expect(held(cache)).toBe(false);
    });
});

describe('win path', () => {
    const at = (path = '/team/61/wins?season=2025', locals: Row = {}) => { const r = request(path, locals, { id: '61' }); return { ...r, path }; };
    test('each game and each running total agree with the second calculation', async () => {
        const props = await prepareWinPath(at().astro) as any;
        const { games, total, counted, wins } = props.path;
        expect(games.map((g: Row) => [Number(g.gameId), g.won, g.counted !== null])).toEqual(oracle.path.map(([id, won, c]) => [id, won, c !== null]));
        const sum = [0, 0, 0, 0];
        for (const [i, [, won, chances]] of oracle.path.entries()) {
            if (!chances) continue;
            const c = games[i].counted;
            [Number(won), ...chances].forEach((v, k) => { sum[k] += v; });
            chances.forEach((v, k) => expect([c.preseason, c.pregame, c.deserved][k]).toBeCloseTo(v, DIGITS));
            [c.sum.won, c.sum.preseason, c.sum.pregame, c.sum.deserved].forEach((v, k) => expect(v).toBeCloseTo(sum[k], DIGITS));
        }
        expect(total.won).toBe(sum[0]);
        expect([counted, wins]).toEqual([13, 11]);
        // the conference title game and the bowl come last, by name
        expect(games.slice(-3).map((g: Row) => [g.late, g.note])).toEqual([[false, null], [true, 'SEC Championship'], [true, 'College Football Playoff Quarterfinal at the Allstate Sugar Bowl']]);
        expect(props.path.turned.map((g: Row) => g.opponent.name)).toEqual(['Florida', 'Georgia Tech']);
    });
    test('the chart starts at nothing, ends at the totals and keeps its labels apart', async () => {
        const { path } = await prepareWinPath(at().astro) as any, chart = winChart(path, true);
        expect(chart.lines.map((l) => l.key)).toEqual(['won', 'preseason', 'pregame', 'deserved']);
        const most = Math.ceil(Math.max(...Object.values(path.total) as number[]));
        for (const l of chart.lines) {
            const points = l.points.split(' ');
            expect(points).toHaveLength(path.counted + 1);
            expect(points[0]).toBe('26,246');
            const [x, y] = points.at(-1)!.split(',').map(Number);
            expect(x).toBe(chart.right);
            expect(y).toBeCloseTo(246 - (234 * path.total[l.key]) / most, 0);
        }
        // the divider stands between the 11th counted game and the 12th
        expect(chart.late).toBeCloseTo(26 + ((chart.right - 26) * 11.5) / 13, 1);
        const labels = chart.lines.map((l) => l.labelY).sort((a, b) => a - b);
        labels.slice(1).forEach((y, i) => expect(y - labels[i]).toBeGreaterThanOrEqual(15.9));
    });
    test('before a season has any Deserved Win % the other lines are drawn without it', async () => {
        const props = await prepareWinPath(at().astro) as any, read = (await retrieveForecast(2025))!;
        const ratings = blendedWeeks(read.weeks, read.before, read.names.map((t) => ({ id: String(t.team_id), name: t.pos_team!, conference: t.conference })));
        const path = winPath('61', read.games, ratings, [], NOW)!;
        expect(path.total).toEqual({ ...props.path.total, deserved: null });
        expect(path.counted).toBe(props.path.counted);
        expect(path.turned).toEqual([]);
        expect(winChart(path, true).lines.map((l) => l.key)).toEqual(['won', 'preseason', 'pregame']);
        const page = await html(PathPage, { ...props, path }, at().path);
        expect(shown(page)).toContain('No Deserved Win % is in for these games yet.');
        expect(page).not.toContain('Deserved</abbr>');
        whole(page);
    });
    test('a title game and its rematch in the same month with the same points are two games', async () => {
        const read = (await retrieveForecast(2025))!, title = read.games.find((g) => g.game_id === 401777351)!;
        const rematch = { ...title, game_id: 499999999, season_type_id: 3, week: 1, start_date: '2025-12-20T20:00:00.000Z', notes: 'College Football Playoff First Round' };
        const ids = (rows: typeof read.games) => winPath('61', rows, blendedWeeks(read.weeks, read.before, read.names.map((t) => ({ id: String(t.team_id), name: t.pos_team!, conference: t.conference }))), [], NOW)!.games.map((g) => g.gameId);
        expect(ids([...read.games, rematch])).toEqual([...ids(read.games).slice(0, -1), '499999999', '401769073']);
        // the same game under a second id is still one
        expect(ids([...read.games, { ...title, game_id: 499999998 }])).toEqual(ids(read.games));
    });
    test('a team without a season from 2005 on has no page to link', () => {
        expect(winPathSeasons({ seasons: [2003, 2004] })).toEqual([]);
        expect(winPathSeasons({ seasons: [2004, 2005, 2026, 2027] })).toEqual([2026, 2005]);
        expect(winPathSeasons({})).toEqual([]);
    });
    test('without Plus the deserved line, column and results are not in the page', async () => {
        const locked = { flagOverrides: { 'gop-plus': true, 'cfb-win-path': true } }, { astro, path, cache } = at(undefined, locked);
        const page = await html(PathPage, await prepareWinPath(astro), path, locked), text = shown(page);
        expect(page).toContain('id="win-path-plus"');
        expect(page).not.toContain('data-line="deserved"');
        expect(page).not.toContain('id="win-path-deserved"');
        expect(text).not.toContain('Deserved 8.6');
        const open = await html(PathPage, await prepareWinPath(at().astro), path);
        expect(shown(open)).toContain('Results that went clearly against how the game was played: beat Florida at 20%');
        expect(open).toContain('data-line="deserved"');
        // one divider, above the title game
        expect(open.match(/id="win-path-divider"/g)).toHaveLength(1);
        expect(open.indexOf('id="win-path-divider"')).toBeLessThan(open.indexOf('data-game="401777351"'));
        expect(open.indexOf('id="win-path-divider"')).toBeGreaterThan(open.indexOf('data-game="401752786"'));
        expect(open).toContain('id="win-path-late"');
        whole(page); whole(open);
        expect(held(cache)).toBe(true);
    });
    test('an unknown team is not found, a failed read is not held', async () => {
        expect(await prepareWinPath(request('/team/999999/wins', {}, { id: '999999' }).astro)).toEqual({ notFound: true });
        quiet(); feed.empty = ['paper_index_games'];
        const { astro, cache, path } = at();
        expect(await html(PathPage, await prepareWinPath(astro), path)).toContain('id="win-path-unavailable"');
        expect(held(cache)).toBe(false);
    });
});

describe('schedule strength', () => {
    test('every average, rank and opponent record agrees with the second calculation', async () => {
        const { board } = await prepareStrength(request('/schedule-strength?season=2025').astro);
        expect(board!.teams).toHaveLength(Object.keys(oracle.strength).length);
        for (const t of board!.teams) {
            const [games, fcs, net, rank, offense, offenseRank, defense, defenseRank, wins, losses, recordRank] = oracle.strength[t.id];
            expect([t.id, t.games, t.gamesLeft, t.fcs, t.played!.rank, t.offense!.rank, t.defense!.rank, t.record!.wins, t.record!.losses, t.record!.rank])
                .toEqual([t.id, games, 0, fcs, rank, offenseRank, defenseRank, wins, losses, recordRank]);
            expect([t.played!.value, t.offense!.value, t.defense!.value].map((v) => v.toFixed(8))).toEqual([net, offense, defense].map((v) => v.toFixed(8)));
        }
    });
    test('the games left are averaged on their own while the season is on', async () => {
        const read = (await retrieveForecast(2025))!;
        const games = read.games.map((g) => (Number(g.week) > 6 ? { ...g, completed: false, home_points: null, away_points: null } : g)) as any[];
        const board = scheduleStrength(games, read.weeks, read.names, Date.parse('2025-10-06T12:00:00Z'))!, uga = board.teams.find((t) => t.id === '61')!;
        const rating = new Map(read.weeks.filter((w) => w.through_week === board.week).map((w) => [Number(w.team_id), w.adj_net!]));
        const left = games.filter((g) => !g.completed && g.season_type_id === 2 && !/championship/i.test(g.notes ?? '') && [g.home_id, g.away_id].includes(61)).map((g) => rating.get(g.home_id === 61 ? g.away_id : g.home_id)).filter((v) => v !== undefined);
        expect(uga.gamesLeft).toBe(left.length);
        expect(uga.left!.value).toBeCloseTo(left.reduce((a, b) => a + b, 0) / left.length, 10);
        expect(board.over).toBe(false);
    });
    test('the page sorts by what the URL names, and a finished season has no column for games left', async () => {
        const path = '/schedule-strength?season=2025&sort=left', { astro, cache } = request(path), props = await prepareStrength(astro);
        expect(props.sort).toBe('played');
        const page = await html(StrengthPage, props, path);
        expect(page.match(/<tr data-team=/g)).toHaveLength(136);
        expect(page).not.toMatch(/<th[^>]*>\s*<a[^>]*sort=left/);
        whole(page);
        expect(held(cache)).toBe(true);
        const byRecord = await prepareStrength(request('/schedule-strength?season=2025&sort=record&dir=asc').astro);
        expect(byRecord.board!.teams.map((t) => t.record!.rank)).toEqual(Object.values(oracle.strength).map((s) => s[10]).sort((a, b) => b - a));
        const byOffense = await prepareStrength(request('/schedule-strength?season=2025&sort=offense').astro), faced = byOffense.board!.teams.map((t) => t.offense!);
        expect(faced[0].rank).toBe(1);
        // the first column is the sorted column's own rank, still among every team with a conference picked (ACC-2026-0684)
        for (const query of ['', '&sort=defense', '&sort=record&dir=asc', '&sort=offense&conference=SEC']) {
            const at = `/schedule-strength?season=2025${query}`, view = await prepareStrength(request(at).astro);
            const first = [...(await html(StrengthPage, view, at)).matchAll(/<tr data-team="(\d+)"[^>]*>\s*<td[^>]*>(\d+)<\/td>/g)].map((m) => [m[1], Number(m[2])]);
            expect(first).toEqual(view.board!.teams.map((t) => [t.id, t[view.sort]!.rank]));
            expect(first.length).toBe(query.includes('SEC') ? 16 : 136);
        }
        // the hardest schedule for an offense met the defenses that allow the least
        faced.slice(1).forEach((f, i) => expect(f.value).toBeGreaterThanOrEqual(faced[i].value - 1e-9));
    });
});

describe('roster continuity', () => {
    test.each(['2015', '2025'])('every team of %s agrees with the second calculation', async (season) => {
        const { teams } = await prepareContinuity(request(`/continuity?season=${season}`).astro);
        expect(teams).toHaveLength(Object.keys(oracle.continuity[season]).length);
        for (const t of teams!) {
            const [worth, rank, of, change] = oracle.continuity[season][t.id];
            expect([t.id, t.rank, t.of, t.change === null]).toEqual([t.id, rank, of, change === null]);
            expect(t.worth).toBeCloseTo(worth, 8);
            if (change !== null) expect(t.change).toBeCloseTo(change, 8);
        }
        expect([teams![0].score, teams!.at(-1)!.score]).toEqual([100, 1]);
    });
    test('the page: one team by season, the record of the test, every team', async () => {
        const path = '/continuity?season=2025&team=61&sort=offense', { astro, cache } = request(path), props = await prepareContinuity(astro);
        expect(props.history!.map((t) => t.season)).toEqual([2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015]);
        const page = await html(ContinuityPage, props, path);
        expect(page).toContain('id="continuity-history"');
        expect(page.match(/<tr data-team=/g)).toHaveLength(136);
        expect(shown(page)).toContain('better in 11 of 12 seasons, each scored on the other 11, but only by 4%.');
        expect(shown(page)).toContain("A little. We took every FBS team from 2015 to 2026 that had a rating the season before");
        const worth = shown(page.slice(page.indexOf('id="continuity-worth"'), page.indexOf('</table>', page.indexOf('id="continuity-worth"'))));
        expect(worth).toContain('Group, by Continuity Points a Game vs. Predicted Did Better Than Predicted Most continuity +1.9 63%');
        expect(worth).toContain('Least continuity -2.8 31%');
        whole(page);
        expect(held(cache)).toBe(true);
        expect(props.teams!.map((t) => t.offense)).toEqual(props.teams!.map((t) => t.offense).sort((a, b) => b - a));
    });
    test('a table that answers empty is an outage', async () => {
        quiet(); feed.empty = ['team_portal'];
        const { astro, cache } = request('/continuity');
        expect(await html(ContinuityPage, await prepareContinuity(astro), '/continuity')).toContain('id="continuity-unavailable"');
        expect(held(cache)).toBe(false);
    });
});

describe('two conferences', () => {
    const rows = () => DATA.team_summaries.filter((r) => r.season === 2025) as any[];
    test.each([['sec', 'SEC', 'Big Ten'], ['pac-12', 'Pac-12', 'Big Ten']])('%s: depth and every meeting agree, under the old name too', async (_slug, a, b) => {
        const compare = (await prepareConferenceCompare(rows(), 2025, a, b))!;
        for (const [i, name] of [a, b].entries()) {
            const [median, top12, top25, [wins, losses]] = oracle.conferences[name];
            expect(compare.sides[i]).toMatchObject({ top12, top25, others: { wins, losses } });
            expect(compare.sides[i].median).toBeCloseTo(median, 8);
        }
        const [all, by] = oracle.meetings[`${a}:${b}`];
        expect(compare.meetings).toEqual({ wins: all[0], losses: all[1] });
        for (const [season, [wins, losses]] of Object.entries(by)) expect(compare.seasons.find((s) => s.season === Number(season))).toEqual({ season: Number(season), wins, losses });
    });
    test('the section says who leads; a failed read says so', async () => {
        const compare = await prepareConferenceCompare(rows(), 2025, 'SEC', 'Big Ten');
        const page = await html(ComparePart, { season: 2025, conference: 'SEC', vs: 'Big Ten', compare }, '/conference/sec');
        expect(shown(page)).toContain('SEC teams lead 58-46 in the 104 games between the two since 2004.');
        expect(shown(page)).toContain('Against Each Other 3-4 4-3');
        whole(page);
        quiet(); feed.fail = ['schedule'];
        expect(await prepareConferenceCompare(rows(), 2025, 'SEC', 'Big Ten')).toBeNull();
        expect(await html(ComparePart, { season: 2025, conference: 'SEC', vs: 'Big Ten', compare: null }, '/conference/sec')).toContain('id="conference-compare-unavailable"');
    });
});

describe('the movers strip', () => {
    test('the four largest changes each way that week, and nothing when the read fails', async () => {
        const net = (week: number) => new Map(DATA.ratings_weekly.filter((r) => r.season === 2025 && r.through_week === week).map((r) => [r.team_id, r.adj_net as number]));
        const [was, is] = [net(7), net(8)], order = [...is.keys()].filter((t) => was.has(t)).sort((a, b) => (is.get(b)! - was.get(b)!) - (is.get(a)! - was.get(a)!));
        const page = await html(MoversStrip, { season: 2025, week: 8 }, '/year/2025/type/2/week/8');
        expect([...page.matchAll(/data-mover="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([...order.slice(0, 4), ...order.slice(-4).reverse()]);
        expect(shown(page)).toContain('Texas Tech -0.106 still #1');
        expect(shown(page)).toContain("Biggest rating changes, week 8 Change in opponent-adjusted net EPA a play since the week before, not in rank.");
        expect([...page.matchAll(/<h3[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['Rating up', 'Rating down']);
        const change = (t: number) => { const v = is.get(t)! - was.get(t)!; return `${v > 0 ? '+' : ''}${v.toFixed(3)}`; };
        const cards = [...page.matchAll(/data-mover="(\d+)"[\s\S]*?<span class="numeral">([^<]+)</g)].map((m) => [Number(m[1]), m[2]]);
        expect(cards).toEqual([...order.slice(0, 4), ...order.slice(-4).reverse()].map((t) => [t, change(t)]));
        whole(page);
        expect(await html(MoversStrip, { season: 2025, week: 40 }, '/')).not.toContain('week-movers');
        quiet(); feed.fail = ['ratings_weekly'];
        expect(await html(MoversStrip, { season: 2025, week: 8 }, '/')).not.toContain('week-movers');
    });
});

describe('field matchup', () => {
    test('eleven a side, the most-started at each position, with both teams\' ranks', async () => {
        const path = '/field-matchup?team=61&opponent=84&season=2025', { astro, cache } = request(path), props = await prepareField(astro), [uga, iu] = props.sides!;
        const starts = new Map<string, number>();
        for (const r of DATA.game_rosters) starts.set(String(r.athlete_id), (starts.get(String(r.athlete_id)) ?? 0) + 1);
        for (const side of [uga, iu]) {
            expect(side.offense.flatMap((s) => s.players)).toHaveLength(11);
            expect(side.defense.flatMap((s) => s.players)).toHaveLength(11);
            expect(side.offense.map((s) => [s.key, s.players.length])).toEqual([['WR', 3], ['TE', 1], ['OL', 5], ['QB', 1], ['RB', 1]]);
            expect(side.defense.map((s) => [s.key, s.players.length])).toEqual([['DB', 4], ['LB', 3], ['DL', 4]]);
            for (const spot of [...side.offense, ...side.defense]) for (const p of spot.players) {
                expect(p.starts).toBe(starts.get(p.id) ?? 0);
                expect(GROUPS.find((g) => g.key === spot.key)!.positions).toContain(DATA.rosters.find((r) => r.season === 2025 && String(r.athlete_id) === p.id)!.position_abbreviation);
            }
        }
        // each defense stands across from the other offense
        const on = (id: string) => DATA.rosters.filter((r) => r.season === 2025 && String(r.athlete_id) === id).map((r) => r.team_id);
        expect(uga.offense.flatMap((s) => s.players).every((p) => on(p.id).includes(61))).toBe(true);
        expect(uga.defense.flatMap((s) => s.players).every((p) => on(p.id).includes(84))).toBe(true);
        const rank = (side: typeof uga, key: string) => side.offense.find((s) => s.key === key)!.rank!;
        const ground = uga.edges.find((e) => e.label === 'On the ground')!, front = uga.defense.find((s) => s.key === 'DL')!.rank!;
        expect(ground.offense.rank).toBe(Math.round((rank(uga, 'OL') + rank(uga, 'RB')) / 2));
        expect(ground.edge).toBe(front - ground.offense.rank);
        const page = await html(FieldPage, props, path);
        expect(shown(page)).toContain('F. Mendoza');
        expect(page).not.toContain('No starters on record');
        whole(page);
        expect(held(cache)).toBe(true);
    });
    test('a team cannot play itself, and a season without starters is an outage once it is over', async () => {
        expect((await prepareField(request('/field-matchup?team=84&opponent=84&season=2025').astro)).pair).toEqual(['84', '61']);
        quiet(); feed.empty = ['game_rosters'];
        const { astro, cache } = request('/field-matchup?season=2025');
        expect((await prepareField(astro)).sides).toBeNull();
        expect(held(cache)).toBe(false);
    });
    test('names shorten to an initial, and initials stay', () => {
        expect(['Marvin Harrison Jr.', 'KJ Bolden', 'C.J. Allen', 'Prince'].map(initialed)).toEqual(['M. Harrison Jr.', 'KJ Bolden', 'C.J. Allen', 'Prince']);
    });
});

describe('one team\'s transfers', () => {
    const on = { flagOverrides: { 'cfb-transfer-players': true } }, path = '/transfers?season=2025&team=84';
    test('the board stays when only the names fail, and the page is not held', async () => {
        quiet(); feed.fail = ['team_info'];
        const { astro, cache } = request(path, on), props = await prepareTransferClasses(astro);
        expect(props.board).toBeTruthy();
        const page = await html(TransfersPage, props, path, on);
        expect(page).toContain('id="transfer-players-unavailable"');
        expect(page).not.toContain('id="transfer-players-plus"');
        // Astro takes the last word on the cache
        expect(cache.at(-1)?.maxAge ?? 0).toBe(0);
    });
    const line = (l: Row | null) => l && [l.touches, l.dropbacks, l.tackles];
    test('who came and who left, with both seasons, agree with the second calculation', async () => {
        const { players } = await prepareTransferClasses(request(path, on).astro), { into, out } = players!.picked!.moves!;
        for (const [list, want] of [[into, oracle.moves.into], [out, oracle.moves.out]] as const) {
            expect(list.map((m) => m.id).sort()).toEqual(Object.keys(want).sort());
            for (const m of list) {
                expect([m.id, [...m.teams].sort((a, b) => a - b), line(m.before), line(m.after)]).toEqual([m.id, ...want[m.id]]);
                expect(m.name).not.toBe('');
            }
        }
    });
    test('the page names them; without Plus it names nobody and reads no names', async () => {
        const page = await html(TransfersPage, await prepareTransferClasses(request(path, on).astro), path, on);
        expect(shown(page)).toMatch(/Fernando Mendoza QB California 367 dropbacks 385 dropbacks/);
        whole(page);
        feed.calls = [];
        const locked = { flagOverrides: { 'cfb-transfer-players': true, 'gop-plus': true } };
        const teaser = await html(TransfersPage, await prepareTransferClasses(request(path, locked).astro), path, locked);
        expect(teaser).toContain('id="classes-plus"');
        expect(teaser.match(/<tr/g)!.length).toBeLessThan(page.match(/<tr/g)!.length);
        expect(teaser).not.toContain('Mendoza');
        expect(feed.calls.some((c) => c.query.select?.includes('full_name'))).toBe(false);
    });
    test('with the flag off the page is as it was', async () => {
        const off = { flagOverrides: { 'cfb-transfer-players': false } }, props = await prepareTransferClasses(request(path, off).astro);
        expect(props.players).toBeUndefined();
        expect(await html(TransfersPage, props, path, off)).not.toContain('transfer-players');
    });
    test('a line sums a player\'s rows for one team, and a school outside the FBS has none', () => {
        const none = { touches: [], dropbacks: [], tackles: [] }, was = { ...none, touches: [{ player: 1, team: 5, value: 3 }, { player: 1, team: 5, value: 4 }] };
        expect(usageLines(was).get('1:5')).toEqual({ touches: 7, dropbacks: 0, tackles: 0 });
        const row = (athlete_id: number, team_id: number) => ({ athlete_id, team_id });
        const moves = transferMoves(9, { before: [row(1, 5), row(2, 6)], now: [row(1, 9), row(2, 9)] }, [], { before: was, now: none }, { before: new Set([5]), now: new Set([9]) });
        expect(moves.into.map((m) => [m.id, m.before?.touches ?? null, m.after!.touches])).toEqual([['1', 7, 0], ['2', null, 0]]);
    });
});

describe('once Plus opened, a reader without it', () => {
    /** The whole page at `path`, and the free one at `asked`. */
    const both = async (Page: unknown, prepare: (astro: any) => Promise<any>, path: string, asked = path) => {
        const free = request(asked, PLUS_OPEN), props = await prepare(free.astro);
        expect(held(free.cache)).toBe(true);
        return { props, whole: await html(Page, await prepare(request(path).astro), path), free: await html(Page, props, asked) };
    };
    test('win totals: every team\'s projection, no range, no pick-a-number odds and no biggest game', async () => {
        const { props, whole, free } = await both(TotalsPage, prepareWinTotals, '/win-totals?season=2025&week=6', '/win-totals?season=2025&week=6&wins=9');
        checkFreePart(free, whole, 'totals-plus');
        expect(tableRows(free, 'totals-table')).toHaveLength(tableRows(whole, 'totals-table').length);
        expect(props.wins).toBe(8);
        for (const t of props.board.teams) expect([t.range, t.chance, t.key]).toEqual([null, null, null]);
        expect(shown(whole)).toMatch(/9\.2 8 to 11/);
        expect(free).not.toMatch(/8 to 11|id="totals-wins"/);
    });
    test('schedule strength: the overall rank and the opponents\' record for every team', async () => {
        const { props, whole, free } = await both(StrengthPage, prepareStrength, '/schedule-strength?season=2025', '/schedule-strength?season=2025&sort=defense');
        checkFreePart(free, whole, 'strength-plus');
        expect(props.sort).toBe('played');
        expect(tableRows(free, 'strength-table')).toHaveLength(136);
        for (const t of props.board.teams) expect([t.left, t.offense, t.defense]).toEqual([null, null, null]);
        expect(free).not.toMatch(/sort=(left|offense|defense)/);
        expect(whole).toMatch(/sort=offense/);
    });
    test('returning players: the first five teams by score, and no team by season', async () => {
        const { props, whole, free } = await both(ContinuityPage, prepareContinuity, '/continuity?season=2025', '/continuity?season=2025&team=61&sort=offense');
        checkFreePart(free, whole, 'continuity-plus', 'continuity-table');
        expect(props.history).toBeNull();
        expect(free).not.toContain('id="continuity-history"');
    });
    test('starters across from each other: where each group ranks, and no player', async () => {
        const { props, whole, free } = await both(FieldPage, prepareField, '/field-matchup?team=61&opponent=84&season=2025');
        checkFreePart(free, whole, 'field-plus');
        expect(whole).toContain('Mendoza');
        expect(free).not.toContain('Mendoza');
        for (const side of props.sides) {
            expect(side.edges).toEqual([]);
            expect([...side.offense, ...side.defense].flatMap((s: Row) => s.players)).toEqual([]);
            expect(side.offense.some((s: Row) => s.rank !== null)).toBe(true);
        }
    });
});
