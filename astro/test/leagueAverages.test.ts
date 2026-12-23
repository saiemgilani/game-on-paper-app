import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// retrieveLeagueAverages goes through requestSDV -> wrappedFetch; the KV stub always misses.
const seen: string[] = [];
/** a URL part whose request never answers, whatever its signal, and one that answers a 503 */
let stalled = '';
let down = '';
let body: unknown = { count: 0, data: [] };
/** /v1/meta's ingest stamps; none by default, so a read has no pin */
let datasets: Record<string, string> | undefined;
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        seen.push(String(url));
        if (stalled && String(url).includes(stalled)) return new Promise<Response>(() => {});
        if (down && String(url).includes(down)) return new Response('busy', { status: 503 });
        const answer = datasets && String(url).includes('/meta') ? { datasets } : body;
        return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

beforeEach(() => { seen.length = 0; stalled = ''; down = ''; datasets = undefined; });
afterEach(() => { vi.useRealTimers(); });

const ROWS = [
    { season: 2025, level: 'fbs', entity: 'player', category: 'passing', metric: 'EPAplay', mean: 0.15, median: 0.14, sd: 0.1, n: 98, qualifier_min: 14 },
    { season: 2025, level: 'p4', entity: 'player', category: 'passing', metric: 'EPAplay', mean: 0.2, median: 0.19, sd: 0.1, n: 50, qualifier_min: 14 },
    { season: 2025, level: 'fbs', entity: 'team', category: 'team_summaries', metric: 'EPAplay_off', mean: 0.05, median: 0.04, sd: 0.08, n: 136, qualifier_min: null },
];

describe('retrieveLeagueAverages', () => {
    test('reads /v1/{league}/league_averages with the season and the given filters only', async () => {
        body = { count: ROWS.length, data: ROWS };
        const { retrieveLeagueAverages } = await import('../src/resources/sdv');
        const rows = await retrieveLeagueAverages(2025, { entity: 'player', category: 'passing' }, 'nfl');
        const url = new URL(seen.find(u => u.includes('/league_averages'))!);
        expect(url.pathname).toBe('/v1/nfl/league_averages');
        expect(url.searchParams.get('season')).toBe('2025');
        expect(url.searchParams.get('entity')).toBe('player');
        expect(url.searchParams.get('category')).toBe('passing');
        expect(url.searchParams.has('level')).toBe(false);
        expect(rows).toHaveLength(3);
    });

    // the average row is an extra on a public board: whichever step stalls (the ingest-stamp check comes before the
    // table's own request), the read gives up at five seconds, no earlier
    test.each(['/meta', '/league_averages'])('a stalled %s ends the read at five seconds', async (part) => {
        vi.resetModules(); // a fresh isolate: no ingest stamps held
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        stalled = part;
        const { retrieveLeagueAverages } = await import('../src/resources/sdv');
        let outcome = 'pending';
        void retrieveLeagueAverages(2025, { entity: 'team' }, 'nfl').then(() => { outcome = 'read'; }, (e) => { outcome = String(e); });
        // the cache key's hash is real async work, so let the read reach the stalled step before the clock moves (Date is
        // not faked: a busy machine gets ten real seconds, not a count of event-loop turns)
        const giveUp = Date.now() + 10_000;
        while (Date.now() < giveUp && !seen.some((u) => u.includes(part))) await new Promise((r) => setImmediate(r));
        expect(seen.some((u) => u.includes(part))).toBe(true);
        await vi.advanceTimersByTimeAsync(4_900);
        expect(outcome).toBe('pending');
        await vi.advanceTimersByTimeAsync(200);
        expect(outcome).toContain('timed out after 5000ms');
    }, 30_000);

    test('a failed read throws; a season with no averages is an empty answer', async () => {
        const { retrieveLeagueAverages } = await import('../src/resources/sdv');
        body = { count: 0, data: [] };
        expect(await retrieveLeagueAverages(2001, { entity: 'team' }, 'cfb')).toEqual([]);
        down = '/league_averages';
        await expect(retrieveLeagueAverages(2002, { entity: 'team' }, 'cfb')).rejects.toThrow();
    }, 30_000);
});

describe('prepareAveragesRead (the season boards\' frontmatter)', () => {
    const page = (on = true) => {
        const set: unknown[] = [];
        return { set, a: { locals: { flagOverrides: { 'leaderboards-v2': on } }, cache: { set: (c: unknown) => set.push(c) }, response: { headers: new Headers() } } as any };
    };
    test('a good or empty read is left to the route\'s cache; a failed one renders without averages, never cached', async () => {
        const { prepareAveragesRead } = await import('../src/routes/leaderboards');
        body = { count: ROWS.length, data: ROWS };
        const ok = page();
        expect(await prepareAveragesRead(ok.a, 'nfl', 2011, 'passing')).toHaveLength(3);
        const url = new URL(seen.find((u) => u.includes('/league_averages'))!);
        expect([url.searchParams.get('entity'), url.searchParams.get('category')]).toEqual(['player', 'passing']);
        body = { count: 0, data: [] };
        const empty = page();
        expect(await prepareAveragesRead(empty.a, 'nfl', 2012)).toEqual([]);
        expect(new URL(seen.findLast((u) => u.includes('/league_averages'))!).searchParams.get('category')).toBe('team_summaries');
        for (const p of [ok, empty]) {
            expect(p.set).toEqual([]);
            expect(p.a.response.headers.get('Cache-Control')).toBeNull();
        }
        down = '/league_averages';
        const failed = page();
        expect(await prepareAveragesRead(failed.a, 'nfl', 2013)).toEqual([]);
        expect(failed.set).toEqual([false]);
        expect(failed.a.response.headers.get('Cache-Control')).toBe('no-store');
    }, 30_000);
    test('flag off: no read', async () => {
        const { prepareAveragesRead } = await import('../src/routes/leaderboards');
        expect(await prepareAveragesRead(page(false).a, 'nfl', 2014)).toBeUndefined();
        expect(seen).toEqual([]);
    });
});

describe('prepareTeamRowsRead (a team board\'s rows, in the page\'s frontmatter)', () => {
    const page = (on = true) => {
        const set: unknown[] = [];
        return { set, a: { locals: { flagOverrides: { 'leaderboards-v2': on } }, cache: { set: (c: unknown) => set.push(c) }, response: { headers: new Headers() } } as any };
    };
    const reads = () => seen.filter((u) => u.includes('/team_summaries')).map((u) => new URL(u).searchParams.get('select')!.split(','));
    const TEAM = [{ team_id: 333, pos_team: 'Alabama', season: 2015, EPAplay_off: 0.2, EPAplay_off_rank: 3 }];
    test('rows: left to the route\'s cache, with the sample behind the sorted column', async () => {
        const { prepareTeamRowsRead } = await import('../src/routes/leaderboards');
        body = { count: 1, data: TEAM };
        const p = page();
        const read = await prepareTeamRowsRead(p.a, 'cfb', 2015, 'offensive', 'EPAplay_off');
        expect(read).toMatchObject({ rows: [{ team_id: 333 }], sample: 'EPAplay_off_n' });
        expect(reads()).toHaveLength(1);
        expect(reads()[0]).toContain('EPAplay_off_n');
        expect(p.set).toEqual([]);
        expect(p.a.response.headers.get('Cache-Control')).toBeNull();
    }, 30_000);
    test('a failed or an empty read: a blank board, read again without the sample, never cached', async () => {
        const { prepareTeamRowsRead } = await import('../src/routes/leaderboards');
        for (const [season, failing] of [[2016, true], [2017, false]] as const) {
            seen.length = 0;
            body = { count: 0, data: [] };
            down = failing ? '/team_summaries' : '';
            const p = page();
            const read = await prepareTeamRowsRead(p.a, 'cfb', season, 'offensive', 'EPAplay_off');
            expect(read?.rows).toEqual([]);
            expect(read?.sample).toBeUndefined();
            expect(reads().at(-1)).not.toContain('EPAplay_off_n');
            expect(p.set).toEqual([false]);
            expect(p.a.response.headers.get('Cache-Control')).toBe('no-store');
        }
    }, 30_000);
    test('a margin and an adjusted rating publish no sample, and an unknown sort is never asked for', async () => {
        const { readTeamRows } = await import('../src/routes/leaderboards');
        body = { count: 1, data: TEAM };
        for (const [category, metric] of [['differential', 'net_adj_epa'], ['offensive', 'adj_off_epa'], ['offensive', 'bogus']]) {
            expect((await readTeamRows('cfb', 2018, category, metric)).sample).toBeUndefined();
        }
        for (const c of ['net_adj_epa_n', 'adj_off_epa_n', 'bogus_n']) expect(reads().flat()).not.toContain(c);
    }, 30_000);
    test('flag off: no read', async () => {
        const { prepareTeamRowsRead } = await import('../src/routes/leaderboards');
        expect(await prepareTeamRowsRead(page(false).a, 'cfb', 2019, 'offensive', 'EPAplay_off')).toBeUndefined();
        expect(seen).toEqual([]);
    });
});

describe('preparePlayerRowsRead (a player board\'s rows, in the page\'s frontmatter)', () => {
    const page = (search = '') => {
        const set: unknown[] = [];
        return { set, a: { url: new URL(`https://gameonpaper.com/year/2015/players/passing${search}`), locals: {}, cache: { set: (c: unknown) => set.push(c) }, response: { headers: new Headers() } } as any };
    };
    test('rows are left to the route\'s cache; a failed or an empty read is never cached', async () => {
        const { preparePlayerRowsRead } = await import('../src/routes/leaderboards');
        body = { count: 1, data: [{ player_id: 1, season: 2015, team_id: 333, conference: 'SEC' }] };
        const ok = page();
        expect((await preparePlayerRowsRead(ok.a, 'cfb', 2015, 'passing', 'EPAplay'))?.rows).toHaveLength(1);
        const url = new URL(seen.find((u) => u.includes('/passing'))!);
        expect([url.searchParams.get('order'), url.searchParams.get('limit')]).toEqual(['EPAplay_rank', '150']);
        expect(ok.set).toEqual([]);
        expect(ok.a.response.headers.get('Cache-Control')).toBeNull();
        body = { count: 0, data: [] };
        for (const [season, part] of [[2016, '/passing'], [2017, '']] as const) {
            down = part;
            const p = page();
            expect((await preparePlayerRowsRead(p.a, 'cfb', season, 'passing', 'EPAplay'))?.rows).toEqual([]);
            expect(p.set).toEqual([false]);
            expect(p.a.response.headers.get('Cache-Control')).toBe('no-store');
        }
    }, 30_000);
    test('a filtered board reads the filter\'s own rows; one that fails is never cached', async () => {
        const { preparePlayerRowsRead } = await import('../src/routes/leaderboards');
        const read = (p: any, season: number, league: 'cfb' | 'nfl' = 'nfl') => preparePlayerRowsRead(p.a, league, season, 'passing', 'EPAplay');
        body = { count: 1, data: [{ player_id: 1, season: 2015, conference: 'AFC', division: 'AFC East' }] };
        const ok = page('?conference=afc-east');
        const board = await read(ok, 2015);
        expect(board?.board.filter.conference?.slug).toBe('afc-east');
        expect(board?.rows).toHaveLength(1);
        const { column, name } = board!.board.filter.conference!;
        expect(new URL(seen.find((u) => u.includes('/passing'))!).searchParams.get(column!)).toBe(name);
        expect(ok.set).toEqual([]);
        // a conference the season does not have is ignored: the whole board, and a failed read of it is not cached either
        for (const search of ['?conference=afc-east', '?conference=bogus']) {
            down = '/passing';
            const p = page(search);
            expect((await read(p, 2016))?.rows).toEqual([]);
            expect(p.set).toEqual([false]);
        }
    }, 30_000);
    test('the conference options did not come back: the asked filter is ignored, so the board is not cached', async () => {
        const { preparePlayerRowsRead } = await import('../src/routes/leaderboards');
        body = { count: 1, data: [{ player_id: 1, season: 2019 }] };
        down = '/team_summaries';
        const p = page('?conference=sec');
        const read = await preparePlayerRowsRead(p.a, 'cfb', 2019, 'passing', 'EPAplay');
        expect(read?.rows).toHaveLength(1);
        expect(read?.board.filter).toEqual({});
        expect(p.set).toEqual([false]);
    }, 30_000);
    test('one of a filter\'s several reads failed: the board is missing teams, so it is not cached', async () => {
        vi.resetModules(); // a fresh isolate: no ingest stamps held
        datasets = { 'cfb.passing': '2026-12-22', 'cfb.team_summaries': '2026-12-22' };
        body = { count: 1, data: [{ player_id: 1, season: 2010, team_id: 333, conference: 'SEC' }] };
        const { preparePlayerRowsRead } = await import('../src/routes/leaderboards');
        const read = async (part: string, season: number) => {
            down = part;
            const p = page('?tier=p5');
            const rows = (await preparePlayerRowsRead(p.a, 'cfb', season, 'passing', 'EPAplay'))?.rows;
            return { rows: rows?.length, set: p.set };
        };
        expect(await read('', 2010)).toEqual({ rows: 1, set: [] });
        expect(await read('conference=ACC', 2009)).toEqual({ rows: 1, set: [false] });
    }, 30_000);
    test('a week or a class: no read here', async () => {
        const { preparePlayerRowsRead } = await import('../src/routes/leaderboards');
        const read = (other = {}) => preparePlayerRowsRead(page().a, 'cfb', 2018, 'passing', 'EPAplay', other);
        expect(await read({ week: { weeks: [1], week: 1 } })).toBeUndefined();
        expect(await read({ playerClass: { playerClass: 'fr', ids: null } })).toBeUndefined();
        expect(seen).toEqual([]);
    });
});

describe('leagueAverageFor', () => {
    test('keys by category + metric within one level', async () => {
        const { indexLeagueAverages, leagueAverageFor } = await import('../src/utils/leagueAverages');
        const fbs = indexLeagueAverages(ROWS as any, 'fbs');
        expect(leagueAverageFor(fbs, 'passing', 'EPAplay')?.mean).toBe(0.15);
        expect(leagueAverageFor(fbs, 'team_summaries', 'EPAplay_off')?.n).toBe(136);
        expect(leagueAverageFor(indexLeagueAverages(ROWS as any, 'p4'), 'passing', 'EPAplay')?.n).toBe(50);
        expect(leagueAverageFor(fbs, 'passing', 'nope')).toBeUndefined();
    });
});

describe('leaderboards-v2 helpers', () => {
    test('leaderboardLevel: FBS for college, the league for the NFL', async () => {
        const { leaderboardLevel } = await import('../src/utils/leagueAverages');
        expect(leaderboardLevel('cfb')).toBe('fbs');
        expect(leaderboardLevel('nfl')).toBe('nfl');
    });
});

describe('retrieveTeamSummaries extraColumns (leaderboards-v2)', () => {
    const select = () => new URL(seen.find((u) => u.includes('/team_summaries'))!).searchParams.get('select')!.split(',');
    test('ride in the select as they are, with no _rank twin', async () => {
        body = { count: 0, data: [] };
        const { retrieveTeamSummaries } = await import('../src/resources/sdv');
        await retrieveTeamSummaries({ season: 2025, category: 'offensive', league: 'nfl', extraColumns: ['EPAplay_off_n'] });
        expect(select()).toContain('EPAplay_off_n');
        expect(select()).not.toContain('EPAplay_off_n_rank');
        expect(select()).toContain('EPAplay_off_rank');
    });
    test('none asked: no _n column in the select', async () => {
        body = { count: 0, data: [] };
        const { retrieveTeamSummaries } = await import('../src/resources/sdv');
        await retrieveTeamSummaries({ season: 2024, category: 'offensive', league: 'nfl' });
        expect(select().some((c) => c.endsWith('_n'))).toBe(false);
    });
});
