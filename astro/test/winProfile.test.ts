// The team page's win profile ('bball-win-profile', ACC-2026-0516) and the player page's RAPM parts ('bball-impact-factors',
// ACC-2026-0470), on real 2025-26 rows: the Nets' 82 games with both teams' four factors, and 67 players' parts (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';

const from = vi.hoisted(() => ({ rows: vi.fn(), fn: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => from.rows(...a), retrieveRowsFrom: (...a: unknown[]) => from.fn(...a) }));
import ImpactFactors from '../src/components/nba/ImpactFactors.astro';
import TeamWinProfile from '../src/components/nba/TeamWinProfile.astro';
import { retrieveImpactFactors } from '../src/resources/impactFactors';
import { retrieveLeagueGameRates } from '../src/resources/teamSeason';
import { factorLines } from '../src/utils/impactFactors';
import { scheduleRows } from '../src/utils/teamSeason';
import { winProfile } from '../src/utils/winProfile';

const gz = (n: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${n}.json.gz`, import.meta.url))).toString());
const T = gz('team-season-nba-2026');
const OPP = gz('win-profile-opponents-nba-2026');
const SCHED = scheduleRows([...T.home, ...T.away], T.gameRates, 17);
const F = gz('impact-factors-nba-2026');
const ROWS: any[] = F.rows.map((r: unknown[]) => Object.fromEntries(F.columns.map((c: string, i: number) => [c, r[i]])));

describe('winProfile', () => {
    const p = winProfile(SCHED, OPP)!;
    test("the Nets' 20-62: each target's record and the targets-met table both add up to the season", () => {
        expect(p.games).toBe(82);
        expect(p.targets).toHaveLength(5);
        for (const t of p.targets) {
            expect([t.met.wins + t.missed.wins, t.met.losses + t.missed.losses]).toEqual([20, 62]);
            expect(t.target).toBeCloseTo((t.inWins + t.inLosses) / 2, 12);
            // meeting a target goes with winning more often than missing it
            expect(t.met.wins / (t.met.wins + t.met.losses)).toBeGreaterThan(t.missed.wins / (t.missed.wins + t.missed.losses));
        }
        expect([p.byMet.reduce((n, r) => n + r.wins, 0), p.byMet.reduce((n, r) => n + r.losses, 0)]).toEqual([20, 62]);
        // shooting, on both ends, decides the most: Oliver's own order
        expect(p.targets.slice(0, 2).map((t) => t.label).sort()).toEqual(['Opp eFG%', 'eFG%']);
        expect(p.targets.find((t) => t.label === 'eFG%')!.atLeast).toBe(true);
        expect(p.targets.find((t) => t.label === 'Opp eFG%')!.atLeast).toBe(false);
    });
    test('fewer than five wins or losses, or no opponent row: no profile', () => {
        const lost = SCHED.filter((g) => g.teamScore! < g.oppScore!), won = SCHED.filter((g) => g.teamScore! > g.oppScore!);
        expect(winProfile([...lost, ...won.slice(0, 4)], OPP)).toBeNull();
        expect(winProfile([...lost, ...won.slice(0, 5)], OPP)!.games).toBe(67);
        expect(winProfile(SCHED, [])).toBeNull();
    });
});

describe('factorLines', () => {
    test("the parts of each end add up to it, on every player", () => {
        expect(ROWS.length).toBeGreaterThan(60);
        for (const r of ROWS) {
            const lines = factorLines(r)!;
            const total = lines.at(-1)!;
            for (const end of ['offense', 'defense'] as const) expect(lines.slice(0, -1).reduce((n, l) => n + l[end].value!, 0)).toBeCloseTo(total[end].value!, 8);
        }
    });
    test('no row, or no rating: nothing', () => {
        expect(factorLines(undefined)).toBeNull();
        expect(factorLines({ o_rapm: null, d_rapm: null })).toBeNull();
    });
});

test('the reads are strict: one player row, and one league-season of game rates', async () => {
    from.rows.mockResolvedValue([ROWS[0]]); from.fn.mockResolvedValue([]);
    expect(await retrieveImpactFactors('nba', 2026, 1629008)).toEqual(factorLines(ROWS[0]));
    expect(from.rows.mock.calls[0].slice(0, 2)).toEqual(['nba', 'player_factor_rapm']);
    expect(from.rows.mock.calls[0][2]).toMatchObject({ season: '2026', player_id: '1629008', limit: '1' });
    expect(from.rows.mock.calls[0][4]).toBe(true);
    await retrieveLeagueGameRates('mbb', 2026);
    expect(from.fn.mock.calls[0][2]).toEqual({ season: '2026', select: 'game_id,team_id,efg_pct,tov_pct,orb_pct,ft_rate', limit: '16000' });
    from.rows.mockResolvedValue([]);
    expect(await retrieveImpactFactors('nba', 2026, 1)).toBe('none');
});

describe('the templates', () => {
    let c: AstroContainer;
    beforeAll(async () => { c = await AstroContainer.create(); });
    const render = (C: any, props: object) => c.renderToString(C, { props: { season: 2026, ...props }, locals: { league: 'nba' } as any });
    test('the win profile and its two states', async () => {
        const html = await render(TeamWinProfile, { data: winProfile(SCHED, OPP), teamName: 'Brooklyn Nets' });
        expect(html).toMatch(/≥ \d+\.\d%/);
        expect(html).toMatch(/≤ \d+\.\d%/);
        expect(html).not.toMatch(/NaN|undefined/);
        expect(await render(TeamWinProfile, { data: 'none', teamName: 'Brooklyn Nets' })).toContain('need 5 wins and 5 losses');
        expect(await render(TeamWinProfile, { data: null, teamName: 'Brooklyn Nets' })).toContain('temporarily unavailable');
    });
    test('the parts and their two states', async () => {
        const html = await render(ImpactFactors, { lines: factorLines(ROWS[0]), name: 'Him' });
        expect(html.match(/data-factor="/g)).toHaveLength(6);
        expect(html).not.toMatch(/NaN|undefined/);
        expect(await render(ImpactFactors, { lines: 'none', name: 'Him' })).toContain('No 2025-26 RAPM yet');
        expect(await render(ImpactFactors, { lines: null, name: 'Him' })).toContain('temporarily unavailable');
    });
});
