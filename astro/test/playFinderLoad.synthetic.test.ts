// Exercises the same queue and decoder as the hosted check. No API, cache, real team or credential.
import { afterEach, describe, expect, test, vi } from 'vitest';
import { DOCUMENT, PER_LEVEL, runLevel } from '../scripts/play-finder-load.mjs';
import { PLAY_FINDER_DOCUMENT, teamSeasonPlays } from '../src/features/playFinder/data';
import { findPlays, parsePlayFilter } from '../src/features/playFinder/filters';

const read = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', () => ({ requestSDVGraphQL: read }));
afterEach(() => { vi.unstubAllGlobals(); read.mockReset(); });

const host = 'https://offline.invalid';
const season = 2040;
const pageInfo = { hasNextPage: false };

function synthetic(team: number, games = 16, plays = 180) {
    return { data: { games: { pageInfo, nodes: Array.from({ length: games }, (_, game) => ({
        id: String(1001 + game), week: game + 1, seasonType: 'regular',
        homeTeamId: String(team), awayTeamId: String(team + 500),
        plays: { pageInfo, nodes: Array.from({ length: plays }, (_, n) => ({
            id: 'p' + n, number: n + 1, period: 1, offenseTeamId: String(team),
            type: n % 2 ? 'Pass Reception' : 'Rush', isPass: !!(n % 2), isRush: !(n % 2),
        })) },
    })) } } };
}

function decodeSeason(body: { data: unknown }, team: number, league: 'cfb' | 'nfl') {
    read.mockImplementationOnce(async (_doc, _vars, opts) => ({ data: opts.decode(body.data, host), stale: false }));
    return teamSeasonPlays(league, season, team, season + 1);
}

describe.each(['cfb', 'nfl'] as const)('%s offline Play Finder', (league) => {
    test.each([1, 5, 10])('%i in flight, distinct team seasons, all pass plays recovered', async (width) => {
        const teams = Array.from({ length: PER_LEVEL }, (_, i) => 91000 + width * 100 + i);
        const seen: number[] = [];
        let active = 0, peak = 0;
        vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
            expect(url).toBe(host + '/graphql');
            const { query, variables } = JSON.parse(String(init.body));
            expect(query).toBe(PLAY_FINDER_DOCUMENT);
            const team = Number(variables.team);
            expect(variables).toEqual({ league: league.toUpperCase(), team: String(team), season });
            seen.push(team);
            peak = Math.max(peak, ++active);
            await Promise.resolve();
            const body = synthetic(team);
            const result = await decodeSeason(body, team, league);
            const filter = parsePlayFilter(new URLSearchParams('team=' + team + '&type=pass'), { league, seasons: [season], teamIds: teams });
            expect(findPlays(result.data, team, filter)).toHaveLength(16 * 90);
            active--;
            return Response.json(body);
        });
        const report = await runLevel(width, teams, host, 'synthetic', league, season);
        expect(report.faults).toEqual([]);
        expect(report).toMatchObject({ requests: 10, maxPlays: 2880 });
        expect(seen).toEqual(teams);
        expect(peak).toBe(width);
        expect(DOCUMENT).toBe(PLAY_FINDER_DOCUMENT);
        for (const team of teams) expect(read).toHaveBeenCalledWith(DOCUMENT, { team: String(team), league: league.toUpperCase(), season }, expect.any(Object));
    });
});

test.each([
    [26, 1, 'more than 25 games'],
    [1, 301, 'game 1001 has more than 300 plays'],
] as const)('refuse %i games of %i plays even with a false next-page marker', async (games, plays, fault) => {
    const body = synthetic(91000, games, plays);
    vi.stubGlobal('fetch', async () => Response.json(body));
    const report = await runLevel(1, [91000], host, 'synthetic', 'cfb', season);
    expect(report.faults).toEqual(['team 91000: ' + fault]);
    await expect(decodeSeason(body, 91000, 'cfb')).rejects.toThrow(/limit/);
});

test('malformed nodes produce a failing report without dropping later results', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: { games: { nodes: {} } } }))
        .mockResolvedValueOnce(Response.json({ data: { games: { nodes: [null], pageInfo } } }))
        .mockResolvedValueOnce(Response.json(synthetic(91002, 25, 300)));
    vi.stubGlobal('fetch', fetch);
    const report = await runLevel(1, [91000, 91001, 91002], host, 'synthetic', 'nfl', season);
    expect(report).toMatchObject({ pass: false, requests: 3, maxPlays: 7500, faults: [
        'team 91000: no games list', 'team 91001: game 1 has no list of plays',
    ] });
});
