import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';

// loadSeasonTeam behind 'cfb-adjusted-breakdowns': one read for the team-season when on (2014 on, college only), none
// otherwise. The read itself is stubbed; test/adjustedBreakdowns.test.ts covers it.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fixture = JSON.parse(readFileSync(new URL('./fixtures/adjusted-breakdowns-2025.json', import.meta.url), 'utf8'));

const reads: unknown[][] = [];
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
    retrieveTeamAdjustedBreakdowns: async (...a: unknown[]) => { reads.push(a); return fixture.rows.filter((r: any) => r.team_id === 84); },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Indiana', name: 'Hoosiers', abbreviation: 'IU', color: '990000', alternateColor: 'ffffff' }),
}));
const fakeAstro = (flag: boolean, year = '2025') => ({
    params: { year, id: '84' }, locals: { flagOverrides: { 'cfb-adjusted-breakdowns': flag } } as any,
    url: new URL(`https://gameonpaper.com/year/${year}/team/84`), cache: { set: () => {} },
}) as any;

describe('loadSeasonTeam behind cfb-adjusted-breakdowns', () => {
    test('on: one read for the team-season; off, before 2014 or the NFL: no read', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        reads.length = 0;
        const on: any = await loadSeasonTeam(fakeAstro(true), 'cfb');
        expect(reads).toEqual([[2025, '84', 'cfb']]);
        expect(on.breakdowns).toHaveLength(1);
        reads.length = 0;
        const off: any = await loadSeasonTeam(fakeAstro(false), 'cfb');
        const early: any = await loadSeasonTeam(fakeAstro(true, '2013'), 'cfb');
        const nfl: any = await loadSeasonTeam(fakeAstro(true), 'nfl');
        expect(reads).toEqual([]);
        expect(off.breakdowns).toBeNull();
        expect(early.breakdowns).toBeNull();
        expect(nfl.breakdowns).toBeNull();
    });
});
