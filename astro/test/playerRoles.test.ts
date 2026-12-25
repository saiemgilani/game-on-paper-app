// The player page's roles, defensive matchups and similar players ('bball-player-roles', 'bball-similar-players'; ACC-2026-0502, 0503,
// 0464) on the real 2025-26 NBA season: every player's role, advanced line and shot zones, and Jaylen Brown's matchups
// (fixtures/README.md: player-roles-nba-2026.json.gz), and the 1997-98, 2007-08 and 2025-26 seasons behind the similar players
// (similar-players-nba.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const read = (file: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))).toString());
const [raw, similar] = [read('player-roles-nba-2026.json.gz'), read('similar-players-nba.json.gz')];
const table = (k: string, raw: any): any[] => raw[k].rows.map((r: unknown[]) => Object.fromEntries(raw[k].columns.map((c: string, i: number) => [c, r[i]])));
const [STYLES, MATCHUPS, ADVANCED] = ['styles', 'matchups', 'advanced'].map((k) => table(k, raw));
const EVERY: SimilarRows = { advanced: table('advanced', similar), base: table('base', similar), zones: table('zones', similar) };
const NOW: SimilarRows = { advanced: EVERY.advanced.filter((r) => r.season === 2026), base: EVERY.base.filter((r) => r.season === 2026), zones: EVERY.zones.filter((r) => r.season === 2026) };
const BROWN = 1627759;
const from = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => from.fn(...a) }));
import PlayerRoles from '../src/components/nba/PlayerRoles.astro';
import SimilarPlayersTable from '../src/components/nba/SimilarPlayers.astro';
import { retrieveGuarded, retrievePlayStyleHistory, retrieveSimilarPool } from '../src/resources/playStyles';
import { guardedTable, regulars, roleHistory } from '../src/utils/playerRoles';
import { parseSimilar, similarPlayers, type SimilarRows } from '../src/utils/similarPlayers';

const THIS = STYLES.filter((s) => s.season === 2026);

describe('roleHistory', () => {
    test('a line a season, newest first, with the producer\'s archetypes', () => {
        const h = roleHistory(STYLES.filter((s) => s.player_id === BROWN), false);
        expect(h.map((r) => [r.season, ...r.chips.map((c) => c.archetype)])).toEqual([
            [2026, 'primary ball handler', 'wing defender / screen chaser'], [2025, 'primary ball handler', 'guard defender'], [2024, 'off-ball shooter', 'wing defender / screen chaser'],
            [2023, 'off-ball shooter', 'guard defender'], [2022, 'off-ball shooter', 'guard defender']]);
        expect(roleHistory([], false)).toEqual([]);
        // college: one row a team, the one with the most minutes speaks for the season
        expect(roleHistory([{ season: 2026, min: 10, archetype: 'a' }, { season: 2026, min: 30, archetype: 'b' }], true)[0].chips[0].archetype).toBe('b');
    });
});

describe('guardedTable', () => {
    const t = guardedTable(MATCHUPS, THIS, ADVANCED)!;
    test('the roles are the whole of the possessions, shots and shares, those with none last', () => {
        const total = MATCHUPS.reduce((n, r) => n + r.partial_poss, 0);
        expect(t.poss).toBeCloseTo(total, 6);
        expect(t.roles.reduce((n, r) => n + r.share, 0)).toBeCloseTo(1, 10);
        expect(t.roles.reduce((n, r) => n + r.fga, 0)).toBe(MATCHUPS.reduce((n, r) => n + r.matchup_fga, 0));
        expect(t.roles.at(-1)!.label).toBe('No role yet');
        expect(new Set(t.roles.map((r) => r.label))).toEqual(new Set(['Primary ball handler', 'Spot-up shooter', 'Off-ball shooter', 'Post-up scorer', 'Rim runner', 'No role yet']));
        expect(t.players).toHaveLength(10);
        for (let i = 1; i < 10; i++) expect(t.players[i - 1].poss).toBeGreaterThanOrEqual(t.players[i].poss);
    });
    test('stars are 30 regulars by usage, so a fringe player\'s hot week is not one', () => {
        const reg = regulars(ADVANCED);
        expect(reg.length).toBeGreaterThan(300);
        const top = [...reg].sort((a, b) => b.usg_pct! - a.usg_pct!).slice(0, 30).map((r) => r.player_id);
        expect(top).toContain(1629029); // Luka Doncic
        const poss = MATCHUPS.filter((r) => top.includes(r.off_player_id)).reduce((n, r) => n + r.partial_poss, 0);
        expect(t.stars).toBeCloseTo(poss / t.poss, 10);
        expect(t.usage!).toBeGreaterThan(0.15);
        expect(t.usage!).toBeLessThan(0.3);
    });
    test('no possessions: no table', () => { expect(guardedTable([], THIS, ADVANCED)).toBeNull(); });
});

test('the season line is one row a player, traded ones included (their totals), so nobody is in the pool twice', () => {
    expect(new Set(ADVANCED.map((r) => r.player_id)).size).toBe(ADVANCED.length);
});

describe('similarPlayers', () => {
    const s = similarPlayers(BROWN, 2026, NOW)!;
    test('ten regulars on each mix, nearest first, never the player', () => {
        for (const list of [s.style, s.shots]) {
            expect(list).toHaveLength(10);
            expect(list.map((p) => p.id)).not.toContain(BROWN);
            for (let i = 1; i < 10; i++) expect(list[i].distance).toBeGreaterThanOrEqual(list[i - 1].distance);
            expect(list[0].distance).toBeGreaterThan(0);
        }
        // a 36%-usage scorer's nearest by style all carry an offense
        for (const p of s.style.slice(0, 3)) expect(p.usage).toBeGreaterThan(0.24);
    });
    // the same distances worked out apart from this code (fixtures/README.md)
    test.each([['season', NOW, false], ['every', EVERY, false], ['everyAge', EVERY, true]] as const)('the style list is the one worked out in polars: %s', (key, rows, sameAge) => {
        const mine = similarPlayers(BROWN, 2026, rows, sameAge)!, { pool, style } = similar.oracle[key];
        expect(mine.pool).toBe(pool);
        expect(mine.style.map((p) => [p.id, p.season])).toEqual(style.map((r: number[]) => r.slice(0, 2)));
        mine.style.forEach((p, i) => expect(p.distance).toBeCloseTo(style[i][2], 9));
    });
    test('every season: each other player once, at the nearest season', () => {
        const { style, pool } = similarPlayers(BROWN, 2026, EVERY)!;
        expect(new Set(style.map((p) => p.id)).size).toBe(10);
        expect(new Set(style.map((p) => p.season))).toEqual(new Set([1998, 2008, 2026]));
        expect(pool).toBeGreaterThan(2 * s.pool);
        // LeBron James was a regular in 2007-08 and is one in 2025-26: neither season is his own neighbour
        const james = similarPlayers(2544, 2026, EVERY)!;
        expect([...james.style, ...james.shots].map((p) => p.id)).not.toContain(2544);
    });
    test('the gap is the same both ways', () => {
        const other = similarPlayers(s.style[0].id, 2026, NOW)!;
        const back = other.style.find((p) => p.id === BROWN);
        if (back) expect(back.distance).toBeCloseTo(s.style[0].distance, 10);
        expect(other.pool).toBe(s.pool);
    });
    test("a traded player's shots are both teams'", () => {
        const split = NOW.zones.flatMap((z) => (z.player_id === BROWN ? [{ ...z, rim_fga: z.rim_fga! - 50 }, { ...z, fga: 50, rim_fga: 50, mid_fga: 0, corner_3_fga: 0, above_break_3_fga: 0 }] : [z]));
        expect(similarPlayers(BROWN, 2026, { ...NOW, zones: split })).toEqual(s);
    });
    test('too few minutes to match: none', () => {
        const thin = NOW.advanced.find((r) => !regulars(NOW.advanced).includes(r))!;
        expect(similarPlayers(Number(thin.player_id), 2026, NOW)).toBeNull();
    });
    test('the choices in the address', () => {
        const parse = (q: string) => parseSimilar(new URLSearchParams(q));
        expect(parse('')).toEqual({ every: false, sameAge: false });
        expect(parse('pool=all&age=2')).toEqual({ every: true, sameAge: true });
        expect(parse('pool=x&age=9')).toEqual({ every: false, sameAge: false });
    });
});

describe('the reads', () => {
    beforeEach(() => { from.fn.mockReset(); from.fn.mockResolvedValue([]); });
    const calls = () => from.fn.mock.calls.map((c) => [c[1], c[2]]);
    test('history by the league\'s own player id; the WNBA\'s table is keyed by its stats id column', async () => {
        await retrievePlayStyleHistory('nba', 7); await retrievePlayStyleHistory('wnba', 8);
        expect(calls().map(([, q]) => [q.player_id, q.wnba_player_id, q.season])).toEqual([['7', undefined, undefined], [undefined, '8', undefined]]);
    });
    test('the matchups are the regular season\'s totals by the defender; both pools read the same season line', async () => {
        await retrieveGuarded(2026, BROWN);
        expect(calls()[0]).toEqual(['matchups', expect.objectContaining({ season: '2026', def_player_id: String(BROWN), season_type: 'regular-season', per_mode: 'totals' })]);
        const guarded = calls().find(([t]) => t === 'player_stats_advanced');
        from.fn.mockClear();
        await retrieveSimilarPool('nba', 2026);
        expect(calls().find(([t]) => t === 'player_stats_advanced')).toEqual(guarded);
    });
    test("every season's pool names no season, and a full answer is a failed read, not a short pool", async () => {
        await retrieveSimilarPool('nba', null);
        expect(calls().map(([t, q]) => [t, q.season, q.limit])).toEqual(['player_stats_advanced', 'player_stats_base', 'player_shot_zones'].map((t) => [t, undefined, '50000']));
        from.fn.mockResolvedValue(Array(50000).fill({}));
        await expect(retrieveSimilarPool('nba', null)).rejects.toThrow('50000-row limit');
    });
});

describe('the sections', () => {
    let c: AstroContainer;
    beforeAll(async () => { c = await AstroContainer.create(); });
    const base = { season: 2026, q: '', name: 'Jaylen Brown' };
    test('roles and matchups; each says when its read failed', async () => {
        const render = (props: object) => c.renderToString(PlayerRoles, { props: { ...base, ...props }, locals: { league: 'nba' } as any });
        const html = await render({ roles: roleHistory(STYLES.filter((s) => s.player_id === BROWN), false), guarded: guardedTable(MATCHUPS, THIS, ADVANCED) });
        expect(html.match(/data-season="/g)).toHaveLength(5);
        expect(html).toContain('Wing defender / screen chaser');
        expect(html).not.toMatch(/NaN|undefined/);
        expect(html).not.toMatch(/\b(he|his|him)\b/i);
        expect(await render({ roles: null, guarded: null })).toMatch(/roles are temporarily[\s\S]*matchups are temporarily/);
        expect(await render({ roles: [] })).not.toContain('id="guarded"');
    });
    const card = (all: boolean, data: unknown = similarPlayers(BROWN, 2026, NOW), more: object = {}) => c.renderToString(SimilarPlayersTable, { props: { ...base, data, all, ...more }, locals: { league: 'nba' } as any });
    test('ten and ten, or three and three without Plus', async () => {
        expect((await card(true)).match(/data-player="/g)).toHaveLength(22);
        expect((await card(false)).match(/data-player="/g)).toHaveLength(8);
        expect(await card(true, 'none')).toContain('Not enough minutes');
        expect(await card(true)).not.toMatch(/\b(he|his|him)\b/i);
    });
    test('the choices are links that keep each other, and only with Plus', async () => {
        expect(await card(false)).not.toContain('id="similar-choice"');
        const html = await card(true, similarPlayers(BROWN, 2026, EVERY), { choice: { every: true, sameAge: false } });
        expect(html).toMatch(/season=2026(&amp;|&#38;|&)pool=all(&amp;|&#38;|&)age=2#similar/);
        expect(html).toContain('1997-98');
        // a season other than the page's links to that season's page
        expect(html).toMatch(/players\/255\?season=1998/);
        expect(await card(true)).not.toContain('>Season<');
    });
});
