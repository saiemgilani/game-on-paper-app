import { expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';
import type { AstroGlobal } from 'astro';

// First rows from the 2025 Ohio State and Kansas City SDV reads, captured
// 2026-12-21 with team_id=194/12 and order=-plays for the leader tables.
const samples: Record<'cfb' | 'nfl', {
    team_summaries: { team_id: number };
    passing: { player_id: string | number };
    rushing: { player_id: string | number };
    receiving: { player_id: string | number };
}> = loadGzJson('season-summary-leaders.json.gz');

let failure = '';
let fault: 'http' | 'wrong-season' | 'empty' | 'missing-field' | 'invalid-id' = 'http';
const seen: URL[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const u = new URL(url);
        const [, , league, table] = u.pathname.split('/');
        if (league === 'meta') return Response.json({ datasets: {} });
        const sample = samples[league as keyof typeof samples]?.[table as keyof typeof samples.cfb];
        if (!sample) return Response.json({ data: [] });
        seen.push(u);
        if (failure === table) {
            if (fault === 'http') return new Response('unavailable', { status: 502 });
            if (fault === 'empty') return Response.json({ data: [] });
            if (fault === 'missing-field') return Response.json({ data: [{ ...sample, plays: undefined, net_adj_epa: undefined }] });
            if (fault === 'invalid-id') return Response.json({ data: [{ ...sample, player_id: 'not-an-athlete' }] });
            return Response.json({ data: [{ ...sample, season: 2024 }] });
        }
        return Response.json({ data: [sample] });
    },
}));
vi.mock('astro:env/server', () => ({ getSecret: () => 'test' }));
vi.mock('cloudflare:workers', () => ({ env: { SDV_API_CACHE: { get: async () => null, put: async () => {} } } }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveSeasonOpponentSplits: async () => null,
    resolveEspnAthleteId: async () => null,
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id }),
}));


async function page(league: keyof typeof samples) {
    (await import('../src/resources/sdv')).clearPayloadMemo();
    const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
    const id = String(samples[league].team_summaries.team_id);
    const headers = new Headers();
    const set = vi.fn();
    const result = await loadSeasonTeam({
        params: { year: '2025', id },
        locals: { league, flagOverrides: { 'game-set-filter': false, 'season-target-tree': false, 'cfb-projected-schedule': false, 'vs-opponent': false } },
        url: new URL('https://gameonpaper.com/year/2025/team/' + id),
        cache: { set }, response: { headers },
    } as unknown as AstroGlobal, league);
    if ('notFound' in result) throw new Error('A summary outage must not hide the team');
    return { result, cache: headers.get('Cache-Control'), set };
}

for (const league of ['cfb', 'nfl'] as const) {
    test.each(['team_summaries', 'passing', 'rushing', 'receiving'])('%s failure and recovery for ' + league, async (table) => {
        seen.length = 0;
        failure = table;
        fault = 'http';
        const failed = await page(league);
        expect(failed.set).toHaveBeenCalledWith(false);
        expect(failed.cache).toBe('no-store');
        expect(failed.result.teamSummaries).toHaveLength(table === 'team_summaries' ? 0 : 1);
        expect(failed.result.passers).toHaveLength(table === 'passing' ? 0 : 1);
        expect(failed.result.rushers).toHaveLength(table === 'rushing' ? 0 : 1);
        expect(failed.result.receivers).toHaveLength(table === 'receiving' ? 0 : 1);
        expect(seen.every(u => u.searchParams.get('season') === '2025')).toBe(true);
        failure = '';
        const recovered = await page(league);
        expect(recovered.cache).not.toBe('no-store');
        expect(recovered.result.passers[0].player_id).toBe(samples[league].passing.player_id);
        expect(recovered.result.rushers).toEqual([samples[league].rushing]);
        expect(recovered.result.receivers).toEqual([samples[league].receiving]);
        expect(recovered.result.teamSummaries).toEqual([samples[league].team_summaries]);
    });

    test('an empty leader table differs from a wrong-season response for ' + league, async () => {
        failure = 'passing';
        fault = 'wrong-season';
        const wrong = await page(league);
        expect(wrong.cache).toBe('no-store');
        expect(wrong.result.passers).toEqual([]);
        fault = 'missing-field';
        const missing = await page(league);
        expect(missing.result.passers).toEqual([]);
        expect(missing.cache).toBe('no-store');
        fault = 'invalid-id';
        expect((await page(league)).result.passers).toEqual([]);
        fault = 'empty';
        const empty = await page(league);
        expect(empty.cache).not.toBe('no-store');
        expect(empty.result.passers).toEqual([]);
        failure = 'team_summaries';
        fault = 'missing-field';
        const team = await page(league);
        expect(team.cache).toBe('no-store');
        expect(team.result.teamSummaries).toEqual([]);
    });
}
