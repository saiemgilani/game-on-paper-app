// The CFB team-season page's rank ties (routes/seasonTeam.ts `rankTies`): built from the every-team read the nearby-rank
// lists already make, on the real 2025 rows with the post-#219 min ranks (fixtures/cfb-team-summaries-2025-min-ranks.json).
import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';

const rows: Record<string, any>[] = JSON.parse(readFileSync(new URL('./fixtures/cfb-team-summaries-2025-min-ranks.json', import.meta.url), 'utf8'));
const calls: any[] = [];
let pool = rows; // the every-team read's answer
// No live Data API (test/helpers/networkGuard.ts): the reads left unmocked get an empty answer.
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (req: any) => {
        calls.push(req);
        return req.team_id ? rows.filter((r) => String(r.team_id) === String(req.team_id)) : pool;
    },
    retrieveTeamSeasonInformation: async () => null,
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveSeasonOpponentSplits: async () => null,
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamTendencies: async () => [],
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Rice', name: 'Owls', abbreviation: 'RICE', color: '00205b', alternateColor: '7c7e7f' }),
}));

const RICE = rows.find((r) => r.pos_team === 'Rice')!;
const fakeAstro = () => ({
    params: { year: '2025', id: String(RICE.team_id) }, locals: { league: 'cfb' } as any,
    url: new URL(`https://gameonpaper.com/year/2025/team/${RICE.team_id}`), cache: { set: () => {} },
}) as any;

describe('loadSeasonTeam rankTies', () => {
    test("the every-team read's ties reach the page: Off Explosive Rate's 71st (Rice, Illinois) and 87th (Tulsa, Clemson)", async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        calls.length = 0;
        const data: any = await loadSeasonTeam(fakeAstro(), 'cfb');
        // one every-team read (no team_id), the one the lists already made: no new request
        expect(calls.filter((c) => !c.team_id)).toHaveLength(1);
        expect([...data.rankTies.explosive_off_rank].sort((a: number, b: number) => a - b)).toEqual([71, 87]);
        expect(data.rankTies.net_adj_epa_rank.size).toBe(0);
        const explosive = data.neighborLists.find((l: any) => l.metric === 'explosive_off');
        expect(explosive.rows.find((r: any) => r.self).rank).toBe('T-71');
        // the summary row (its own read) agrees with the pool's Rice row, so its ranks take the same ties
        expect(data.summaryTies.explosive_off_rank).toBe(data.rankTies.explosive_off_rank);
    }, 60_000);

    test('the every-team read is older than the summary row, or failed: the summary ranks take no tie from it', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        try {
            pool = rows.map((r) => (r.pos_team === 'Rice' ? { ...r, explosive_off_rank: 70 } : r));
            const stale: any = await loadSeasonTeam(fakeAstro(), 'cfb');
            expect(stale.summaryTies.explosive_off_rank).toBeUndefined();
            expect(stale.summaryTies.turnovers_off_rank).toBeUndefined(); // not a column of the every-team read's lists
            expect(stale.summaryTies.net_adj_epa_rank).toBe(stale.rankTies.net_adj_epa_rank);
            pool = [];
            const failed: any = await loadSeasonTeam(fakeAstro(), 'cfb');
            expect(failed.summaryTies).toEqual({});
        } finally {
            pool = rows;
        }
    }, 60_000);
});
