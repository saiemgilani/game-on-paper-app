// Minutes by position ('bball-rotation-minutes', ACC-2026-0521) on Boston's and Duke's real 2025-26 (fixtures/README.md: rotation-stints-2026.json.gz, position-builds-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, expect, test, vi } from 'vitest';

const gz = (f: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))).toString());
const STINTS = gz('rotation-stints-2026.json.gz'), BUILDS = gz('position-builds-2026.json.gz'), FINDER = gz('lineup-finder.json.gz');
const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
import { retrieveBuilds } from '../src/resources/lineupFinder';
import { inches, lineUp, spotMinutes, type Build } from '../src/utils/positionMinutes';
import type { StintRow } from '../src/utils/rotationMinutes';

const NBA: StintRow[] = STINTS.nba.filter((s: StintRow) => s.game_id[2] === '2'), GAMES = new Set(NBA.map((s) => s.game_id));
const NAMES = new Map<string, string>(FINDER.nba.players.map((p: any) => [String(p.person_id), p.player_name]));
beforeEach(() => { sdv.rows.mockReset().mockImplementation(async (src: { schema: string }, table: string) => { const t = (/mbb/.test(src.schema) ? BUILDS.mbb : BUILDS.nba)[table]; if (!t) throw new Error(`unexpected read of ${src.schema}.${table}`); return t; }); });

test('heights in the ways the sources write them', () => {
    expect([inches(81), inches('6-10'), inches('6\' 9"'), inches('7\'1"'), inches(null), inches(''), inches(0)]).toEqual([81, 82, 81, 85, null, null, null]);
});
test('guards, forwards, centers, each by height; the better passer of the first two is the point guard; an unknown player sits in the middle', () => {
    const b = (position: string | null, height: number | null, assists: number | null = 0): Build => ({ position, height, assists });
    const builds = new Map([['a', b('C', 83)], ['b', b('G', 75, 0.1)], ['c', b('F', 81)], ['d', b('G', 77, 0.3)], ['e', b('F', 79)]]);
    expect(lineUp(['a', 'b', 'c', 'd', 'e'], builds)).toEqual(['d', 'b', 'e', 'c', 'a']);
    expect(lineUp(['a', 'b', 'c', 'd', 'zz'], builds)).toEqual(['d', 'b', 'zz', 'c', 'a']);
});
test('Boston\'s 82 games: each position\'s minutes add up to the whole time on the clock, and each player\'s to their own', async () => {
    const got = spotMinutes(NBA, GAMES, NAMES, await retrieveBuilds('nba', 2026, 1610612738))!;
    expect(got.covered).toBeGreaterThan(0.99);
    // a position is whole but for the players left to the count, each under 2% of it
    for (let spot = 0; spot < 5; spot++) {
        const share = got.players.reduce((n, p) => n + p.share[spot], 0);
        expect(share).toBeLessThanOrEqual(1 + 1e-9);
        expect(share).toBeGreaterThan(1 - 0.02 * got.more);
    }
    expect(got.players.length + got.more).toBe(new Set(NBA.map((s) => s.player_id)).size);
    for (const p of got.players) {
        const own = NBA.filter((s) => String(s.player_id) === p.id).reduce((n, s) => n + Number(s.clock_in) - Number(s.clock_out), 0) / 60;
        expect(Math.abs(p.total - own) / own, p.name).toBeLessThan(0.02);
    }
    const spot = (name: string) => { const p = got.players.find((x) => x.name === name)!; return p.share.indexOf(Math.max(...p.share)); };
    expect(spot('Neemias Queta')).toBe(4);
    expect(spot('Payton Pritchard')).toBeLessThan(2);
    expect(spot('Derrick White')).toBeLessThan(2);
    expect(spot('Jaylen Brown')).toBeGreaterThan(0);
});
test('Duke\'s come from the roster\'s positions and heights; no games, nothing', async () => {
    const builds = await retrieveBuilds('mbb', 2026, 150);
    expect(builds.get('9335976')).toMatchObject({ position: 'G', height: 77 });
    expect(builds.get('9335976')!.assists).toBeGreaterThan(0);
    const all = STINTS.mbb as StintRow[], got = spotMinutes(all, new Set(all.map((s) => String(s.game_id))), new Map(), builds)!;
    expect(got.covered).toBeGreaterThan(0.9);
    // a tenth of the clock has four or six players listed: the minutes still add up to five a minute, all but the few left to the count
    const clock = [...new Set(all.map((s) => `${s.game_id}|${s.period}`))].reduce((n, k) => { const own = all.filter((s) => `${s.game_id}|${s.period}` === k); return n + Math.max(...own.map((s) => Number(s.clock_in))) - Math.min(...own.map((s) => Number(s.clock_out))); }, 0) / 60;
    const sum = got.players.reduce((n, p) => n + p.total, 0);
    expect(sum).toBeLessThanOrEqual(5 * clock + 1e-6);
    expect(sum).toBeGreaterThan(0.95 * 5 * clock);
    expect(got.players.length).toBeGreaterThan(6);
    expect(spotMinutes(all, new Set(), new Map(), builds)).toBeNull();
    // a season whose rosters list no heights, or no positions, has nobody to line up
    expect(spotMinutes(all, new Set(all.map((s) => String(s.game_id))), new Map(), new Map())).toBeNull();
    expect(spotMinutes(NBA, GAMES, NAMES, new Map([...(await retrieveBuilds('nba', 2026, 1610612738))].map(([id, b]) => [id, { ...b, position: null }])))).toBeNull();
});
