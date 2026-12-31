// Best and worst games ('bball-team-range', ACC-2026-0539) and records against the spread ('bball-betting-record', ACC-2026-0523), on real seasons: the hub's
// 2024-25 NBA, WNBA 2025 and men's college schedules, and the Nets' 82 games of 2025-26 with their closing lines (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const raw = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url));
const gz = (f: string) => JSON.parse(gunzipSync(raw(f)).toString());
const SCHED = gz('hub-season-schedule.json.gz') as Record<string, any[]>;
const season = (k: string) => SCHED[k].map((g) => ({ ...g, id: g.game_id }));
const NETS = gz('team-season-nba-2026.json.gz'), CONTEXT = gz('schedule-context-nba-2026.json.gz');
const NETS_GAMES = [...NETS.home, ...NETS.away].map((g: any) => ({ ...g, game_date: g.date, season_type: 2 }));
const PRICED = (JSON.parse(raw('game-lines.json').toString()).game_lines as any[]);
const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
import { BET_MIN_GAMES, betGames, coachRuns, gamesByTeam, quantile, rankBets, RANGE_STATS, tallyPct, tallyText, teamBets, teamRange, type LineRow } from '../src/utils/bballTeamGames';
import { teamsThen } from '../src/basketball/seasonTeams';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

const [MARGIN, , ALLOWED] = RANGE_STATS;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { sdv.rows.mockReset(); });
const PAGES = { '/nba/teams/range': () => import('../src/pages/nba/teams/range.astro'), '/mbb/teams/range': () => import('../src/pages/mbb/teams/range.astro'), '/wbb/teams/range': () => import('../src/pages/wbb/teams/range.astro'), '/nba/teams/betting': () => import('../src/pages/nba/teams/betting.astro') };
const page = async (path: keyof typeof PAGES, query = '', flags = bballOnly('bball-team-range', 'bball-betting-record')) =>
    container.renderToResponse((await PAGES[path]()).default, { request: new Request(`https://gameonpaper.com${path}${query}`), locals: { preview: true, flagOverrides: flags } as any });

describe('a team\'s range of games', () => {
    const nba = gamesByTeam(season('nba:2025'), true);
    test('every NBA team\'s 82 regular-season games and none of the playoffs; the points add up both ways', () => {
        const full = [...nba.values()].filter((g) => g.length === 82);
        expect(full).toHaveLength(30);
        const sum = (f: (g: any) => number) => full.flat().reduce((n, g) => n + f(g), 0);
        expect(sum((g) => g.scored - g.allowed)).toBe(0);
        const wnba = [...gamesByTeam(season('wnba:2025'), true).values()].filter((g) => g.length > 10);
        expect(wnba.map((g) => g.length)).toEqual(Array(13).fill(44)); // Indiana and Minnesota's Cup final left out
        expect(gamesByTeam(season('nba:2025'), false).get('25')!.length).toBeGreaterThan(82); // Oklahoma City's title run
    });
    test('the worst and best are real games, the shares fall in order, and leaving out the ends moves only the ends', () => {
        for (const games of [...nba.values()].filter((g) => g.length === 82)) {
            const line = teamRange(games, MARGIN, false)!, v = line.values, margins = games.map((g) => g.scored - g.allowed);
            expect([v.worst, v.best]).toEqual([Math.min(...margins), Math.max(...margins)]);
            expect([v.worst, v.low, v.mid, v.high, v.best]).toEqual([v.worst, v.low, v.mid, v.high, v.best].sort((a, b) => a - b));
            const trimmed = teamRange(games, MARGIN, true)!;
            expect(trimmed.games).toBe(80);
            expect(trimmed.values.worst).toBe([...margins].sort((a, b) => a - b)[1]);
            expect(trimmed.values.mid).toBe(v.mid);
        }
    });
    test('points allowed runs the other way: the worst game is the most allowed', () => {
        const games = nba.get('25')!, v = teamRange(games, ALLOWED, false)!.values;
        expect(v.worst).toBe(Math.max(...games.map((g) => g.allowed)));
        expect(v.low).toBeGreaterThan(v.high);
        expect(v.gap).toBeCloseTo(v.low - v.high, 9);
    });
    test('a canceled or unfinished game is not a game, and four games are too few', () => {
        const g = season('nba:2025').find((x) => x.season_type === 2)!;
        expect(gamesByTeam([{ ...g, home_score: 0, away_score: 0 }, { ...g, status_type_completed: false }, { ...g, home_score: null }], true).size).toBe(0);
        expect(teamRange(nba.get('25')!.slice(0, 4), MARGIN, false)).toBeNull();
        expect(quantile([1, 2, 4], 0.75)).toBe(3);
    });
});

describe('records against the spread', () => {
    const games = gamesByTeam(NETS_GAMES, true).get('17')!, lines = new Map<string, LineRow>(CONTEXT.lines.map((l: any) => [String(l.game_id), { total_result: null, ...l }]));
    test('the producer\'s result is what the score and the spread say, for all 82 games', () => {
        const bets = teamBets(games, lines)!;
        const bySpread = games.map((g) => { const l = lines.get(g.id)!; return g.scored - g.allowed + (g.home ? 1 : -1) * l.spread_home_close!; });
        expect(bets.lined).toBe(82);
        expect(bets.ats.all).toEqual({ w: bySpread.filter((x) => x > 0).length, l: bySpread.filter((x) => x < 0).length, p: bySpread.filter((x) => x === 0).length });
        expect(bets.edge).toBeCloseTo(bySpread.reduce((a, b) => a + b, 0) / 82, 9);
    });
    test('home and away split every game; favorite and underdog all but the pick\'em ones', () => {
        const { ats } = teamBets(games, lines)!, n = (t: { w: number; l: number; p: number }) => t.w + t.l + t.p;
        expect(n(ats.home) + n(ats.away)).toBe(82);
        expect(n(ats.favorite) + n(ats.underdog)).toBe(82 - [...lines.values()].filter((l) => l.spread_home_close === 0).length);
        expect(n(ats.underdog)).toBeGreaterThan(n(ats.favorite)); // a 20-62 team
    });
    test('the total counts on its own, a game without a line counts for nothing', () => {
        const g = PRICED.find((l) => l.total_result === 'over' && l.ats_result), none = PRICED.find((l) => l.spread_home_close === null);
        const game = (id: unknown) => ({ id: String(id), date: '', home: true, opp: '', scored: 100, allowed: 90 });
        expect(teamBets([game(g.game_id), game(none.game_id)], new Map([g, none].map((l) => [String(l.game_id), l])))).toMatchObject({ lined: 1, totals: { w: 1, l: 0, p: 0 } });
        expect(teamBets([game(none.game_id)], new Map([[String(none.game_id), none]]))).toBeNull();
        expect([tallyText({ w: 3, l: 2, p: 1 }), tallyText({ w: 3, l: 2, p: 0 }), tallyPct({ w: 0, l: 0, p: 2 })]).toEqual(['3-2-1', '3-2', null]);
    });
    // the Nets' real games, cut into runs of a given length
    const run = (from: number, n: number) => ({ from, line: teamBets(games.slice(from, from + n), lines)! });
    test('few games in the sorted column come below the rest, in the same order: a 1-0 team does not lead', () => {
        const won = games.findIndex((_g, i) => teamBets(games.slice(i, i + 1), lines)!.ats.all.w === 1);
        const board = [run(won, 1), run(0, 9), run(0, 10), run(10, 20), run(30, 40)], { rows, ranked, floor } = rankBets(board, 'all');
        expect([floor, ranked, rows.length]).toEqual([BET_MIN_GAMES, 3, 5]);
        expect(rows.slice(0, 3).every((r) => r.line.lined >= 10)).toBe(true);
        expect(rows.slice(3).map((r) => r.line.lined)).toEqual([1, 9]);
        for (const part of [rows.slice(0, 3), rows.slice(3)]) expect(part.map((r) => tallyPct(r.line.ats.all)!)).toEqual(part.map((r) => tallyPct(r.line.ats.all)!).sort((a, b) => b - a));
        expect(rankBets(board, 'edge').rows.slice(3).map((r) => r.line.edge)).toEqual([run(won, 1).line.edge, run(0, 9).line.edge].sort((a, b) => b - a));
    });
    test('the floor counts the sorted column\'s games, and is half the most of any row while that is under ten', () => {
        const board = [run(0, 82), run(0, 12)], fav = board.map((r) => betGames(r.line, 'favorite'));
        const { floor, ranked } = rankBets(board, 'favorite');
        expect(floor).toBe(Math.min(10, Math.ceil(Math.max(...fav) / 2)));
        expect(ranked).toBe(fav.filter((n) => n >= floor).length);
        expect(betGames(board[1].line, 'home') + betGames(board[1].line, 'away')).toBe(12);
        expect(rankBets([run(0, 6), run(6, 3), run(9, 2)], 'all')).toMatchObject({ floor: 3, ranked: 2 });
        expect(rankBets([run(0, 1), run(1, 1)], 'all')).toMatchObject({ floor: 1, ranked: 2 }); // a season's first night
        expect(rankBets([], 'all')).toEqual({ rows: [], ranked: 0, floor: 0 });
    });
});

/** A team's row as text, cell by cell, the name left out. */
const cells = (html: string, team: number) => [...html.split(`data-team="${team}"`)[1].split('</tr>')[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());

describe('the pages', () => {
    test('range: 30 teams, the highest floor first, one read; the stat, the ends and the sort come from the address', async () => {
        sdv.rows.mockResolvedValue(season('nba:2025'));
        const html = await (await page('/nba/teams/range', '?season=2025')).text();
        expect(sdv.rows.mock.calls.map((c) => c[1])).toEqual(['schedule']);
        expect(html.match(/data-team="/g)).toHaveLength(30);
        const worst = [...html.matchAll(/data-team="[\s\S]*?href="\/nba\/game\/\d+" title="[^"]+">([+-]?\d+)</g)].map((m) => Number(m[1]));
        expect(worst).toEqual([...worst].sort((a, b) => b - a));
        // Oklahoma City's cells are its own games' (the fixture's, by hand: no helper of the page's)
        const okc = season('nba:2025').filter((g) => g.season_type === 2 && g.type_abbreviation === 'STD' && [g.home_id, g.away_id].includes(25)).map((g) => (g.home_id === 25 ? 1 : -1) * (g.home_score - g.away_score)).sort((a, b) => a - b);
        expect(cells(html, 1610612760).slice(0, 7)).toEqual([String(okc[0]), expect.any(String), `+${((okc[40] + okc[41]) / 2).toFixed(1)}`, expect.any(String), `+${okc[81]}`, expect.any(String), '82']);
        expect(sdv.rows.mock.calls[0][2].select.split(',')).toEqual(expect.arrayContaining(['season_type', 'type_abbreviation', 'status_type_completed']));
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined/);
        const allowed = await (await page('/nba/teams/range', '?season=2025&stat=allowed&trim=1&flags=coaches:on')).text();
        expect(allowed).toContain('>80</td>');
        expect(allowed).toMatch(/href="\/nba\/teams\/range\?season=2025&amp;stat=allowed&amp;trim=1&amp;sort=gap&amp;flags=/);
    });
    test('range, college: Division I teams, every game', async () => {
        sdv.rows.mockResolvedValue(season('mbb:2025'));
        const html = await (await page('/mbb/teams/range', '?season=2025')).text();
        expect(html.match(/data-team="/g)!.length).toBeGreaterThan(340);
        expect(html).toContain('no credit for the opponent');
    });
    test('women\'s college: a Division I program outside ESPN\'s core list has its row (Southern Indiana, 32 games)', async () => {
        sdv.rows.mockResolvedValue(season('wbb:2026'));
        const html = await (await page('/wbb/teams/range', '?season=2026')).text();
        expect(cells(html, 88)[6]).toBe('32');
    });
    test('betting: the Nets\' line; no lines is said, not shown as 0-0; a failed read is a 503', async () => {
        sdv.rows.mockImplementation(async (_s: unknown, table: string) => (table === 'schedule' ? NETS_GAMES : [...CONTEXT.lines]));
        const html = await (await page('/nba/teams/betting', '?season=2026')).text();
        const by = NETS_GAMES.map((g: any) => { const l = CONTEXT.lines.find((x: any) => x.game_id === g.id); return (g.home_id === 17 ? 1 : -1) * (g.home_score - g.away_score + l.spread_home_close); });
        const w = by.filter((x: number) => x > 0).length, l = by.filter((x: number) => x < 0).length, margin = by.reduce((a: number, b: number) => a + b, 0) / 82;
        expect(cells(html, 1610612751).slice(0, 4)).toEqual([`${w}-${l}-${82 - w - l}`, '82 of 82', `${((100 * w) / (w + l)).toFixed(1)}%`, margin.toFixed(1)]);
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined/);
        // its 29 opponents have two to four priced games each: shown below the divider, in every column's order
        for (const sort of ['', '&sort=edge', '&sort=underdog']) {
            const board = await (await page('/nba/teams/betting', `?season=2026${sort}`)).text(), [above, below] = board.split('data-few-lines');
            expect(above.match(/data-team="\d+"/g)).toEqual(['data-team="1610612751"']);
            expect(below.match(/data-team="/g)!.length).toBe(29);
            expect(below).toMatch(/Fewer than 10 games (with a line|as the underdog): shown, not ranked\./);
            expect(below).toMatch(/To be ranked, a team needs 10 games/);
        }
        sdv.rows.mockImplementation(async (_s: unknown, table: string) => (table === 'schedule' ? NETS_GAMES : []));
        expect(await (await page('/nba/teams/betting', '?season=2026')).text()).toContain('id="team-bets-empty"');
        sdv.rows.mockRejectedValue(new Error('503'));
        expect((await page('/nba/teams/betting')).status).toBe(503);
        expect((await page('/nba/teams/range')).status).toBe(503);
    });
    test('a coach has the games coached: the whole season, or the run with the wins the table counts', () => {
        const byTeam = gamesByTeam(season('nba:2025'), true), coaches = gz('bball-coaches-2025.json.gz').nba.seasons as any[];
        const runs = (espn: string, id: number) => coachRuns(byTeam.get(espn)!, coaches.filter((c) => c.team_id === id)).map((r) => [r.coach.coach, r.games.length, r.games[0].date.slice(0, 10), r.games.at(-1)!.date.slice(0, 10)]);
        // Memphis let Taylor Jenkins go on March 28, 2025: Tuomas Iisalo had the last nine games
        const memphis = runs('29', 1610612763);
        expect(memphis.map((r) => r.slice(0, 2))).toEqual([['Taylor Jenkins', 73], ['Tuomas Iisalo', 9]]);
        expect(memphis[0][3]! < '2025-03-29' && memphis[1][2]! >= '2025-03-29').toBe(true);
        expect(runs('24', 1610612759).map((r) => r.slice(0, 2))).toEqual([]); // San Antonio's first 77 and last 77 both hold Mitch Johnson's 32 wins
        expect(runs('1', 1610612737)).toHaveLength(1);
        const atlanta = byTeam.get('1')!, row = coaches.find((c) => c.team_id === 1610612737);
        // a count the wins fit nowhere, or at both ends, names nobody
        expect(coachRuns(atlanta, [{ ...row, games: 20, wins: 20 }])).toEqual([]);
        expect(coachRuns(atlanta.map((g) => ({ ...g, scored: 1, allowed: 0 })), [{ ...row, games: 20, wins: 20 }])).toEqual([]);
        // every other coach in the table that season has a run
        const espnOf = new Map(teamsThen('nba', 2025).map((t) => [t.team_id, String(t.espn_id)]));
        expect([...new Set(coaches.map((c) => c.team_id))].flatMap((id) => coachRuns(byTeam.get(espnOf.get(id)!)!, coaches.filter((c) => c.team_id === id)))).toHaveLength(coaches.length - 1);
    });
    test('betting by head coach: one read more, the coach beside the team', async () => {
        const wins = NETS_GAMES.filter((g: any) => (g.home_id === 17) === g.home_score > g.away_score).length;
        sdv.rows.mockImplementation(async (_s: unknown, table: string) => (table === 'schedule' ? NETS_GAMES : table === 'coach_seasons' ? [{ team_id: 1610612751, coach_id: 1, coach: 'Jordi Fernandez', games: 82, team_games: 82, wins }] : [...CONTEXT.lines]));
        const team = await (await page('/nba/teams/betting', '?season=2026')).text();
        expect(sdv.rows.mock.calls.map((c) => c[1])).not.toContain('coach_seasons');
        const html = await (await page('/nba/teams/betting', '?season=2026&by=coach')).text();
        expect(html).toContain('>Jordi Fernandez</td>');
        expect(html.match(/data-coach/g)).toHaveLength(1);
        expect(cells(html, 1610612751).slice(1)).toEqual(cells(team, 1610612751));
        sdv.rows.mockImplementation(async (_s: unknown, table: string) => (table === 'schedule' ? NETS_GAMES : table === 'coach_seasons' ? [] : [...CONTEXT.lines]));
        expect(await (await page('/nba/teams/betting', '?season=2026&by=coach')).text()).toContain('no head coach with games against the spread');
    });
    test('off: no page and no read', async () => {
        for (const p of ['/nba/teams/range', '/nba/teams/betting'] as const) await expect(page(p, '', bballOnly())).rejects.toThrow('/404'); // the container can't serve the rewrite target
        expect(sdv.rows).not.toHaveBeenCalled();
    });
});
