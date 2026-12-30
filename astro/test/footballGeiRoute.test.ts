/**
 * ACC-2026-0363 ('football-best-games'): the football game route reads a final's sdv-db game_excitement row before its
 * cache policy (routes/game.ts), as the 'final-score-first' chip does, and leaves it in Astro.locals for GamePage. A
 * failed read holds the page 5 minutes, a final not ingested yet (its first 3 days) an hour, anything else the year.
 * The harness is test/finalScore.test.ts's: the real ESPN header and processor payload, the Data API answered here.
 */
import { describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

const net = vi.hoisted(() => ({ urls: [] as string[], rows: (_u: URL): any[] | number | 'hang' => [], process: null as any }));
const espn = vi.hoisted(() => ({ page: null as any, regressed: false }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => ({ page: espn.page, regressed: espn.regressed, reason: espn.regressed ? 'test' : null }),
}));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => {
        const u = new URL(String(url));
        net.urls.push(u.toString());
        if (u.pathname.endsWith('/process')) return new Response(JSON.stringify(net.process), { status: 200, headers: { 'content-type': 'application/json' } });
        if (u.pathname.endsWith('/meta')) return new Response(JSON.stringify({ datasets: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
        const r = u.pathname.endsWith('/game_excitement') ? net.rows(u) : [];
        if (r === 'hang') return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
        if (typeof r === 'number') return new Response('{"detail":"boom"}', { status: r });
        return new Response(JSON.stringify({ data: r }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

// Real, offline /process payloads (finalScore.test.ts's): CMU 30 at OKST 27 (2016), JAX 34 at CLE 10 (2026), both final.
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'usage-nfl-401872922.json.gz' } as const;
const YEAR = 60 * 60 * 24 * 7 * 52;
const row = (id: string) => ({ game_id: Number(id), season: 2016, gei: 4.2, lead_changes: 3, max_swing_pts: 31.5, completed: true, gei_rank: 40, gei_pct: 0.9, gei_n: 800 });

async function run(league: 'cfb' | 'nfl', on: boolean, rows: () => any[] | number | 'hang', date?: string, opts: { live?: boolean; regressed?: boolean } = {}) {
    const game = loadGzJson(FIXTURES[league]);
    if (date) game.header.competitions[0].date = date;
    if (opts.live) game.header.competitions[0].status.type.completed = false;
    espn.regressed = opts.regressed ?? false;
    espn.page = { gameId: Number(game.header.id), gamepackageJSON: { header: game.header } };
    net.urls = [];
    net.process = game;
    net.rows = () => rows();
    const headers = new Headers();
    const cacheCalls: unknown[] = [];
    const locals: any = { league, flagOverrides: { 'football-best-games': on, 'final-score-first': false } };
    const astro: any = { params: { id: String(game.header.id) }, locals, url: new URL('https://gameonpaper.com/'), response: { headers },
        cache: { set: (v: unknown) => cacheCalls.push(v) }, redirect: (l: string) => l };
    const { loadGameRoute } = await import('../src/routes/game');
    const r: any = await loadGameRoute(astro, league);
    expect(r.game, 'the fixture loaded').toBeTruthy();
    const asked = net.urls.filter((u) => u.includes('/game_excitement?')).map((u) => new URL(u));
    return { id: String(game.header.id), locals, cache: cacheCalls.at(-1) as any, asked, headers };
}

describe("the football game route's game_excitement read", () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] a row: one read of this game, left in the locals; the page keeps the year`, async () => {
            const id = loadGzJson(FIXTURES[league]).header.id;
            const r = await run(league, true, () => [row(id)]);
            expect(r.asked).toHaveLength(1);
            expect(r.asked[0].pathname).toMatch(new RegExp(`/${league}/game_excitement$`));
            expect(r.asked[0].searchParams.get('game_id')).toBe(r.id);
            expect(r.locals.gameExcitement).toMatchObject({ game_id: Number(r.id), lead_changes: 3 });
            expect(r.cache.maxAge).toBe(YEAR);
        });
        test(`[${league}] a foreign or repeated row takes the failure hold`, async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const other = loadGzJson(`best-games-${league}-2025.json.gz`).game_excitement[0];
            const id = loadGzJson(FIXTURES[league]).header.id;
            const matched = { ...other, game_id: Number(id) };
            for (const readings of [[other], [matched, matched]]) {
                const r = await run(league, true, () => readings);
                expect(r.asked[0].searchParams.get('limit')).toBe('2');
                expect(r.locals.gameExcitement).toBeNull();
                expect(r.cache.maxAge).toBe(5 * 60);
            }
        });
        test(`[${league}] flag off: no read, nothing in the locals, the year`, async () => {
            const r = await run(league, false, () => [row('1')]);
            expect(r.asked).toHaveLength(0);
            expect(r.locals.gameExcitement).toBeUndefined();
            expect(r.cache.maxAge).toBe(YEAR);
        });
        test(`[${league}] a failed read: no extras, and the page holds 5 minutes, not the year`, async () => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const r = await run(league, true, () => 500);
            expect(r.locals.gameExcitement).toBeNull();
            expect(r.cache.maxAge).toBe(5 * 60);
        });
        test(`[${league}] a final not ingested yet holds an hour in its first 3 days; an old one without a row, the year`, async () => {
            const fresh = await run(league, true, () => [], new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString());
            expect(fresh.locals.gameExcitement).toBeNull();
            expect(fresh.cache.maxAge).toBe(60 * 60);
            const old = await run(league, true, () => []);
            expect(old.cache.maxAge).toBe(YEAR);
        });
        test(`[${league}] a fresh final whose row is still open (completed false) holds an hour, with no extras`, async () => {
            const id = loadGzJson(FIXTURES[league]).header.id;
            const r = await run(league, true, () => [{ ...row(id), completed: false }], new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString());
            expect(r.asked).toHaveLength(1);
            expect(r.cache.maxAge).toBe(60 * 60);
        });
        test(`[${league}] a game ESPN does not mark completed is not read`, async () => {
            const r = await run(league, true, () => [row('1')], undefined, { live: true });
            expect(r.asked).toHaveLength(0);
            expect(r.locals.gameExcitement).toBeUndefined();
        });
    }
    test("a row whose season's postseason is not over holds the page until the rank settles, then the year", async () => {
        const id = loadGzJson(FIXTURES.nfl).header.id;
        const { rankSettlesAt } = await import('../src/utils/footballGei');
        const season = new Date().getUTCFullYear() - (new Date().getUTCMonth() < 2 ? 1 : 0);
        const r = await run('nfl', true, () => [{ ...row(id), season }]);
        const left = Math.ceil((rankSettlesAt(season) - Date.now()) / 1000);
        if (left > 0) expect(Math.abs(r.cache.maxAge - Math.max(3600, left))).toBeLessThan(5);
        else expect(r.cache.maxAge).toBe(YEAR);
    });
    test('a render that is never cached (a regressed ESPN payload) skips the read', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const r = await run('cfb', true, () => [row('1')], undefined, { regressed: true });
        expect(r.asked).toHaveLength(0);
        expect(r.headers.get('Cache-Control')).toBe('no-store');
    });
    test('a stalled Data API times out to the 5-minute hold instead of hanging the final page', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const t = Date.now();
        const r = await run('nfl', true, () => 'hang');
        expect(Date.now() - t).toBeLessThan(10_000);
        expect(r.locals.gameExcitement).toBeNull();
        expect(r.cache.maxAge).toBe(5 * 60);
    }, 20_000);
});
