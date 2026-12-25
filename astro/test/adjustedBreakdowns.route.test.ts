import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';

// loadSeasonTeam behind 'cfb-adjusted-breakdowns': one read for the team-season when on (2004 on, college only), none
// otherwise. The read itself is stubbed; test/adjustedBreakdowns.test.ts covers it.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fixture = JSON.parse(readFileSync(new URL('./fixtures/adjusted-breakdowns-2025.json', import.meta.url), 'utf8'));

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
    retrieveTeamAdjustedBreakdowns: async (...a: unknown[]) => { reads.push(a); return answer(); },
    retrieveTeamSpecialTeamsPhase: async () => [],
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Indiana', name: 'Hoosiers', abbreviation: 'IU', color: '990000', alternateColor: 'ffffff' }),
}));
// 'cfb-projected-schedule' is public, and its season read (stubbed empty here) keeps a render out of the cache, so it is turned off by override
const fakeAstro = (flag: boolean, year = '2025') => ({
    params: { year, id: '84' }, locals: { flagOverrides: { 'cfb-adjusted-breakdowns': flag, 'cfb-projected-schedule': false, 'game-set-filter': false, 'season-target-tree': false } } as any,
    url: new URL(`https://gameonpaper.com/year/${year}/team/84`), cache: { set: () => {} },
}) as any;

describe('loadSeasonTeam behind cfb-adjusted-breakdowns', () => {
    test('the summary starts while the independent team schedule is still pending', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const sdv = await import('../src/resources/sdv');
        const season = await sdv.retrieveTeamSeasonInformation(2025, 84, 'cfb');
        const schedule = Promise.withResolvers<typeof season>();
        const read = vi.spyOn(sdv, 'retrieveTeamSeasonInformation').mockReturnValueOnce(schedule.promise);
        const summary = vi.spyOn(sdv, 'retrieveTeamSummaries');
        const page = loadSeasonTeam(fakeAstro(false), 'cfb');
        try {
            await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
            expect(summary).toHaveBeenCalled();
        } finally {
            schedule.resolve(season);
            await page;
            read.mockRestore();
            summary.mockRestore();
        }
    });
    test('on: one read for the team-season; off, before 2004 or the NFL (its own flag): no read', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        reads.length = 0;
        const on: any = await loadSeasonTeam(fakeAstro(true), 'cfb');
        expect(reads).toEqual([[2025, '84', 'cfb']]);
        reads.length = 0;
        const raw = fakeAstro(true);
        raw.locals.flagOverrides['cfb-breakdowns-raw'] = true;
        await loadSeasonTeam(raw, 'cfb');
        expect(reads).toEqual([[2025, '84', 'cfb', true]]);
        expect(on.breakdowns).toHaveLength(1);
        // the release's first season, and 2013
        reads.length = 0;
        await loadSeasonTeam(fakeAstro(true, '2004'), 'cfb');
        await loadSeasonTeam(fakeAstro(true, '2013'), 'cfb');
        expect(reads).toEqual([[2004, '84', 'cfb'], [2013, '84', 'cfb']]);
        reads.length = 0;
        const off: any = await loadSeasonTeam(fakeAstro(false), 'cfb');
        const early: any = await loadSeasonTeam(fakeAstro(true, '2003'), 'cfb');
        const nfl: any = await loadSeasonTeam(fakeAstro(true), 'nfl');
        expect(reads).toEqual([]);
        expect(off.breakdowns).toBeNull();
        expect(early.breakdowns).toBeNull();
        expect(nfl.breakdowns).toBeNull();
    });
});

describe('a failed breakdowns read is not cached', () => {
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
        expect(failed.out.breakdowns).toBeNull();
        expect(failed.sets).toContain(false);
        expect(failed.noStore).toBe(true);
        const unrated = await run([]);
        expect(unrated.out.breakdowns).toEqual([]);
        expect(unrated.sets).not.toContain(false);
        expect(unrated.noStore).toBe(false);
        answer = () => fixture.rows.filter((r: any) => r.team_id === 84);
    });
});
