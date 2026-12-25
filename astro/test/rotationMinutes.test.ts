// Who plays when ('bball-rotation-minutes', ACC-2026-0521) on Boston's and Duke's real 2025-26 stretches on the floor (fixtures/README.md: rotation-stints-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const gz = (f: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))).toString());
const STINTS = gz('rotation-stints-2026.json.gz'), FINDER = gz('lineup-finder.json.gz'), BUILDS = gz('position-builds-2026.json.gz');
const sdv = vi.hoisted(() => ({ rows: vi.fn(), players: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => sdv.players(...a) }));
import { periodStart, pickGames, playerShifts, ROTATION_ROWS, rotationMinutes, type StintRow } from '../src/utils/rotationMinutes';
import { teamsThen } from '../src/basketball/seasonTeams';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

const NBA: StintRow[] = STINTS.nba.filter((s: StintRow) => s.game_id[2] === '2'), NBA_CLOCK = { periods: 4, periodMinutes: 12 };
const DAYS = new Map<string, string>(FINDER.nba.games.map((g: any) => [g.game_id, g.game_date]));
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => {
    sdv.players.mockReset().mockResolvedValue(FINDER.nba.players);
    sdv.rows.mockReset().mockImplementation(async (src: { schema: string }, table: string) => (table === 'game_stints' ? (src.schema === 'mbb' ? STINTS.mbb : STINTS.nba) : table === 'ncaa_player_box' ? FINDER.mbb.box : FINDER.nba.games));
});
const PAGES = { nba: () => import('../src/pages/nba/teams/rotation.astro'), mbb: () => import('../src/pages/mbb/teams/rotation.astro') };
const page = async (l: keyof typeof PAGES, query = '', flags = bballOnly('bball-rotation-minutes')) =>
    container.renderToResponse((await PAGES[l]()).default, { request: new Request(`https://gameonpaper.com/${l}/teams/rotation${query}`), locals: { preview: true, flagOverrides: flags } as any });

test('five players are on the floor every minute of all 82 games', () => {
    const games = pickGames(NBA, DAYS, 'all');
    expect(games.size).toBe(82);
    // every player, so past the rows the page shows: one game at a time holds them all
    for (const id of [...games].slice(0, 10)) {
        const r = rotationMinutes(NBA, new Set([id]), new Map(), NBA_CLOCK);
        if (r.more) continue;
        for (let m = 0; m < 48; m++) expect(r.players.reduce((n, p) => n + p.shares[m], 0)).toBeCloseTo(5, 6);
        expect(r.players.reduce((n, p) => n + p.starts, 0)).toBe(5);
    }
});
test('the minutes are the stretches\' own seconds, overtime aside, and the shares add up to them', () => {
    const r = rotationMinutes(NBA, pickGames(NBA, DAYS, 'all'), new Map(), NBA_CLOCK);
    expect(r.players).toHaveLength(ROTATION_ROWS);
    for (const p of r.players) {
        const own = NBA.filter((s) => String(s.player_id) === p.id);
        const seconds = own.filter((s) => s.period <= 4).reduce((n, s) => n + s.clock_in - s.clock_out, 0);
        expect(p.games).toBe(new Set(own.map((s) => s.game_id)).size);
        expect(p.minutes).toBeCloseTo(seconds / 60 / p.games, 6);
        expect(p.shares.reduce((a, b) => a + b, 0)).toBeCloseTo(p.minutes, 6);
        expect(Math.max(...p.shares)).toBeLessThanOrEqual(1);
    }
});
test('the last ten are the ten latest by day, not by game id', () => {
    const last = pickGames(NBA, DAYS, '10'), days = [...DAYS].filter(([id]) => id[2] === '2').map(([, d]) => d).sort();
    expect(last.size).toBe(10);
    expect([...last].map((id) => DAYS.get(id)!).sort()).toEqual(days.slice(-10));
    // game 17 was postponed to January 19
    expect(DAYS.get('0022500017')).toBe('2026-01-19');
});
test('the pages: a row a player, a cell a minute, quarters for the NBA and halves for men\'s college', async () => {
    const html = await (await page('nba', '?team=1610612738&season=2026')).text();
    expect(html.match(/data-player="/g)).toHaveLength(ROTATION_ROWS);
    expect(html.match(/<rect /g)).toHaveLength(ROTATION_ROWS * 48);
    expect(html).toContain('Jaylen Brown');
    expect(html).toContain('82 games of the regular season');
    const college = await (await page('mbb', '?team=150&season=2026&games=10')).text();
    expect(college).toContain('Caleb Foster');
    expect(college).toContain('>H2</abbr>');
    expect(college).toContain('10 games. A cell');
    expect(college.match(/<rect /g)!.length % 40).toBe(0);
    // the drawing is hidden from a screen reader, so every minute is in the table under it: a share, and Derrick White's minutes added up again
    const numbers = html.split('id="rotation-numbers"')[1].split('</table>')[0];
    expect(numbers.match(/<td /g)).toHaveLength(ROTATION_ROWS * 48);
    const white = numbers.split('Derrick White</th>')[1].split('</tr>')[0], shares = [...white.matchAll(/>(\d+)%</g)].map((m) => Number(m[1]));
    expect(shares).toHaveLength(48);
    expect(shares.reduce((a, b) => a + b, 0) / 100).toBeCloseTo(34.1, 0);
    for (const h of [html, college]) expect(withoutRoot(h)).not.toMatch(/NaN|undefined/);
});
test('minutes by position under the drawing: five shares a row, not on one player\'s page; a failed read says so and is not cached', async () => {
    const real = sdv.rows.getMockImplementation()!;
    const withBuilds = async (src: { schema: string }, table: string, ...rest: unknown[]) => {
        const own = BUILDS[/mbb/.test(src.schema) ? 'mbb' : 'nba'][table];
        // the college box is read twice: the names and games, then the assists
        return own && !(table === 'ncaa_player_box' && !String((rest[0] as any)?.select).startsWith('player_id,ast')) ? own : real(src, table, ...rest);
    };
    sdv.rows.mockImplementation(withBuilds);
    const board = (html: string) => html.split('id="rotation-positions"')[1].split('</section>')[0];
    const nba = await (await page('nba', '?team=1610612738&season=2026')).text(), queta = board(nba).split('Neemias Queta</a>')[1].split('</tr>')[0];
    expect(queta.match(/<td /g)).toHaveLength(6);
    expect(Number(/(\d+)%<\/td><td [^>]*>[\d.]+<\/td>\s*$/.exec(queta)![1])).toBeGreaterThan(40);
    const duke = await (await page('mbb', '?team=150&season=2026')).text();
    expect(board(duke)).toContain('Caleb Foster');
    expect(await (await page('nba', '?team=1610612738&season=2026&player=1627759')).text()).not.toContain('id="rotation-positions"');
    for (const h of [nba, duke]) expect(withoutRoot(h)).not.toMatch(/NaN|undefined/);
    sdv.rows.mockImplementation(async (src: { schema: string }, table: string, ...rest: unknown[]) => { if (table === 'player_bio') throw new Error('503'); return withBuilds(src, table, ...rest); });
    const failed = await page('nba', '?team=1610612738&season=2026'), html = await failed.text();
    expect(failed.status).toBe(200);
    expect(failed.headers.get('cache-control') ?? '').toMatch(/no-store|no-cache|^$/);
    expect(html).toContain('id="rotation-positions-unavailable"');
    expect(html.match(/data-player="/g)).toHaveLength(ROTATION_ROWS);
});
test('one player\'s season: every team game a row, the minutes are the league box\'s, and a bar for every stretch', async () => {
    const BROWN = '1627759', games = pickGames(NBA, DAYS, 'all'), days = FINDER.nba.games.map((g: any) => ({ id: g.game_id, date: g.game_date, home: g.venue === 'home', opponent: g.opponent, win: g.win }));
    const all = playerShifts(NBA, games, days, BROWN, NBA_CLOCK), played = all.filter((g) => g.bars.length);
    expect([all.length, played.length]).toEqual([82, 71]);
    // the league's own box for the season: 71 games, 2,442 whole minutes
    expect(Math.abs(played.reduce((n, g) => n + g.minutes, 0) - 2442)).toBeLessThan(5);
    expect(all.map((g) => g.date)).toEqual([...all.map((g) => g.date)].sort());
    for (const g of played) for (const [i, b] of g.bars.entries()) if (i) expect(b.from).toBeGreaterThanOrEqual(g.bars[i - 1].to);
    expect([1, 4, 5, 6].map((p) => periodStart(p, NBA_CLOCK))).toEqual([0, 2160, 2880, 3180]);
    expect([1, 2, 3].map((p) => periodStart(p, { periods: 2, periodMinutes: 20 }))).toEqual([0, 1200, 2400]);

    const html = await (await page('nba', `?team=1610612738&season=2026&player=${BROWN}`)).text(), board = html.split('id="rotation-shifts"')[1].split('</table>')[0];
    expect(html).toContain('Jaylen Brown, every shift');
    expect(board.match(/data-game="/g)).toHaveLength(82);
    expect(board.match(/Did not play/g)).toHaveLength(11);
    expect(board.match(/<rect /g)).toHaveLength(played.reduce((n, g) => n + g.bars.length, 0));
    expect(board).toMatch(/>at DET<|at\s*DET/);
    expect(html).toContain('71 of 82 games of the regular season');
    const duke = await (await page('mbb', '?team=150&season=2026&player=9335976')).text();
    expect(duke).toContain('Caleb Foster, every shift');
    expect(duke).toContain('Army West Point');
    expect(duke).not.toContain('title="Result"'); // the college box has none
    // someone never on the team is the whole team
    expect(await (await page('nba', '?team=1610612738&season=2026&player=2544')).text()).toContain('id="rotation-board"');
    for (const h of [html, duke]) expect(withoutRoot(h)).not.toMatch(/NaN|undefined/);
});
test('a season\'s teams are that season\'s: folded franchises in their years, today\'s expansion teams not yet, old names and abbreviations', () => {
    const names = (l: 'nba' | 'wnba' | 'mbb' | 'wbb', y: number) => teamsThen(l, y).map((t) => `${t.tricode} ${t.name}`);
    expect(names('wnba', 2003)).toContain('CHA Charlotte Sting');
    expect(names('wnba', 2025).join()).not.toMatch(/Sting|Portland/);
    expect(names('nba', 2005)).toEqual(expect.arrayContaining(['SEA Seattle SuperSonics', 'NJN New Jersey Nets']));
    expect(names('nba', 2026)).toEqual(expect.arrayContaining(['OKC Oklahoma City Thunder', 'BKN Brooklyn Nets']));
    expect(teamsThen('nba', 1997)).toHaveLength(30);
    expect(teamsThen('wbb', 2026).map((t) => t.team_id)).toContain(88);
});
test('no team, no read; no stretches is said; a failed read is a 503; off, no page', async () => {
    expect(await (await page('nba')).text()).toContain('id="rotation-pick"');
    await expect(page('nba', '?team=1610612738', bballOnly())).rejects.toThrow('/404'); // the container can't serve the rewrite target
    expect(sdv.rows).not.toHaveBeenCalled();
    sdv.rows.mockResolvedValue([]);
    expect(await (await page('nba', '?team=1610612738&season=2026')).text()).toContain('id="rotation-none"');
    sdv.rows.mockRejectedValue(new Error('503'));
    expect((await page('nba', '?team=1610612738&season=2026')).status).toBe(503);
});
