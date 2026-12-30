import '../helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ProcessorError } from '../../src/resources/python';

const sched = vi.fn(), rows = vi.fn(), proc = vi.fn(), espn = vi.fn(), excitement = vi.fn();
vi.mock('../../src/resources/nbaGames', () => ({ retrieveNbaSchedule: (...a: unknown[]) => sched(...a), retrieveNbaGameRows: (...a: unknown[]) => rows(...a), retrieveNbaProcessedGame: (...a: unknown[]) => proc(...a), retrieveGameExcitement: (...a: unknown[]) => excitement(...a) }));
const ladder = vi.fn();
vi.mock('../../src/resources/geiLadder', () => ({ retrieveGeiLadder: (...a: unknown[]) => ladder(...a) }));
vi.mock('../../src/resources/espn', async (orig) => ({ ...(await orig<typeof import('../../src/resources/espn')>()), retrieveGamePageGuarded: (...a: unknown[]) => espn(...a) }));
const poe = vi.fn(), info = vi.fn(), story = vi.fn(), situational = vi.fn(), expectedPts = vi.fn();
vi.mock('../../src/resources/shotQuality', async (orig) => ({ ...(await orig<typeof import('../../src/resources/shotQuality')>()), retrieveGameShotQuality: (...a: unknown[]) => poe(...a) }));
vi.mock('../../src/resources/gameInfo', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameInfo')>()), retrieveGameInfo: (...a: unknown[]) => info(...a) }));
vi.mock('../../src/resources/gameStory', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameStory')>()), retrieveGameStory: (...a: unknown[]) => story(...a) }));
vi.mock('../../src/resources/teamGrid', async (orig) => ({ ...(await orig<typeof import('../../src/resources/teamGrid')>()), retrieveTeamGridGame: (...a: unknown[]) => situational(...a) }));
vi.mock('../../src/resources/gameExpected', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameExpected')>()), retrieveGameExpected: (...a: unknown[]) => expectedPts(...a) }));
const pushed: any[] = [];
let store: any;
vi.mock('../../src/utils/telemetry', async (orig) => ({ ...(await orig<typeof import('../../src/utils/telemetry')>()), gopStorage: { getStore: () => store } }));

const read = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/nba/${name}.json`, import.meta.url)).toString());
const api = () => read('game_401766458_api');
const procJson = () => read('game_401766458_processor');
function fakeAstro(id: string, flags: Record<string, boolean> = {}) {
    const cache: unknown[] = []; const headers = new Headers();
    // 'game-story' is on and adds its own read (its fallback and outage handling are in test/gameStoryRead.test.ts): off here, so
    // each cache decision below is the payload's alone
    return { astro: { params: { id }, url: new URL(`https://gameonpaper.com/nba/game/${id}`), locals: { flagOverrides: { 'game-story': false, ...flags } } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers } } as any, cache, headers };
}
const espnPage = (name: string, completed: boolean, regressed = false) => ({ page: { gameId: 401766458, gamepackageJSON: { header: { competitions: [{ date: '2025-04-15T23:30Z', status: { type: { name, completed } }, competitors: [] }] } } }, regressed, reason: 'older' });

beforeEach(() => { [sched, rows, proc, espn, excitement, poe, info, story, situational, expectedPts, ladder].forEach((f) => f.mockReset()); pushed.length = 0; store = { events: pushed, render_outcome: 'ok' }; });

describe('prepareNbaGame', () => {
    test('an ingested final renders from the Data API with no ESPN call at all', async () => {
        sched.mockResolvedValueOnce(api().schedule[0]); rows.mockResolvedValueOnce(api());
        espn.mockRejectedValue(new Error('cdn down'));
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        const r = await prepareNbaGame(astro);
        expect('game' in r && r.game.source === 'data_api').toBe(true);
        expect(espn).not.toHaveBeenCalled(); expect(proc).not.toHaveBeenCalled();
        expect((cache[0] as any).maxAge).toBeGreaterThan(60 * 60 * 24 * 300);
        expect((cache[0] as any).tags).toContain('nba');
    });
    test("'bball-gei': off reads no excitement; on, its row makes the GEI, no row holds the page an hour, a failed read keeps it uncached", async () => {
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const YEAR_PLUS = 60 * 60 * 24 * 300;
        sched.mockResolvedValue(api().schedule[0]); rows.mockImplementation(async () => api());
        const off = fakeAstro('401766458');
        const r0 = await prepareNbaGame(off.astro);
        expect(excitement).not.toHaveBeenCalled(); expect(ladder).not.toHaveBeenCalled();
        expect(r0).not.toHaveProperty('geiLadder');
        expect('game' in r0 && r0.game.excitement).toBeUndefined();
        expect((off.cache[0] as any).maxAge).toBeGreaterThan(YEAR_PLUS);
        const row = read('game_excitement')['nba/401766458'];
        excitement.mockResolvedValueOnce(row);
        const steps = { season: 2025, steps: [{ GEI: 1 }] };
        ladder.mockResolvedValueOnce(steps);
        const on = fakeAstro('401766458', { 'bball-gei': true });
        const r1 = await prepareNbaGame(on.astro);
        expect(excitement).toHaveBeenCalledWith('401766458', 'nba');
        expect('game' in r1 && r1.game.source === 'data_api' && r1.game.excitement).toEqual({ gei: 2.9206783403607113, leadChanges: 7, maxSwingPts: 10.351753234863281, completed: true });
        expect(on.cache).toHaveLength(1); expect((on.cache[0] as any).maxAge).toBeGreaterThan(YEAR_PLUS);
        // ACC-2026-0628: the number is shaded against its own season's games
        expect(ladder.mock.calls).toEqual([['nba', 2025]]); expect('game' in r1 && r1.geiLadder).toEqual(steps);
        // a failed ladder read costs the shade alone, on a page that is not held
        excitement.mockResolvedValueOnce(row); ladder.mockRejectedValueOnce(new Error('down'));
        const plain = fakeAstro('401766458', { 'bball-gei': true });
        const rl = await prepareNbaGame(plain.astro);
        expect('game' in rl && rl.game.excitement).toBeTruthy(); expect('game' in rl && rl.geiLadder).toBeNull();
        expect(plain.cache.at(-1)).toBe(false); expect(plain.headers.get('Cache-Control')).toBe('no-store');
        ladder.mockClear();
        excitement.mockResolvedValueOnce([]);
        const none = fakeAstro('401766458', { 'bball-gei': true });
        const r2 = await prepareNbaGame(none.astro);
        expect('game' in r2 && r2.game.source === 'data_api' && r2.game.excitement).toBeUndefined();
        expect(none.cache).toHaveLength(1); expect(none.cache[0]).toMatchObject({ maxAge: 3600, tags: expect.arrayContaining(['nba', 'game-completed']) });
        // a row the line draws no GEI from (not taken to the result, or no index) is the same hour, though it maps
        for (const bad of [{ completed: false }, { gei: null }]) {
            excitement.mockResolvedValueOnce([{ ...row[0], ...bad }]);
            const partial = fakeAstro('401766458', { 'bball-gei': true });
            const rp = await prepareNbaGame(partial.astro);
            expect('game' in rp && rp.game.excitement).toBeTruthy();
            expect(partial.cache).toHaveLength(1); expect((partial.cache[0] as any).maxAge).toBe(3600);
        }
        // no index to draw, no ladder read
        expect(ladder).not.toHaveBeenCalled();
        excitement.mockResolvedValueOnce(null);
        const failed = fakeAstro('401766458', { 'bball-gei': true });
        const r3 = await prepareNbaGame(failed.astro);
        expect('game' in r3 && r3.game.source === 'data_api').toBe(true);
        expect(failed.cache).toEqual([false]); expect(failed.headers.get('Cache-Control')).toBe('no-store');
        expect(proc).not.toHaveBeenCalled(); expect(espn).not.toHaveBeenCalled();
        expect(store.render_outcome).toBe('ok');
    });
    test("the final's panels read beside its shot quality, not after it", async () => {
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        sched.mockResolvedValue(api().schedule[0]); rows.mockResolvedValue(api());
        let answer!: (v: unknown[]) => void;
        poe.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
        info.mockResolvedValue(null); story.mockResolvedValue(null);
        const { astro } = fakeAstro('401766458', { 'bball-poe': true, 'bball-game-info': true, 'game-story': true });
        const page = prepareNbaGame(astro);
        // shot quality has not answered: the panels' reads are out already
        await vi.waitFor(() => { expect(poe).toHaveBeenCalled(); expect(info).toHaveBeenCalled(); expect(story).toHaveBeenCalled(); });
        answer([]);
        const r = await page;
        expect('game' in r && r.poe).toEqual({});
        expect('game' in r && r.info).toBeNull();
    });
    test('a truncated pbp falls through to the processor, logs degraded, and is not cached for a year', async () => {
        const bad = api(); bad.pbp = bad.pbp.slice(0, 100);
        sched.mockResolvedValueOnce(bad.schedule[0]); rows.mockResolvedValueOnce(bad);
        espn.mockResolvedValueOnce(espnPage('STATUS_FINAL', true)); proc.mockResolvedValueOnce(procJson());
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458');
        const r = await prepareNbaGame(astro);
        expect('game' in r && r.game.source === 'processor').toBe(true);
        expect(pushed.some((e) => e.table === 'error_log' && /sanity gate/.test(e.row.message))).toBe(true);
        expect(store.render_outcome).toBe('degraded');
        expect(cache).toEqual([false]); expect(headers.get('Cache-Control')).toBe('no-store');
    });
    test('a last-play score far from the final also falls through', async () => {
        const bad = api(); bad.pbp[bad.pbp.length - 1] = { ...bad.pbp[bad.pbp.length - 1], home_score: 90 };
        sched.mockResolvedValueOnce(bad.schedule[0]); rows.mockResolvedValueOnce(bad);
        espn.mockResolvedValueOnce(espnPage('STATUS_FINAL', true)); proc.mockResolvedValueOnce(procJson());
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const r = await prepareNbaGame(fakeAstro('401766458').astro);
        expect('game' in r && r.game.source === 'processor').toBe(true);
        expect(store.render_outcome).toBe('degraded');
    });
    test('a processor-served final is cached one day with the nba tag', async () => {
        sched.mockRejectedValueOnce(new Error('503'));
        espn.mockResolvedValueOnce(espnPage('STATUS_FINAL', true)); proc.mockResolvedValueOnce(procJson());
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        const r = await prepareNbaGame(astro);
        expect('game' in r && r.game.source === 'processor').toBe(true);
        expect((cache[0] as any).maxAge).toBe(86400); expect((cache[0] as any).tags).toContain('nba');
    });
    test('a scheduled game is the pregame state', async () => {
        sched.mockResolvedValueOnce({ ...api().schedule[0], status_type_completed: false, status_type_name: 'STATUS_SCHEDULED' });
        espn.mockResolvedValueOnce(espnPage('STATUS_SCHEDULED', false));
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        const r = await prepareNbaGame(astro);
        expect('pregame' in r).toBe(true); expect(proc).not.toHaveBeenCalled(); expect(rows).not.toHaveBeenCalled();
        expect((cache[0] as any).tags).toContain('nba');
    });
    test('a live game goes to the processor on the NBA refresh rate, not the football SEASON_MODE', async () => {
        sched.mockResolvedValueOnce(null);
        espn.mockResolvedValueOnce(espnPage('STATUS_IN_PROGRESS', false)); proc.mockResolvedValueOnce(procJson());
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        const r = await prepareNbaGame(astro);
        expect('game' in r).toBe(true);
        expect(cache[0]).toMatchObject({ maxAge: 60, swr: 120 });
        expect((cache[0] as any).tags).toEqual(expect.arrayContaining(['game-in-progress', 'nba']));
    });
    test('no ESPN page and no Data API row is not found', async () => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce({ page: null, regressed: false });
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458');
        expect(await prepareNbaGame(astro)).toEqual({ notFound: true });
        expect(cache).toEqual([false]); expect(headers.get('Cache-Control')).toBe('no-store');
    });
    test('a processor 404 is the pregame state', async () => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage('STATUS_IN_PROGRESS', false)); proc.mockRejectedValueOnce(new ProcessorError(404, 'no plays'));
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const r = await prepareNbaGame(fakeAstro('401766458').astro);
        expect('pregame' in r).toBe(true);
    });
    test('any other processor failure is unavailable and uncacheable', async () => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage('STATUS_IN_PROGRESS', false)); proc.mockRejectedValueOnce(new ProcessorError(502, 'bad'));
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458');
        expect(await prepareNbaGame(astro)).toEqual({ unavailable: true });
        expect(cache).toEqual([false]); expect(headers.get('Cache-Control')).toBe('no-store');
    });
    test('a regressed ESPN payload is rendered but logged degraded and never cached', async () => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage('STATUS_IN_PROGRESS', false, true)); proc.mockResolvedValueOnce(procJson());
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458');
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(store.render_outcome).toBe('degraded');
        expect(cache).toEqual([false]); expect(headers.get('Cache-Control')).toBe('no-store');
    });
    test('a malformed id is not found with no reads', async () => {
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        for (const id of ['abc', '12', '4017664580000000', "401766458'"]) expect(await prepareNbaGame(fakeAstro(id).astro)).toEqual({ notFound: true });
        expect(sched).not.toHaveBeenCalled(); expect(espn).not.toHaveBeenCalled();
    });
});

describe('fix round 1', () => {
    const proc200 = () => { espn.mockResolvedValueOnce(espnPage('STATUS_FINAL', true)); proc.mockResolvedValueOnce(procJson()); };
    test('a missing middle period falls through even when the last play looks final', async () => {
        const bad = api(); bad.pbp = bad.pbp.filter((p: any) => p.period_number !== 2);
        sched.mockResolvedValueOnce(bad.schedule[0]); rows.mockResolvedValueOnce(bad); proc200();
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const r = await prepareNbaGame(fakeAstro('401766458').astro);
        expect('game' in r && r.game.source === 'processor').toBe(true);
        expect(pushed.some((e) => /period 2/.test(e.row.message))).toBe(true);
    });
    test('a header-less ESPN page is not found and uncacheable', async () => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce({ page: { gameId: 1, gamepackageJSON: {} }, regressed: false });
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        expect(await prepareNbaGame(astro)).toEqual({ notFound: true });
        expect(cache).toEqual([false]);
    });
    test('a gate fall-through is uncacheable even with no telemetry store', async () => {
        store = undefined;
        const bad = api(); bad.pbp = bad.pbp.slice(0, 100);
        sched.mockResolvedValueOnce(bad.schedule[0]); rows.mockResolvedValueOnce(bad); proc200();
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(cache).toEqual([false]);
    });
    test('an adapter throw falls through with a degraded row and no year-long cache', async () => {
        const mod = await import('../../src/resources/nbaGame');
        const spy = vi.spyOn(mod, 'fromDataApi').mockImplementationOnce(() => { throw new Error('boom'); });
        sched.mockResolvedValueOnce(api().schedule[0]); rows.mockResolvedValueOnce(api()); proc200();
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        const r = await prepareNbaGame(astro);
        spy.mockRestore();
        expect('game' in r && r.game.source === 'processor').toBe(true);
        expect(pushed.some((e) => /adapter: boom/.test(e.row.message))).toBe(true);
        expect(cache).toEqual([false]);
    });
    test('rows rejecting on a completed schedule row falls through to the processor', async () => {
        sched.mockResolvedValueOnce(api().schedule[0]); rows.mockRejectedValueOnce(new Error('503')); proc200();
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        expect('game' in (await prepareNbaGame(fakeAstro('401766458').astro))).toBe(true);
    });
    test('the processor-404 pregame path carries the cache policy; a regressed pregame is uncacheable', async () => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage('STATUS_IN_PROGRESS', false)); proc.mockRejectedValueOnce(new ProcessorError(404, 'x'));
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        let t = fakeAstro('401766458');
        await prepareNbaGame(t.astro);
        expect(t.cache[0]).toMatchObject({ maxAge: 60, swr: 120 });
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage('STATUS_SCHEDULED', false, true));
        t = fakeAstro('401766458');
        expect('pregame' in (await prepareNbaGame(t.astro))).toBe(true);
        expect(t.cache).toEqual([false]);
    });
});

describe('final review', () => {
    test('a processor 404 on a game ESPN calls final is unavailable, never a cached pregame', async () => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage('STATUS_FINAL', true)); proc.mockRejectedValueOnce(new ProcessorError(404, 'KeyError'));
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458');
        expect(await prepareNbaGame(astro)).toEqual({ unavailable: true });
        expect(cache).toEqual([false]); expect(headers.get('Cache-Control')).toBe('no-store');
    });
    test('a live payload served after ESPN calls the game final is rendered but not cached', async () => {
        const live = procJson(); live.status = { ...live.status, completed: false, name: 'STATUS_IN_PROGRESS' };
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(espnPage('STATUS_FINAL', true)); proc.mockResolvedValueOnce(live);
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(cache).toEqual([false]);
    });
    test('a failed rows read on an ingested final is logged degraded and the fall-through is not cached', async () => {
        sched.mockResolvedValueOnce(api().schedule[0]); rows.mockRejectedValueOnce(new Error('timeout'));
        espn.mockResolvedValueOnce(espnPage('STATUS_FINAL', true)); proc.mockResolvedValueOnce(procJson());
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(pushed.some((e) => /rows read failed: timeout/.test(e.row.message))).toBe(true);
        expect(store.render_outcome).toBe('degraded');
        expect(cache).toEqual([false]);
    });
    test('a stringified "True" completed flag still takes the Data API path, read as completed', async () => {
        const s = api(); s.schedule[0] = { ...s.schedule[0], status_type_completed: 'True' };
        sched.mockResolvedValueOnce(s.schedule[0]); rows.mockResolvedValueOnce(s);
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const r = await prepareNbaGame(fakeAstro('401766458').astro);
        expect('game' in r && r.game.source === 'data_api' && r.game.status.completed).toBe(true);
        expect(espn).not.toHaveBeenCalled();
    });
    test('an ESPN outage is unavailable, not a 404', async () => {
        // what the guard really returns on a failed fetch with an empty KV: it never throws
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce({ page: null, regressed: false, reason: null, fetchFailed: true });
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        expect(await prepareNbaGame(astro)).toEqual({ unavailable: true });
        expect(cache).toEqual([false]);
    });
    test("an outage served from KV's last copy is rendered, logged degraded, and not cached", async () => {
        sched.mockResolvedValueOnce(null);
        espn.mockResolvedValueOnce({ ...espnPage('STATUS_IN_PROGRESS', false), reason: 'pulled cached content due to ESPN fetch error', fetchFailed: true });
        proc.mockResolvedValueOnce(procJson());
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458');
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(store.render_outcome).toBe('degraded');
        expect(cache).toEqual([false]);
    });
});

describe('a failed decorative read stays uncacheable', () => {
    // an ingested final with Game info and the game story on: a later panel's season window (the story's, for a recent final
    // with no row; Game info's, on paths its `failed` check cannot see) must not re-enable a page a failed read made uncacheable
    const panels = { 'bball-poe': true, 'bball-game-info': true, 'game-story': true };
    const recent = () => vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2025-04-16T03:00Z') });
    afterEach(() => vi.useRealTimers());
    const ingested = () => { sched.mockResolvedValueOnce(api().schedule[0]); rows.mockResolvedValueOnce(api()); info.mockResolvedValueOnce({}); story.mockResolvedValueOnce(null); };
    test('a failed POE read is no-store even after the story sets the season window', async () => {
        recent(); ingested(); poe.mockRejectedValueOnce(new Error('timeout'));
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458', panels);
        const r = await prepareNbaGame(astro);
        expect('game' in r && r.game.source === 'data_api').toBe(true);
        expect(story).toHaveBeenCalled();
        expect(cache.at(-1)).toBe(false); expect(headers.get('Cache-Control')).toBe('no-store');
    });
    test('a failed situational-rows read is no-store even after Game info sets the season window', async () => {
        // `counted` never reaches the prep, so Game info's `failed` check cannot see this null and sets the season window
        recent(); ingested(); poe.mockResolvedValueOnce([]);
        situational.mockRejectedValueOnce(new Error('timeout')); expectedPts.mockResolvedValueOnce({ home: null, away: null });
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458', { ...panels, 'game-story': false, 'bball-situational-box': true });
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(situational).toHaveBeenCalled(); expect(info).toHaveBeenCalled();
        expect(cache.at(-1)).toBe(false); expect(headers.get('Cache-Control')).toBe('no-store');
    });
    test('a POE read that worked keeps the season window', async () => {
        recent(); ingested(); poe.mockResolvedValueOnce([]);
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache, headers } = fakeAstro('401766458', panels);
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(cache).not.toContain(false); expect(headers.get('Cache-Control')).toBeNull();
        expect((cache.at(-1) as any).maxAge).toBe(6 * 60 * 60);
    });
    test("'bball-gei': a final with no excitement row keeps its hour after Game info sets the season window", async () => {
        recent(); sched.mockResolvedValueOnce(api().schedule[0]); rows.mockResolvedValueOnce(api()); info.mockResolvedValueOnce({});
        excitement.mockResolvedValueOnce([]);
        const { prepareNbaGame } = await import('../../src/routes/nba/game');
        const { astro, cache } = fakeAstro('401766458', { 'bball-gei': true, 'bball-game-info': true });
        expect('game' in (await prepareNbaGame(astro))).toBe(true);
        expect(info).toHaveBeenCalled();
        expect(cache.length).toBeGreaterThan(1); expect(cache.at(-1)).toMatchObject({ maxAge: 60 * 60, swr: 0 });
    });
});

describe('setCache', () => {
    test('uncacheable sticks for the request, and a later set keeps the shortest maxAge', async () => {
        const { setCache, uncacheable, seasonCache, playerCache } = await import('../../src/routes/basketball/cache');
        let t = fakeAstro('1');
        setCache(t.astro, playerCache('nba')); setCache(t.astro, seasonCache('nba'));
        expect(t.cache.map((c: any) => c.maxAge)).toEqual([3600, 3600]);
        expect((t.cache[1] as any).swr).toBe(6 * 60 * 60);
        t = fakeAstro('1');
        uncacheable(t.astro); setCache(t.astro, seasonCache('nba'));
        expect(t.cache).toEqual([false]); expect(t.headers.get('Cache-Control')).toBe('no-store');
        // another request (its own locals) starts fresh
        t = fakeAstro('1');
        setCache(t.astro, seasonCache('nba'));
        expect((t.cache[0] as any).maxAge).toBe(6 * 60 * 60);
        // the reverse order: the later, shorter set wins with its own swr
        t = fakeAstro('1');
        setCache(t.astro, seasonCache('nba')); setCache(t.astro, playerCache('nba'));
        expect(t.cache.at(-1)).toEqual(playerCache('nba'));
        // no locals: keyed by the Astro object itself
        const bare = { cache: { set: vi.fn() }, response: { headers: new Headers() } } as any;
        uncacheable(bare); setCache(bare, seasonCache('nba'));
        expect(bare.cache.set.mock.calls).toEqual([[false]]);
        // a clamped set never mutates the caller's config
        t = fakeAstro('1');
        const season = seasonCache('nba');
        setCache(t.astro, playerCache('nba')); setCache(t.astro, season);
        expect(season).toEqual(seasonCache('nba'));
    });

    test("on the real AstroCache and Cloudflare's provider: the shorter hold wins whole, tags accumulate, uncacheable emits no CDN header", async () => {
        const { setCache, uncacheable, seasonCache } = await import('../../src/routes/basketball/cache');
        const { AstroCache } = await import('../../node_modules/astro/dist/core/cache/runtime/cache.js');
        const cloudflare = (await import('@astrojs/cloudflare/cache/provider')).default;
        const run = (...steps: ((a: any) => void)[]) => {
            const c = new AstroCache(cloudflare(undefined) as any), a = { locals: {}, cache: c, response: { headers: new Headers() } } as any;
            for (const s of steps) s(a);
            const res = new Response('');
            (c as any)[Symbol.for('astro:cache:apply')](res, new Request('https://gameonpaper.com/nba/game/1'));
            return { options: c.options, cdn: res.headers.get('Cloudflare-CDN-Cache-Control'), tag: res.headers.get('Cache-Tag') };
        };
        const hour = { maxAge: 60 * 60, tags: ['game-completed', 'nba'] };
        // an hour hold with no swr is not served stale for the season window's 6 h, in either order
        for (const r of [run((a) => setCache(a, hour), (a) => setCache(a, seasonCache('nba'))),
                         run((a) => setCache(a, seasonCache('nba')), (a) => setCache(a, hour))]) {
            expect(r.options).toMatchObject({ maxAge: 3600, swr: 0 });
            expect(r.cdn).toBe('public, max-age=3600, stale-while-revalidate=0');
            expect(r.tag?.split(',')).toEqual(expect.arrayContaining(['game-completed', 'nba']));
        }
        // the year-long final then the season window ends at the season window, swr included
        expect(run((a) => setCache(a, { maxAge: 31449600, tags: ['game-completed', 'nba'] }), (a) => setCache(a, seasonCache('nba'))).cdn)
            .toBe('public, max-age=21600, stale-while-revalidate=21600');
        // equal maxAge: the smaller swr wins whichever set comes last (panels settle in network order)
        for (const r of [run((a) => setCache(a, { ...hour, swr: 60 }), (a) => setCache(a, { ...hour, swr: 600 })),
                         run((a) => setCache(a, { ...hour, swr: 600 }), (a) => setCache(a, { ...hour, swr: 60 }))])
            expect(r.options).toMatchObject({ maxAge: 3600, swr: 60 });
        // a later set never re-enables an uncacheable response
        expect(run((a) => uncacheable(a), (a) => setCache(a, seasonCache('nba')))).toMatchObject({ cdn: null, tag: null });
    });
});

describe('sanityGate', () => {
    test('each clause fails on its own; a late-logged free throw does not', async () => {
        const { sanityGate } = await import('../../src/routes/nba/game');
        expect(sanityGate(api(), 'nba')).toBeNull(); // the fixture pbp ends 119-95 against a 120-95 final
        const a = api(); a.pbp = a.pbp.filter((p: any) => p.period_number !== 4); expect(sanityGate(a, 'nba')).toMatch(/period/);
        const np = api(); np.pbp[np.pbp.length - 1] = { ...np.pbp[np.pbp.length - 1], period_number: 'x' }; expect(sanityGate(np, 'nba')).toMatch(/period/);
        const b = api(); b.pbp[b.pbp.length - 1] = { ...b.pbp[b.pbp.length - 1], home_score: 1 }; expect(sanityGate(b, 'nba')).toMatch(/final score/);
        const c = api(); c.team_box = c.team_box.slice(0, 1); expect(sanityGate(c, 'nba')).toMatch(/team_box/);
        const d = api(); d.player_box = d.player_box.slice(0, 4); expect(sanityGate(d, 'nba')).toMatch(/player_box/);
        const e = api(); e.play_wp = e.play_wp.slice(1); expect(sanityGate(e, 'nba')).toMatch(/play_wp/);
        const f = api(); f.game_team_rates = []; expect(sanityGate(f, 'nba')).toMatch(/game_team_rates/);
        const h = api(); h.pbp[h.pbp.length - 1] = { ...h.pbp[h.pbp.length - 1], home_score: 'x' }; expect(sanityGate(h, 'nba')).toMatch(/final score/);
        const g = api(); g.game_player_rates = g.game_player_rates.slice(1); expect(sanityGate(g, 'nba')).toMatch(/game_player_rates/);
    });
});
