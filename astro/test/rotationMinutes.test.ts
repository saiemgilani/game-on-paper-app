// Who plays when ('bball-rotation-minutes', ACC-2026-0521) on Boston's and Duke's real 2025-26 stretches on the floor (fixtures/README.md: rotation-stints-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const gz = (f: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))).toString());
const STINTS = gz('rotation-stints-2026.json.gz'), FINDER = gz('lineup-finder.json.gz');
const sdv = vi.hoisted(() => ({ rows: vi.fn(), players: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => sdv.players(...a) }));
import { pickGames, ROTATION_ROWS, rotationMinutes, type StintRow } from '../src/utils/rotationMinutes';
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
