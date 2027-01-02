// The season wall ('bball-season-wall', ACC-2026-0715) and a group over it ('bball-wall-group', ACC-2026-0716) on the real 2025-26 schedule, Boston's stretches on the
// floor and its lineups (fixtures/README.md: season-wall-2026.json.gz, rotation-stints-2026.json.gz, lineup-finder.json.gz), and the saved margins the page ships with.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const gz = (f: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))).toString());
const WALL = gz('season-wall-2026.json.gz'), STINTS = gz('rotation-stints-2026.json.gz').nba, FINDER = gz('lineup-finder.json.gz').nba;
const SPANS = JSON.parse(readFileSync(new URL('./fixtures/lineup-finder-spans.json', import.meta.url)).toString());
const sdv = vi.hoisted(() => ({ rows: vi.fn(), players: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => sdv.players(...a) }));
import { retrieveMargins } from '../src/resources/seasonWall';
import { SDVRequestError } from '../src/resources/sdv';
import { averageRow, groupSides, groupWall, groupWallHref, periodEnds, shade, wallGames, wallPaths } from '../src/utils/seasonWall';
import { finderBoard, gamesLeft, NO_FILTERS } from '../src/utils/lineupFinder';
import { initSeasonWall, readCell } from '../src/utils/seasonWallRead';
import { scheduleRows } from '../src/utils/teamSeason';
import LineupsTab from '../src/components/nba/LineupsTab.astro';
import { playerNames, unitLabels } from '../src/utils/lineups';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

const NBA = { periods: 4, periodMinutes: 12 }, BOS = 2, TATUM = '1628369', BROWN = '1627759', WHITE = '1628401';
const scheduleOf = (id: number, league: 'nba' | 'wnba' = 'nba') => scheduleRows(WALL[league].filter((g: any) => g.home_id === id || g.away_id === id), [], id);
const boston = async () => wallGames(scheduleOf(BOS), await retrieveMargins('nba', 2026, BOS), BOS);
const stints = STINTS.filter((s: any) => s.game_id[2] === '2'), used = FINDER.rows.filter((r: any) => r.game_id[2] === '2');
const espnOf = new Map<string, string>(WALL.crosswalk.map((c: any) => [c.nba_game_id, c.espn_game_id]));

const answer = async (_src: unknown, table: string, query: Record<string, string>) => {
    const side = (rows: any[], h: string, a: string) => rows.filter((r) => (!query[h] || String(r[h]) === query[h]) && (!query[a] || String(r[a]) === query[a]));
    if (table === 'schedule') return side(_src && (_src as any).schema === 'wnba' ? WALL.wnba : WALL.nba, 'home_id', 'away_id');
    if (table === 'schedule_crosswalk') return side(WALL.crosswalk, 'home_espn_team_id', 'away_espn_team_id');
    if (table === 'game_stints') return STINTS;
    if (table === 'game_lineups_used') return FINDER.rows;
    if (table === 'team_strength') return FINDER.strength;
    if (table === 'shot_player_games') return FINDER.games;
    if (table === 'player_on_off') return SPANS;
    throw new SDVRequestError(404, table, 'no such table');
};
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { sdv.players.mockReset().mockResolvedValue(FINDER.players); sdv.rows.mockReset().mockImplementation(answer); });
const PAGES = { nba: () => import('../src/pages/nba/teams/wall.astro'), wnba: () => import('../src/pages/wnba/teams/wall.astro'), mbb: () => import('../src/pages/mbb/teams/wall.astro'), wbb: () => import('../src/pages/wbb/teams/wall.astro') };
const page = async (l: keyof typeof PAGES, query = '', flags: Record<string, boolean> = bballOnly('bball-season-wall', 'bball-wall-group'), more = {}) =>
    container.renderToResponse((await PAGES[l]()).default, { request: new Request(`https://gameonpaper.com/${l}/teams/wall${query}`), locals: { preview: true, flagOverrides: flags, ...more } as any });

test.each(['nba', 'wnba'] as const)('%s: the last minute of every game is its final score, for both teams', async (league) => {
    const margins = await retrieveMargins(league, 2026, null);
    const ids = [...new Set<number>(margins.flatMap((m) => [Number(m.home_team_id), Number(m.away_team_id)]))];
    expect(ids).toHaveLength(league === 'nba' ? 30 : 15);
    let games = 0, undrawn = 0;
    for (const id of ids) for (const g of wallGames(scheduleOf(id, league), margins, id)) {
        games++;
        if (!g.cells) { undrawn++; continue; }
        expect(g.off).toBe(false);
        expect(g.cells.at(-1)).toBe(g.us - g.them);
        expect(g.cells.length).toBeGreaterThanOrEqual(league === 'nba' ? 48 : 40);
    }
    // each game is on two walls: one NBA game has no plays, and another's stop well short of its final score
    expect([games, undrawn]).toEqual(league === 'nba' ? [2462, 4] : [662, 0]);
});
test('a game is the same on both teams\' walls, with the signs turned round', async () => {
    const all = await retrieveMargins('nba', 2026, null), us = wallGames(scheduleOf(BOS), all, BOS);
    for (const g of us.slice(0, 20)) {
        const opp = scheduleOf(BOS).find((s) => s.gameId === g.id)!.oppId, them = wallGames(scheduleOf(opp), all, opp).find((x) => x.id === g.id)!;
        expect(them.cells!.map((v) => -v || 0)).toEqual(g.cells);
        expect(g.ahead! + them.ahead!).toBeLessThanOrEqual(g.cells!.length * 60);
    }
});
test('a game with its sides swapped or its end missing is not drawn', async () => {
    const [g] = scheduleOf(BOS), rows = await retrieveMargins('nba', 2026, BOS), m = rows.find((r) => String(r.game_id) === g.gameId)!;
    expect(wallGames([g], [m], BOS)[0].cells).not.toBeNull();
    expect(wallGames([g], [{ ...m, home_team_id: m.away_team_id, away_team_id: m.home_team_id }], BOS)[0].cells).toBeNull();
    expect(wallGames([g], [{ ...m, home_score: m.home_score + 20 }], BOS)[0].cells).toBeNull();
    // plays that stop a minute early: the last cell is left out, not drawn as a tie
    expect(wallGames([g], [{ ...m, margins: m.margins.replace(/,-?\d+$/, ',') }], BOS)[0].cells).toHaveLength(m.margins.split(',').length - 1);
    expect(wallGames([g], [], BOS)[0]).toMatchObject({ cells: null, ahead: null });
});
test('the average row is the mean of the games, regulation only', async () => {
    const games = await boston(), avg = averageRow(games, NBA)!;
    expect(avg).toHaveLength(48);
    const fourth = games.filter((g) => g.cells).map((g) => g.cells![47]);
    expect(avg[47]).toBeCloseTo(fourth.reduce((a, b) => a + b, 0) / fourth.length, 9);
    expect(averageRow([], NBA)).toBeNull();
});
test('a color is how far ahead or behind, the same on both sides, and the paths cover each cell once', async () => {
    expect([0, 1, 5, 6, 10, 11, 19, 20, 45].map((v) => shade(v))).toEqual([null, 6, 6, 7, 7, 8, 8, 9, 9]);
    expect([-1, -5, -6, -10, -11, -19, -20].map((v) => shade(v))).toEqual([3, 3, 2, 2, 1, 1, 0]);
    const rows = (await boston()).map((g) => g.cells), seen = rows.map((r) => Array<number | null>(r?.length ?? 0).fill(null));
    for (const p of wallPaths(rows)) for (const [, x, y, n] of p.d.matchAll(/M(\d+) (\d+)h(\d+)/g)) for (let i = 0; i < Number(n); i++) { expect(seen[Number(y)][Number(x) + i]).toBeNull(); seen[Number(y)][Number(x) + i] = p.shade; }
    expect(seen).toEqual(rows.map((r) => (r ?? []).map((v) => shade(v))));
});
test('periods end where they do, with overtimes of five', () => {
    expect(periodEnds(48, NBA)).toEqual([12, 24, 36, 48]);
    expect(periodEnds(58, NBA)).toEqual([12, 24, 36, 48, 53, 58]);
    expect(periodEnds(45, { periods: 2, periodMinutes: 20 })).toEqual([20, 40, 45]);
});
test('a group\'s stretches on the floor add up to its minutes in the lineups used, game by game', async () => {
    const games = await boston();
    for (const [players, on] of [[[BROWN, WHITE], [true, true]], [[BROWN, WHITE], [true, false]], [[BROWN], [true]]] as const) {
        const w = groupWall(stints, used, games, espnOf, players, on, NBA);
        expect(w.games.size).toBeGreaterThan(50);
        for (const g of w.games.values()) expect(Math.abs(g.bars.reduce((n, b) => n + b.to - b.from, 0) / 60 - g.minutes)).toBeLessThan(0.5);
        expect(w.ahead).toBeGreaterThan(0.3);
        expect(w.ahead).toBeLessThan(0.95);
    }
    // the public table of Boston's pairs (the lineup finder's `units`): the same minutes and points
    const unit = FINDER.units.find((u: any) => u.lineup_id === `${BROWN}-${WHITE}`), w = groupWall(stints, used, games, espnOf, [BROWN, WHITE], [true, true], NBA);
    expect(w.minutes).toBeCloseTo(unit.minutes, 0);
    expect(w.plusMinus).toBe(unit.pts - unit.opp_pts);
});
test('a group is the Lineup Finder\'s, in every combination: a game one of them missed is time off the floor', async () => {
    const games = await boston(), picks = [BROWN, WHITE], left = gamesLeft(used, FINDER.games, [], NO_FILTERS);
    const combos = finderBoard(used, picks, left, [], null).combos.filter((c) => c.key.includes('1'));
    expect(combos.map((c) => c.key).sort()).toEqual(['01', '10', '11']);
    for (const c of combos) {
        const w = groupWall(stints, used, games, espnOf, picks, [...c.key].map((b) => b === '1'), NBA);
        expect(w.minutes, c.key).toBeCloseTo(c.minutes, 6);
        expect(w.plusMinus, c.key).toBe(c.pts - c.oppPts);
    }
    // White missed this one: all of Brown's minutes count
    const missed = groupWall(stints, used, games, espnOf, picks, [true, false], NBA).games.get(espnOf.get('401810157') ?? '401810157')!;
    expect(missed.plusMinus).toBe(16);
    expect(missed.minutes).toBeCloseTo(37.67, 1);
    expect(missed.bars.reduce((n, b) => n + b.to - b.from, 0) / 60).toBeCloseTo(missed.minutes, 1);
});
test('the digits of a group link, and a player who never played leaves no games', async () => {
    expect(groupSides(['1', '2'], '10')).toEqual([true, false]);
    for (const bad of [null, '', '1', '100', '00', '1x']) expect(groupSides(['1', '2'], bad)).toEqual([true, true]);
    expect(groupWall(stints, used, await boston(), espnOf, [BROWN, '1'], [true, true], NBA)).toMatchObject({ minutes: 0, plusMinus: 0, ahead: null });
});
test('a tap reads the clock and the lead', () => {
    const cells = Array.from({ length: 53 }, (_, i) => i - 20);
    expect(readCell(cells, 0, 4, 12)).toBe('Q1, 11:00 left: down 20');
    expect(readCell(cells, 20, 4, 12)).toBe('Q2, 3:00 left: level');
    expect(readCell(cells, 47, 4, 12)).toBe('Q4, the end: up 27');
    expect(readCell(cells, 48, 4, 12)).toBe('OT, 4:00 left: up 28');
    expect(readCell([0.04, 2.26], 1, 2, 20, 1)).toBe('1st half, 18:00 left: up 2.3');
    expect(readCell(cells, 53, 4, 12)).toBeNull();
});
test('the menu and the slider read the same cells as a tap, and a shorter game is read at its end', () => {
    class Control extends EventTarget { value = ''; max = ''; textContent = ''; }
    const out = new Control(), game = Object.assign(new Control(), { value: '0' }), slider = new Control();
    const row = (name: string, n: number) => ({ dataset: { cells: Array.from({ length: n }, (_, i) => i - 20).join(), width: '53', game: name }, getBoundingClientRect: () => ({ left: 0, width: 530 }), closest() { return this; } });
    const rows = [row('A', 53), row('B', 48)], board = Object.assign(new EventTarget(), { dataset: { periods: '4', minutes: '12' }, querySelectorAll: () => rows });
    initSeasonWall({ getElementById: (id: string) => ({ 'wall-read': out, 'season-wall-board': board })[id], querySelector: (q: string) => ({ '#wall-game': game, '#wall-minute': slider })[q] } as any);
    slider.value = '50';
    slider.dispatchEvent(new Event('input'));
    expect(out.textContent).toBe('A. OT, 3:00 left: up 29.');
    game.value = '1';
    game.dispatchEvent(new Event('change'));
    expect([out.textContent, slider.value, slider.max]).toEqual(['B. Q4, the end: up 27.', '48', '48']);
    const tap = Object.assign(new Event('click'), { clientX: 5 });
    Object.defineProperty(tap, 'target', { value: rows[0] });
    board.dispatchEvent(tap);
    expect([out.textContent, game.value, slider.value]).toEqual(['A. Q1, 11:00 left: down 20.', '0', '1']);
});
test('a season whose table is not there yet is empty, and any other failure is not', async () => {
    expect(await retrieveMargins('nba', 2025, BOS)).toEqual([]);
    sdv.rows.mockRejectedValue(new SDVRequestError(500, 'game_margins', 'down'));
    await expect(retrieveMargins('nba', 2025, BOS)).rejects.toThrow('down');
});
test('the pages: Boston\'s games, every team, a college picker, and a season without scores', async () => {
    const res = await page('nba', '?team=1610612738&season=2026'), html = await res.text();
    expect(html.match(/<tr data-game="/g)).toHaveLength(82);
    expect(html).toContain('82 games of the regular season');
    expect(html).toContain('id="wall-average"');
    expect(html).toContain('id="wall-add"');
    // the menu has a line for each drawn row and one for the average, in the table's order
    expect(html.split('id="wall-game"')[1].split('</select>')[0].match(/<option/g)).toHaveLength(html.match(/data-cells="/g)!.length);
    // the average's read-out is the number the table prints
    const cells = html.split('id="wall-average"')[1].match(/data-cells="([^"]+)"/)![1].split(','), printed = [...html.split('id="wall-numbers"')[1].split('Average</th>')[1].split('</tr>')[0].matchAll(/numeral[^>]*>([^<]+)</g)].map((m) => Number(m[1]));
    expect([11, 23, 35, 47].map((m) => Number(cells[m]))).toEqual(printed.slice(0, 4));
    expect(withoutRoot(html)).not.toMatch(/NaN|undefined|Infinity/);
    const all = await (await page('nba', '?season=2026')).text();
    expect(all.match(/data-team="/g)).toHaveLength(30);
    expect(all.length).toBeLessThan(450_000);
    expect((await (await page('wnba', '?season=2026')).text()).match(/data-team="/g)).toHaveLength(15);
    for (const l of ['mbb', 'wbb'] as const) expect(await (await page(l, '?season=2026')).text()).toContain('id="wall-pick"');
    const old = await page('nba', '?season=2025&team=1610612738');
    expect(old.headers.get('cache-control')).toBe('no-store');
    expect(await old.text()).toContain('id="wall-none"');
});
test('a group over the wall, its link, and the Plus card in its place', async () => {
    const html = await (await page('nba', `?team=1610612738&season=2026&players=${BROWN},${WHITE}&with=10`, bballOnly('bball-season-wall', 'bball-wall-group', 'bball-lineup-finder'))).text();
    expect(html).toContain('id="wall-group-line"');
    expect(html.match(/data-bars="[1-9]/g)!.length).toBeGreaterThan(50);
    expect(html).toContain(`/nba/lineups/find?team=1610612738&amp;season=2026&amp;players=${BROWN},${WHITE}&amp;with=10`);
    expect(withoutRoot(html)).not.toMatch(/NaN|undefined|Infinity/);
    // the one player left on can be neither turned off nor removed: either would read as everyone on
    const badges = html.split('id="wall-group"')[1].split('id="wall-add"')[0];
    expect(badges).not.toContain('Ask for the minutes without them');
    expect(badges.match(/class="btn-close/g)).toHaveLength(1);
    expect(badges).toContain(`players=${BROWN}"`);
    // Vucevic came in February: the same days as in the Lineup Finder, and the page says so
    const window = await (await page('nba', `?team=1610612738&season=2026&players=${TATUM},202696&with=10`)).text();
    expect(window).toContain('Only games from Feb 4 to Apr 12 count, when Jayson Tatum and');
    sdv.rows.mockClear();
    const locked = await (await page('nba', `?team=1610612738&season=2026&players=${TATUM}`, { ...bballOnly('bball-season-wall', 'bball-wall-group'), 'gop-plus': true })).text();
    expect(locked).toContain('id="wall-group-plus"');
    expect(locked).not.toContain('id="wall-add"');
    expect(sdv.rows.mock.calls.map((c) => c[1])).not.toContain('game_stints');
});
test('the lineups failing leaves the wall, uncached; the schedule failing is a 503; the flag off is a 404', async () => {
    sdv.rows.mockImplementation(async (s, t, q) => { if (t === 'game_lineups_used') throw new Error('down'); return answer(s, t, q); });
    const res = await page('nba', '?team=1610612738&season=2026');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toContain('id="wall-group-unavailable"');
    sdv.rows.mockRejectedValue(new Error('down'));
    expect((await page('nba', '?season=2026')).status).toBe(503);
    await expect(page('nba', '?season=2026', bballOnly())).rejects.toThrow('/404'); // the container can't serve the rewrite target
});

test('each unit of the Lineups tab links to its wall', async () => {
    expect(groupWallHref('nba', 1610612738, 2026, [BROWN, WHITE], '11')).toBe(`/nba/teams/wall?team=1610612738&season=2026&players=${BROWN},${WHITE}`);
    const MIN = gz('lineups-nba-2025.json.gz'), units = MIN.units.filter((u: any) => u.n_players === 5 && u.poss >= 100), labels = unitLabels(units, playerNames(MIN.names, []));
    const tab = (flags: Record<string, boolean>) => container.renderToString(LineupsTab, { locals: { league: 'nba', preview: true, flagOverrides: flags } as any,
        props: { data: { unit: 5, basis: 'per100', gate: '100', sort: 'poss', dir: 'desc', units, labels }, season: 2025, current: 2027, basePath: '/nba/team/1610612750', teamName: 'Minnesota Timberwolves', teamId: 1610612750 } as any });
    const rows = [...(await tab(bballOnly('bball-lineups', 'bball-season-wall', 'bball-wall-group'))).matchAll(/teams\/wall\?team=1610612750&amp;season=2025&amp;players=([\d,]+)"/g)].map((m) => m[1].split(',').sort().join('-'));
    expect(rows).toEqual(units.map((u: any) => u.lineup_id.split('-').sort().join('-')));
    expect(await tab(bballOnly('bball-lineups', 'bball-season-wall'))).not.toContain('wall');
});
