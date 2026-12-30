// The chance of every win total and place ('bball-odds-history', ACC-2026-0529) against the simulated seasons themselves (fixtures/README.md: win-spread-sims.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { atLeast, likeliest, places, shown, spreadColumns, winSpread } from '../src/utils/winSpread';

const SIMS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/win-spread-sims.json.gz', import.meta.url))).toString()) as { league: string; as_of_date: string; teams: any[] }[];
const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

describe('the chance of a win total', () => {
    // the most any team's chance of a total or more is off the share of its 10,000 simulated seasons that got there
    test.each([['2025-10-20', 0.0125], ['2026-02-01', 0.0125], ['2026-03-25', 0.03], ['2026-06-10', 0.0125]])('on %s it is the simulated share of seasons, for every team and total', (date, most) => {
        const day = SIMS.find((d) => d.as_of_date === date)!;
        for (const t of day.teams) {
            const all = winSpread(t)!, seasons = total(t.seasons);
            expect(all).toHaveLength(t.games_remaining + 1);
            expect(total(all.map((c) => c.p))).toBeCloseTo(1, 9);
            expect(total(all.map((c) => c.p * c.at))).toBeCloseTo(t.proj_wins, 1);
            t.seasons.forEach((_: number, k: number) => {
                const real = total(t.seasons.slice(k)) / seasons;
                expect(Math.abs(atLeast(all, t.wins + k) - real), `${date} team ${t.team_id}, ${t.wins + k} wins`).toBeLessThan(most);
            });
        }
    });
    test('impossible records never allocate bins or imply a certain finish', () => {
        for (const day of SIMS) {
            const t = day.teams[0];
            for (const patch of [{ games_remaining: -1 }, { games_remaining: 1.5 }, { games_remaining: 1e12 },
                { wins: -1 }, { wins: 1.5 }, { proj_wins: t.wins - 1 }, { proj_wins: t.wins + t.games_remaining + 1 }, { proj_wins_sd: -1 }]) {
                expect(winSpread({ ...t, ...patch })).toBeNull();
            }
        }
    });

    test('a truncated or out-of-range seed distribution is unavailable independently of projected wins', () => {
        for (const day of SIMS) {
            const team = day.teams[0];
            const peak = likeliest(places(team)!);
            for (const value of [null, -0.01, 1.01, peak.p / 2]) {
                const partial = { ...team, ['p_seed_' + peak.at]: value };
                expect(places(partial)).toBeNull();
                expect(winSpread(partial)).toEqual(winSpread(team));
            }
        }
    });

    test('a season that is over has its one total; no simulation, none', () => {
        expect(winSpread({ as_of_date: '2026-04-12', wins: 56, games_remaining: 0, proj_wins: 56, proj_wins_sd: 0 })).toEqual([{ at: 56, p: 1 }]);
        expect(winSpread({ as_of_date: '2026-04-12', wins: 56, games_remaining: 3, proj_wins: 57, proj_wins_sd: null } as any)).toBeNull();
    });
    test('only the totals with some chance are drawn, the likeliest among them', () => {
        const all = winSpread(SIMS[0].teams[0])!, cut = shown(all);
        expect(cut.length).toBeLessThan(all.length);
        expect(cut[0].p).toBeGreaterThanOrEqual(0.005);
        expect(cut.at(-1)!.p).toBeGreaterThanOrEqual(0.005);
        expect(cut).toContain(likeliest(all));
    });
});

test('the places are the simulation\'s own shares and add up to one; a day without them has none', () => {
    for (const t of SIMS.flatMap((d) => d.teams)) {
        const p = places(t)!;
        expect(total(p.map((c) => c.p))).toBeCloseTo(1, 6);
        expect(p[0].p).toBe(t.p_seed_1);
    }
    expect(places({ as_of_date: '2026-01-01', wins: 3 } as any)).toBeNull();
    expect(spreadColumns('nba')).toContain('p_seed_15');
    expect(spreadColumns('mbb')).toEqual([]);
});
