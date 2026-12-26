import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';

// The player page's identity, seasons, games and splits come from one Data API call,
// `GET /players/{id}/page` (sdv-db #440), and fall back to the four separate routes when it
// cannot answer. Every body here is the routes' own capture (fixtures/README.md); the /page
// body is those four put together, as sdv-db builds it from the same functions.
const fx = {
    cfb: JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString()),
    nfl: JSON.parse(readFileSync(new URL('./fixtures/player-nfl-16800-2024.json', import.meta.url)).toString()),
};
type L = keyof typeof fx;
const ID = { cfb: '4433971', nfl: '16800' } as const;
const NOT_FOUND = '{"detail":"Not Found"}';

const calls: string[] = [];
/** the /page answer: null = the captures put together */
let page: ((league: L, season: string | null) => Response | Promise<Response>) | null = null;
const down = new Set<string>();
let summariesDown = false;
let missing = false;

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const u = new URL(String(url));
        const m = u.pathname.match(/^\/v1\/(cfb|nfl)\/players\/(\d+)(?:\/(page|seasons|games|splits))?$/);
        if (summariesDown && u.pathname.endsWith('/team_summaries')) return new Response('upstream error', { status: 500 });
        if (!m) return Response.json({ data: [] }); // the ladders, team summaries, /v1/meta
        const league = m[1] as L, route = m[3] ?? 'identity', season = u.searchParams.get('season');
        calls.push(route);
        if (route === 'page' && page) return page(league, season);
        if (missing) return Response.json({ detail: `no ${league} player with ESPN id ${m[2]}` }, { status: 404 });
        if (down.has(route)) return new Response('upstream error', { status: 500 });
        const f = fx[league];
        if (route === 'page') return Response.json({
            league, espn_id: m[2], season: season && Number(season), player: f.identity, seasons: f.seasons.data,
            games: season === '2024' ? f.games.data : [], splits: season === '2024' ? f.splits.data : [],
        });
        if ((route === 'games' || route === 'splits') && season !== '2024') return Response.json({ ...f[route], data: [] }); // the captures' season
        return Response.json(f[route]);
    },
}));

/** the page's cache policy: what the route last set */
let kept: unknown;
const prepare = async (league: L, search = '?season=2024', id: string = ID[league]) => {
    const { preparePlayer } = await import('../src/routes/player');
    const headers = new Headers();
    kept = undefined;
    const astro: any = { params: { id }, url: new URL(`https://gameonpaper.com/players/${id}${search}`), locals: {}, cache: { set: (v: unknown) => { kept = v; } }, response: { headers } };
    const prep: any = await preparePlayer(astro, league);
    return { prep, noStore: headers.get('Cache-Control') === 'no-store' };
};

beforeEach(() => {
    calls.length = 0; page = null; down.clear(); missing = false; summariesDown = false;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe.each(['cfb', 'nfl'] as const)('%s', (league) => {
    test.each(['?season=2024', ''])('one call, and exactly what the four reads give (%s)', async (search) => {
        const one = await prepare(league, search);
        expect(calls).toEqual(['page']);
        page = () => new Response(NOT_FOUND, { status: 404 });
        calls.length = 0;
        const four = await prepare(league, search);
        expect(calls.sort()).toEqual(search ? ['games', 'identity', 'page', 'seasons', 'splits'] : ['identity', 'page', 'seasons']);
        expect(one).toEqual(four);
        expect(one.prep.player.name).toBe(fx[league].identity.name);
        expect(one.prep.sections.seasonRows).toEqual(fx[league].seasons.data);
        expect(one.prep.sections.games).toEqual(search ? fx[league].games.data : []);
        expect(one.prep.sections.splits).toEqual(search ? fx[league].splits.data : []);
        expect(one.noStore).toBe(false);
    });

    test('no such player: the 404 page after that one call, not cached', async () => {
        missing = true;
        expect(await prepare(league)).toEqual({ prep: { notFound: true }, noStore: true });
        expect(calls).toEqual(['page']);
    });
});

const body = (over: object) => ({ league: 'cfb', player: fx.cfb.identity, seasons: [], games: [], splits: [], ...over });
test.each<[string, () => Response | Promise<Response>]>([
    ['the API does not serve the route yet', () => new Response(NOT_FOUND, { status: 404 })],
    ['a 500', () => new Response('error', { status: 500 })],
    ['a timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['not JSON', () => new Response('<html></html>')],
    ['no identity', () => Response.json(body({ player: null }))],
    ['a section missing', () => Response.json(body({ splits: undefined }))],
    ['rows that are not objects', () => Response.json(body({ games: [null] }))],
])('%s: the separate reads answer, and the page is whole and cacheable', async (_name, answer) => {
    page = answer;
    const { prep, noStore } = await prepare('cfb');
    expect(prep.sections.games).toEqual(fx.cfb.games.data);
    expect(prep.sections.splits).toEqual(fx.cfb.splits.data);
    expect(noStore).toBe(false);
});

test('when the one call fails, a section that is down still degrades alone, and a down identity is still a 503', async () => {
    page = () => new Response('error', { status: 500 });
    down.add('games');
    const { prep, noStore } = await prepare('cfb');
    expect(prep.sections.failed.games).toBe(true);
    expect(prep.sections.splits).toEqual(fx.cfb.splits.data);
    expect(noStore).toBe(true);
    down.add('identity');
    expect(await prepare('cfb')).toEqual({ prep: { unavailable: true }, noStore: true });
});

test('a season outside the league\'s list never asks for the page: any four digits would be a play-by-play query each', async () => {
    expect((await prepare('cfb', '?season=1899')).prep).toEqual({ notFound: true });
    expect(calls).toEqual(['identity']);
});

test('the read is bounded at 4 s, under the separate reads\' 10 s', async () => {
    const made = vi.spyOn(AbortSignal, 'timeout');
    await prepare('cfb', '');
    const { PLAYER_PAGE_TIMEOUT_MS } = await import('../src/resources/sdv');
    expect(PLAYER_PAGE_TIMEOUT_MS).toBe(4_000);
    expect(made.mock.calls.map(([ms]) => ms)).toContain(4_000);
});

describe.each(['cfb', 'nfl'] as const)('%s: how long the page is kept', (league) => {
    const DAYS_3 = 3 * 86_400;
    test.each([['?season=2024', DAYS_3], ['', DAYS_3], ['?season=2026', 3_600]])('%s: %i seconds, cleared by an ingest', async (search, maxAge) => {
        // the capture's player, given a row this season too
        page = (l, season) => Response.json({ player: { ...fx[l].identity, seasons: [...fx[l].identity.seasons, 2026] }, seasons: fx[l].seasons.data,
            games: season === '2024' ? fx[l].games.data : [], splits: season === '2024' ? fx[l].splits.data : [] });
        const { noStore } = await prepare(league, search);
        expect(noStore).toBe(false);
        expect(kept).toEqual({ maxAge, swr: 6 * 3_600, tags: ['player'] });
        const { SUMMARY_PAGE_TAGS } = await import('../src/utils/pagePurge');
        expect(SUMMARY_PAGE_TAGS).toContain('player');
    });
    test('the separate reads: an hour, since their stored copies outlive an ingest', async () => {
        page = () => new Response('error', { status: 500 });
        expect((await prepare(league)).noStore).toBe(false);
        expect(kept).toEqual({ maxAge: 3_600, swr: 6 * 3_600, tags: ['player'] });
    });
    test('a failed team-context read: served, not kept', async () => {
        summariesDown = true;
        const { prep, noStore } = await prepare(league);
        expect(prep.sections.games).toEqual(fx[league].games.data);
        expect(prep.sections.teamRows).toEqual([]);
        expect(noStore).toBe(true);
        expect(kept).toBe(false);
    });
});
