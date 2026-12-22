import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';

// loadSeasonTeam behind 'cfb-special-teams-phase': one read for the team-season when on (2014 on, college only), none
// otherwise. The read itself is stubbed; test/specialTeamsPhase.test.ts covers it.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fixture = JSON.parse(readFileSync(new URL('./fixtures/special-teams-phase-2025.json', import.meta.url), 'utf8'));

const reads: unknown[][] = [];
let answer: () => unknown = () => fixture.rows.filter((r: any) => r.team_id === 84);
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async (...a: unknown[]) => { reads.push(a); return answer(); },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Indiana', name: 'Hoosiers', abbreviation: 'IU', color: '990000', alternateColor: 'ffffff' }),
}));
// 'cfb-projected-schedule' is public, and its season read (stubbed empty here) keeps a render out of the cache, so it is turned off by override
const fakeAstro = (flag: boolean, year = '2025') => ({
    params: { year, id: '84' }, locals: { flagOverrides: { 'cfb-special-teams-phase': flag, 'cfb-projected-schedule': false, 'game-set-filter': false, 'season-target-tree': false } } as any,
    url: new URL(`https://gameonpaper.com/year/${year}/team/84`), cache: { set: () => {} },
}) as any;

describe('loadSeasonTeam behind cfb-special-teams-phase', () => {
    test('on: one read for the team-season; off, before 2014 or the NFL (its own flag): no read', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        reads.length = 0;
        const on: any = await loadSeasonTeam(fakeAstro(true), 'cfb');
        expect(reads).toEqual([[2025, '84', 'cfb']]);
        expect(on.specialTeams).toHaveLength(1);
        reads.length = 0;
        const off: any = await loadSeasonTeam(fakeAstro(false), 'cfb');
        const early: any = await loadSeasonTeam(fakeAstro(true, '2013'), 'cfb');
        const nfl: any = await loadSeasonTeam(fakeAstro(true), 'nfl');
        expect(reads).toEqual([]);
        expect(off.specialTeams).toBeNull();
        expect(early.specialTeams).toBeNull();
        expect(nfl.specialTeams).toBeNull();
    });
});

describe('a failed special-teams read is not cached', () => {
    test('null (failure): the render is kept out of the cache; [] (team not rated): it is not', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const run = async (value: unknown) => {
            answer = () => value;
            const sets: unknown[] = [];
            const headers = new Headers();
            const astro = { ...fakeAstro(true), cache: { set: (v: unknown) => { sets.push(v); } }, response: { headers } };
            const out: any = await loadSeasonTeam(astro, 'cfb');
            return { out, sets, noStore: headers.get('Cache-Control') === 'no-store' };
        };
        const failed = await run(null);
        expect(failed.out.specialTeams).toBeNull();
        expect(failed.sets).toContain(false);
        expect(failed.noStore).toBe(true);
        const unrated = await run([]);
        expect(unrated.out.specialTeams).toEqual([]);
        expect(unrated.sets).not.toContain(false);
        expect(unrated.noStore).toBe(false);
        answer = () => fixture.rows.filter((r: any) => r.team_id === 84);
    });
});
