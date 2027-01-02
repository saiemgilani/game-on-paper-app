// The career chart ('bball-career-chart', ACC-2026-0518) on three real careers, 2003-04 to 2025-26 (fixtures/README.md: career-chart-nba.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/career-chart-nba.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { retrieveCareer, retrieveCareerGames, retrieveLeagueCareers } from '../src/resources/careerChart';
import { alignsFor, careerLine, careerPlot, careerStats, parseAlign, parseStat, seasonStats, ticks, type Align } from '../src/utils/careerChart';
import { absences, byGameNumber, type GameLine, gameLine, gameStats, type LogGame, parseGameStat, segments, stints, yearOf } from '../src/utils/careerGames';
import { aboveNormal, ageNorms } from '../src/utils/ageNorms';
import { closestCareers } from '../src/utils/closestCareers';
import { withoutRoot } from './helpers/astroRoot';

const LEBRON = '2544', CURRY = '201939', JOKIC = '203999', ALL = [LEBRON, CURRY, JOKIC];
const rowsOf = (t: { columns: string[]; rows: any[][] }): Record<string, any>[] => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
const LOG = rowsOf(F.log), TEAM_GAMES = rowsOf(F.teamGames), CURRENT = rowsOf(F.current), LEAGUE = { advanced: rowsOf(F.league.advanced), impact: rowsOf(F.league.impact) };
const TABLES: Record<string, any[]> = { player_stats_advanced: F.advanced, player_stats_base: F.base, player_impact: F.impact, player_game_logs: LOG, team_game_logs: TEAM_GAMES, current_impact: CURRENT, player_season_box_rates: F.mbb.rates, player_value: F.mbb.value };
/** the Data API over the fixture: its id and season filters, or the whole league when no id is asked for */
const answer = async (_s: unknown, table: string, q: Record<string, string>) => {
    const key = ['player_id', 'athlete_id', 'team_id'].find((k) => k in q);
    if (!key) return table === 'player_impact' ? LEAGUE.impact : LEAGUE.advanced;
    return TABLES[table].filter((r) => String(r[key]) === q[key] && (!q.season__gte || (r.season >= Number(q.season__gte) && r.season <= Number(q.season__lte))));
};
beforeEach(() => { sdv.from.mockReset().mockImplementation(answer); });
const gameLines = async (stat: string, align: 'game' | 'date', ids = ALL) => { const m = parseGameStat(stat, true); return Promise.all(ids.map(async (id) => gameLine(await retrieveCareerGames('nba', id, m), m, align))); };
const lines = async (stat: string, align: Align) => { const m = parseStat(stat, true); return Promise.all(ALL.map(async (id) => careerLine(await retrieveCareer('nba', id, m), m, align))); };

describe('the lines', () => {
    test('a season, an age and a year in the league each put the same seasons in order', async () => {
        const [season, age, year] = await Promise.all((['season', 'age', 'year'] as const).map((a) => lines('ts', a)));
        expect([season[0].points[0].x, age[0].points[0].x, year[0].points[0].x]).toEqual([2004, 19, 1]);
        for (const set of [season, age, year]) for (const [i, l] of set.entries()) {
            expect(l.points.map((p) => p.value)).toEqual(season[i].points.map((p) => p.value));
            for (let k = 1; k < l.points.length; k++) expect(l.points[k].x).toBeGreaterThan(l.points[k - 1].x);
        }
        // the advanced table alone when the stat is its own
        expect(new Set(sdv.from.mock.calls.map((c) => c[1]))).toEqual(new Set(['player_stats_advanced']));
    });
    test('Curry\'s five games of 2019-20 are left off and counted, and his later years keep their number', async () => {
        const curry = (await lines('pts', 'year'))[1];
        expect(curry.short).toBe(1);
        expect(curry.points.some((p) => p.season === 2020)).toBe(false);
        expect(curry.points.find((p) => p.season === 2021)!.x).toBe(12);
        const raw = F.base.find((r: any) => r.player_id === 201939 && r.season === 2021);
        expect(curry.points.find((p) => p.season === 2021)!.value).toBeCloseTo((36 * raw.pts) / raw.min, 9);
    });
    test('impact beyond BPM is offered only to a viewer who has it; anything unknown is BPM by season', () => {
        expect(careerStats(false).map((m) => m.key)).not.toContain('rapm');
        expect(parseStat('rapm', false).key).toBe('bpm');
        expect(parseStat('rapm', true).key).toBe('rapm');
        expect(parseStat('nope', true).key).toBe('bpm');
        expect(parseAlign('nope')).toBe('season');
    });
});

describe('by career game and by date', () => {
    test('a point is the last 25 games, from the 25th on', async () => {
        const [pts, ts] = await Promise.all(['pts', 'ts'].map((k) => gameLines(k, 'game')));
        expect(pts.map((l) => [l.games, l.points[0].x, l.points.at(-1)!.x])).toEqual([[1622, 25, 1622], [1069, 25, 1069], [810, 25, 810]]);
        // the oracle summed Jokić's last 25 box scores on its own (fixtures/README.md)
        expect(pts[2].points.at(-1)!.value).toBeCloseTo(F.oracle.jokic.pts36, 9);
        expect(ts[2].points.at(-1)!.value).toBeCloseTo(F.oracle.jokic.ts, 9);
    });
    test('the games missed are the team\'s less his own', async () => {
        const all = await gameLines('pts', 'date');
        for (const l of all) expect(l.missed).toBe(F.oracle.missed[l.id]);
        const lebron = all[0];
        // 2020-21: the ankle injury, 20 games in a row from March 21
        expect(lebron.absences.find((a) => a.from === '2021-03-21')).toMatchObject({ games: 20 });
        expect(lebron.absences.every((a) => a.from <= a.to && a.games > 0)).toBe(true);
    });
    test('by date the line breaks each summer, by career game it runs on', async () => {
        const [date] = await gameLines('pts', 'date', [JOKIC]), [game] = await gameLines('pts', 'game', [JOKIC]);
        expect(segments(date.points, 'date')).toHaveLength(new Set(date.points.map((p) => p.season)).size);
        expect(segments(game.points, 'game')).toHaveLength(1);
        expect(yearOf('2024-01-01')).toBe(2024);
        expect(yearOf('2024-07-02')).toBeCloseTo(2024.5, 2);
        expect(byGameNumber(game, 800)!.game).toBe(800);
        expect(byGameNumber(game, 900)).toBeUndefined();
    });
    test('Current impact sits on its own dates, one point a career game', async () => {
        const [game] = await gameLines('now', 'game', [CURRY]), [date] = await gameLines('now', 'date', [CURRY]);
        const own = CURRENT.filter((r) => String(r.player_id) === CURRY);
        expect(date.points).toHaveLength(own.length);
        expect(date.points.at(-1)!.value).toBe(own.at(-1)!.current_impact);
        for (let k = 1; k < game.points.length; k++) expect(game.points[k].x).toBeGreaterThan(game.points[k - 1].x);
        expect(gameStats(false).some((m) => m.key === 'now')).toBe(false);
        expect(parseGameStat('now', false).key).toBe('pts');
        expect(parseGameStat('bpm', true).key).toBe('pts');
    });
    test('a traded player\'s old team counts until he left it, his new one from his first game', () => {
        // LeBron's 2018-19 log with its first 20 games moved to Cleveland: the split a trade makes
        const log = LOG.filter((r) => String(r.player_id) === LEBRON && r.season === 2019).map((r, i): LogGame => ({ season: 2019, team: i < 20 ? 1610612739 : 1610612747, id: String(r.game_id), date: String(r.game_date), totals: {} as LogGame['totals'] }));
        expect(stints(log)).toEqual([{ team: 1610612739, season: 2019, from: null, to: log[19].date }, { team: 1610612747, season: 2019, from: log[20].date, to: null }]);
        const lakers = TEAM_GAMES.filter((g) => g.team_id === 1610612747 && g.season === 2019).map((g) => ({ season: 2019, id: String(g.game_id), date: String(g.game_date) }));
        expect(absences(log, new Map([[1610612747, lakers]])).reduce((n, a) => n + a.games, 0)).toBe(27);
    });
});

describe('the closest careers', () => {
    test('the same five the oracle finds, in its order', async () => {
        const league = await retrieveLeagueCareers('nba'), got = closestCareers('1629029', league.advanced, league.impact, 1997), want = F.oracle.closest;
        expect(got.seasons).toBe(want.seasons);
        expect(got.self.bpm).toBeCloseTo(want.bpm, 9);
        expect(got.list!.map((c) => c.id)).toEqual(want.list.map((c: any) => c.id));
        for (const [i, c] of got.list!.entries()) for (const k of ['bpm', 'mpg', 'gap'] as const) expect(c[k]).toBeCloseTo(want.list[i][k], 9);
    });
    test('nobody has lasted as long as LeBron, and a career under way in the first season has no start', () => {
        expect(closestCareers(LEBRON, LEAGUE.advanced, LEAGUE.impact, 1997).list).toEqual([]);
        const kobe = String(LEAGUE.impact.find((r) => r.player_name === 'Kobe Bryant')!.player_id);
        expect(closestCareers(kobe, LEAGUE.advanced, LEAGUE.impact, 1997).list).toBeNull();
    });
});

describe('college', () => {
    test('a career by season or year, from its own tables', async () => {
        const bpm = parseStat('bpm', false, true), usg = parseStat('usg', false, true);
        const [edey, dickinson] = await Promise.all(['4600663', '4432180'].map(async (id) => careerLine(await retrieveCareer('mbb', id, bpm), bpm, 'year')));
        expect(edey.points.map((p) => [p.x, Number(p.value.toFixed(1))])).toEqual([[1, 8.8], [2, 11], [3, 12.2], [4, 13]]);
        expect(dickinson.points).toHaveLength(5);
        const use = careerLine(await retrieveCareer('mbb', '4600663', usg), usg, 'season');
        expect(use.points[1]).toMatchObject({ x: 2022, minutes: 703 });
        expect(use.points[1].value).toBeCloseTo(0.3445, 4);
        expect(alignsFor(true)).toEqual(['season', 'year']);
        expect(parseAlign('date', true)).toBe('season');
        expect(seasonStats(true, true).some((m) => m.key === 'rapm')).toBe(false);
    });
});

describe('the drawing', () => {
    test('every point is inside the frame, and the ticks are round', async () => {
        const all = await lines('bpm', 'age');
        const plot = careerPlot(all)!;
        for (const p of all.flatMap((l) => l.points)) {
            expect(plot.x(p.x)).toBeGreaterThanOrEqual(plot.box.left); expect(plot.x(p.x)).toBeLessThanOrEqual(plot.box.right);
            expect(plot.y(p.value)).toBeGreaterThan(plot.box.top); expect(plot.y(p.value)).toBeLessThan(plot.box.bottom);
        }
        expect(ticks(-2.3, 14.2, 5)).toEqual([0, 5, 10]);
        expect(ticks(0.48, 0.71, 5)).toEqual([0.5, 0.55, 0.6, 0.65, 0.7]);
        expect(careerPlot([{ points: [] }])).toBeNull();
    });
    test('a line and a name for each, the numbers in a table, and a failed read says so', async () => {
        const container = await AstroContainer.create();
        const { default: CareerChart } = await import('../src/components/nba/CareerChart.astro');
        const names = new Map([[LEBRON, 'LeBron James'], [CURRY, 'Stephen Curry'], [JOKIC, 'Nikola Jokić']]);
        const props = { names, league: 'nba', href: '/nba/players/compare?ids=1', add: (id: string) => `/nba/players/compare?ids=1,${id}` };
        const by = { aligns: alignsFor(false), lines: [], games: [] as GameLine[] };
        const html = await container.renderToString(CareerChart, { props: { ...props, data: { ...by, metric: parseStat('bpm', true), align: 'age', stats: careerStats(true), lines: await lines('bpm', 'age') } } as any });
        expect(html.match(/data-career="/g)).toHaveLength(3);
        const key = html.slice(html.indexOf('id="career-legend"'), html.indexOf('</ul>'));
        for (const n of names.values()) expect(key).toContain(n);
        expect(html).toContain('1 shorter one is left off');
        expect(html).toMatch(/href=|value="\/nba\/players\/compare\?ids=1&amp;career=ts&amp;by=age#career-chart"/);
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined/);
        expect(html).not.toContain('data-missed');
        for (const align of ['game', 'date'] as const) {
            const games = await container.renderToString(CareerChart, { props: { ...props, data: { ...by, metric: parseGameStat('pts', true), align, stats: gameStats(true), games: await gameLines('pts', align) } } as any });
            expect(games.match(/data-missed="/g)).toHaveLength(3);
            expect(games).toContain(`${F.oracle.missed[LEBRON]}</td>`);
            expect(games).toContain('Average of the last 25 regular-season games.');
            expect(withoutRoot(games)).not.toMatch(/NaN|undefined/);
        }
        const luka = { ...closestCareers('1629029', LEAGUE.advanced, LEAGUE.impact, 1997), id: CURRY };
        const list = await container.renderToString(CareerChart, { props: { ...props, data: { ...by, metric: parseStat('bpm', true), align: 'age', stats: careerStats(true), lines: await lines('bpm', 'age'), near: luka } } as any });
        const alone = await container.renderToString(CareerChart, { props: { ...props, data: { ...by, metric: parseStat('bpm', true), align: 'age', stats: careerStats(true), lines: await lines('bpm', 'age'), near: { ...closestCareers(LEBRON, LEAGUE.advanced, LEAGUE.impact, 1997) } } } as any });
        expect(alone).toContain('Nobody who came in at about the same age has played this long.');
        expect(list.match(/data-closest="/g)).toHaveLength(5);
        // LeBron is compared already, so four of the five can be added
        expect(list.match(/>Add<\/a>/g)).toHaveLength(4);
        expect(await container.renderToString(CareerChart, { props: { ...props, data: null } as any })).toContain('temporarily unavailable');
        const locked = await container.renderToString(CareerChart, { props: { ...props, data: 'locked' } as any });
        expect(locked).toContain('id="career-chart-plus"');
        expect(locked).not.toMatch(/temporarily unavailable|<select|<polyline/);
    });
});

describe('career arcs: the normal value at each age (bball-career-arcs)', () => {
    /** quartiles worked out here from the league's rows, as numpy's default does */
    const quantile = (v: number[], q: number) => { const s = [...v].sort((a, b) => a - b), at = (s.length - 1) * q, low = Math.floor(at); return s[low] + (s[Math.min(low + 1, s.length - 1)] - s[low]) * (at - low); };
    const draw = async (over: Record<string, unknown>) => {
        const { default: CareerChart } = await import('../src/components/nba/CareerChart.astro');
        return (await AstroContainer.create()).renderToString(CareerChart, { props: {
            names: new Map([[LEBRON, 'LeBron James'], [CURRY, 'Stephen Curry'], [JOKIC, 'Nikola Jokić']]), league: 'nba', href: '/nba/players/compare?ids=1', add: null,
            data: { aligns: alignsFor(false), games: [], metric: parseStat('bpm', true), align: 'age', stats: careerStats(true), lines: await lines('bpm', 'age'), ...over } } as any });
    };
    test('the file is the league\'s own seasons: counts, quartiles and medians of BPM at every age', async () => {
        // every season of 250 minutes or more by the season TOTALS table, not the per-game one the file is built from (fixtures/README.md)
        const byAge = new Map(Object.entries(JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/nba-bpm-by-age.json.gz', import.meta.url))).toString()) as Record<string, number[]>).map(([age, v]) => [Number(age), v]));
        const { ages, least } = (await ageNorms('bpm', [{ id: 'x', short: 0, points: [18, 45].map((x) => ({ x, value: 0, season: 2000, age: x, minutes: 1000 })) }]))!;
        expect(ages.map((a) => a.age)).toEqual([...byAge].filter(([, v]) => v.length >= least).map(([a]) => a).sort((a, b) => a - b));
        for (const a of ages) {
            const v = byAge.get(a.age)!;
            expect(Math.abs(a.n - v.length), `age ${a.age}`).toBeLessThanOrEqual(2);
            // rounding at the 250-minute line moves a season or two; the largest quartile difference seen was 0.063
            for (const [k, q] of [['low', 0.25], ['mid', 0.5], ['high', 0.75]] as const) expect(Math.abs(a[k] - quantile(v, q)), `age ${a.age} ${k}`).toBeLessThan(0.07);
        }
    });
    test('the band spans the ages drawn, stops where too few play on, and counts the seasons above it', async () => {
        const all = await lines('bpm', 'age'), norms = (await ageNorms('bpm', all))!;
        expect(norms.ages[0].age).toBe(19);
        expect(norms.ages.at(-1)!.age).toBe(39);
        const html = await draw({ norms });
        expect(html).toContain('id="career-normal"');
        // LeBron's seasons at 40 and 41 are drawn, with no normal value beside them
        expect(all[0].points.at(-1)!.x).toBeGreaterThan(39);
        expect(html).toMatch(/data-normal="40"[^>]*>—</);
        const lebron = aboveNormal(all[0], norms.ages);
        expect(lebron.of).toBe(all[0].points.filter((p) => p.x <= 39).length);
        expect(lebron.above).toBe(all[0].points.filter((p) => p.x <= 39 && p.value > norms.ages.find((a) => a.age === p.x)!.mid).length);
        expect(html).toContain(`LeBron James: ${lebron.above} of ${lebron.of} seasons above normal`);
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined/);
    });
    test('by season it links to the same chart by age; without the flag there is no trace', async () => {
        const season = await draw({ align: 'season', lines: await lines('bpm', 'season'), norms: null });
        expect(season).toContain('career=bpm&amp;by=age#career-chart" id="career-to-age"');
        expect(season).not.toContain('career-normal');
        expect(await ageNorms('ts', await lines('ts', 'age'))).toBeNull();
        expect(await draw({})).not.toMatch(/career-arcs|career-normal|data-normal|career-to-age/);
    });
});
