// BB-G21: who gets the basketball source tool, and what it asks the processor for. Flag off, or no admin session, must be
// today's reads exactly; admin + 'source-switch' sends `?source=` and renders the compare. The live feed is mocked.
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
// BB-G15's points over expected reads the Data API with 'bball-poe' on (preview): never from a test
vi.mock('../../src/resources/shotQuality', () => ({ retrieveGameShotQuality: async () => [], retrieveTeamShotQuality: async () => [], retrievePlayerShotQuality: async () => [] }));
import { mockLive, procJson } from './liveSource';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const sched = vi.fn(), rows = vi.fn(), proc = vi.fn(), espn = vi.fn(), sources = vi.fn();
// 'game-story' (on) reads sdv-db's tables for a final: none for these games, never a read
vi.mock('../../src/resources/gameStory', () => ({ retrieveGameStory: async () => null }));
vi.mock('../../src/resources/nbaGames', async (orig) => ({ ...(await orig<typeof import('../../src/resources/nbaGames')>()), retrieveNbaSchedule: (...a: unknown[]) => sched(...a), retrieveNbaGameRows: (...a: unknown[]) => rows(...a), retrieveNbaProcessedGame: (...a: unknown[]) => proc(...a), retrieveGameExcitement: async () => [] }));
// 'bball-gei' reads under 'preview' too: no row (its route tests are test/nba/gameRoute.test.ts)
vi.mock('../../src/resources/espn', async (orig) => ({ ...(await orig<typeof import('../../src/resources/espn')>()), retrieveGamePageGuarded: (...a: unknown[]) => espn(...a) }));
vi.mock('../../src/resources/python', async (orig) => ({ ...(await orig<typeof import('../../src/resources/python')>()), retrieveGameSources: (...a: unknown[]) => sources(...a) }));
// BB-G25's game-page Situations panel reads under 'preview' too: no rows, no network (the panel's own tests are gameSituations.test.ts)
vi.mock('../../src/resources/situational', async (orig) => ({ ...(await orig<typeof import('../../src/resources/situational')>()), retrieveGameSituational: async () => ({ home: [], away: [] }) }));
// no network: an unmocked read would reach the Data API with the dummy SDV_AUTH_TOKEN (a 429 lockout); any fetch fails the file
const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });
// BB-G1's Impact box reads the Data API for a final with 'bball-impact-box' on (preview): never from a test
vi.mock('../../src/resources/impactBox', async (orig) => ({ ...(await orig<typeof import('../../src/resources/impactBox')>()), retrieveImpactBox: async () => (await orig<typeof import('../../src/resources/impactBox')>()).EMPTY_IMPACT }));
// BB-G28's Game flow likewise ('bball-game-flow', preview): no rows, never a read
vi.mock('../../src/resources/gameFlow', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameFlow')>()), retrieveGameFlow: async () => (await orig<typeof import('../../src/resources/gameFlow')>()).EMPTY_FLOW }));
// BB-G2's garbage-time log likewise ('bball-garbage-time', preview): unmapped, never a read
// BB-G32's season team rates and a final's counted rows likewise ('bball-team-grid', preview, live or final): no rows, never a read
vi.mock('../../src/resources/teamGrid', async (orig) => ({ ...(await orig<typeof import('../../src/resources/teamGrid')>()), retrieveTeamGridSeason: async () => ({ home: null, away: null, league: null }), retrieveTeamGridFinal: async () => ({ home: null, away: null, league: null }) }));
// BB-G33's expected points on a Data API final likewise ('bball-situational-box', preview): no rows, never a read
vi.mock('../../src/resources/gameExpected', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameExpected')>()), retrieveGameExpected: async () => ({}) }));
// BB-G34's player season lines likewise ('bball-player-box-views', preview, live or final): no rows, never a read
vi.mock('../../src/resources/playerSeasonRates', async (orig) => ({ ...(await orig<typeof import('../../src/resources/playerSeasonRates')>()), retrievePlayerSeasonRates: async () => [] }));
vi.mock('../../src/resources/garbageTime', async (orig) => ({ ...(await orig<typeof import('../../src/resources/garbageTime')>()), retrieveGarbageTime: async () => ({ teams: null, rows: [] }) }));
// ACC-2026-0227's player box by period likewise ('bball-box-splits', preview): no rows, never a read
vi.mock('../../src/resources/boxSplits', () => ({ retrieveBoxSplits: async () => [] }));
// BB-G35's season averages likewise ('bball-game-leaders', preview): none, never a read
vi.mock('../../src/resources/seasonAverages', async (orig) => ({ ...(await orig<typeof import('../../src/resources/seasonAverages')>()), retrieveSeasonAverages: async () => [] }));
// BB-G39's league shot context likewise ('bball-game-shooting', preview): no rows, never a read
vi.mock('../../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../../src/resources/nbaShots')>()), retrieveLeagueContextRows: async () => [] }));
// BB-G38's stints and BB-G36's shift chart likewise ('bball-shot-filters', 'bball-shift-chart', preview): none, never a read
vi.mock('../../src/resources/gameStints', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameStints')>()), retrieveGameStints: async () => ({}), retrieveShiftReads: async () => ({ stints: [], minutes: {} }) }));
// BB-G26's EPV box likewise ('bball-epv', preview): no rows, never a read
vi.mock('../../src/resources/epvBox', async (orig) => ({ ...(await orig<typeof import('../../src/resources/epvBox')>()), retrieveEpvBox: async () => (await orig<typeof import('../../src/resources/epvBox')>()).EMPTY_EPV }));
// BB-G42's Game info likewise ('bball-game-info', preview, live or final): no crew, never a read
vi.mock('../../src/resources/gameInfo', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameInfo')>()), retrieveGameInfo: async () => ({ officials: [], profiles: [] }) }));
// BB-G44's player lines likewise ('bball-props', preview): none for the game, never a read
vi.mock('../../src/resources/playerProps', async (orig) => ({ ...(await orig<typeof import('../../src/resources/playerProps')>()), retrievePlayerProps: async () => [] }));
// BB-G43's market row ('bball-lines', preview, live or final): no row, never a read
vi.mock('../../src/resources/gameLines', async (orig) => ({ ...(await orig<typeof import('../../src/resources/gameLines')>()), retrieveGameLine: async () => null }));
// BB-G62's flagged possessions likewise ('bball-two-for-one', preview): one held possession, so the cache is the final's, never a read
vi.mock('../../src/resources/twoForOne', async (orig) => ({ ...(await orig<typeof import('../../src/resources/twoForOne')>()), retrieveTwoForOneGame: async () => ({ teams: null, rows: [{ offense_team_id: 1, period: 1, two_for_one: 'held', first_shot_clock: null }] }) }));
// BB-G45's play_wp variants ('bball-wp-lenses', preview, a final): built, so the cache is the final's, never a read
vi.mock('../../src/resources/wpLenses', async (orig) => ({ ...(await orig<typeof import('../../src/resources/wpLenses')>()), retrieveWpLenses: async () => [{ n: 1, naive: 0.5, market: null }] }));

const api = () => JSON.parse(readFileSync(new URL('../fixtures/nba/game_401766458_api.json', import.meta.url)).toString());
const ID = '401766458';
const finalPage = () => ({ page: { gameId: Number(ID), gamepackageJSON: { header: procJson().header } }, regressed: false, fetchFailed: false });
function fakeAstro(league: string, search: string, locals: Record<string, unknown>) {
    const cache: unknown[] = []; const headers = new Headers();
    return { astro: { params: { id: ID }, url: new URL(`https://gameonpaper.com/${league}/game/${ID}${search}`), locals: { ...locals } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers } } as any, cache };
}
const ADMIN = { preview: true, adminAuthed: true };
/** the processor answers by source: ESPN's fixture without one, the mocked live feed with `live` */
const procBySource = () => proc.mockImplementation(async (_id: string, _ttl: number, _lg: string, source?: string) => (source === 'live' ? mockLive() : procJson()));

beforeEach(() => {
    [sched, rows, proc, espn, sources].forEach((f) => f.mockReset());
    sources.mockResolvedValue({ sources: ['espn'], contract_version: '0.1.0', contract_sha: 'abcdef1234567' });
});

describe('prepareBasketballGame: the gate', () => {
    test.each([
        ['flag off, admin', { adminAuthed: true, flagOverrides: { 'source-switch': false } }],
        ['flag on (preview), no admin session', { preview: true }],
    ])('%s: ?source= is never read; an ingested final is the Data API, no processor, no tool', async (_n, locals) => {
        sched.mockResolvedValueOnce(api().schedule[0]); rows.mockResolvedValueOnce(api());
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(fakeAstro('nba', '?source=live', locals).astro, 'nba');
        expect(r.game.source).toBe('data_api');
        expect(r).not.toHaveProperty('sourceTools');
        expect(proc).not.toHaveBeenCalled(); expect(sources).not.toHaveBeenCalled();
    });
    test.each([
        ['flag off, admin', { adminAuthed: true, flagOverrides: { 'source-switch': false } }],
        ['flag on (preview), no admin session', { preview: true }],
    ])('%s: a processor render sends today\'s request (no source argument)', async (_n, locals) => {
        sched.mockResolvedValueOnce(null); espn.mockResolvedValueOnce(finalPage()); procBySource();
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(fakeAstro('nba', '?source=live', locals).astro, 'nba');
        expect(proc).toHaveBeenCalledTimes(1);
        expect(proc.mock.calls[0].slice(0, 3)).toEqual([ID, 86400, 'nba']);
        expect(proc.mock.calls[0][3]).toBeUndefined(); // no source: requestProcessor's URL and key are today's (sourceAdmin.test.ts)
        expect(r).not.toHaveProperty('sourceTools');
        expect(r.game).not.toHaveProperty('provenance');
    });
});

describe('prepareBasketballGame: admin + source-switch', () => {
    test.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s: ?source=live skips the Data API, reaches the processor and fetches the ESPN side', async (league) => {
        espn.mockResolvedValueOnce(finalPage()); procBySource();
        sources.mockResolvedValue({ sources: ['live', 'espn'], contract_version: '0.1.0', contract_sha: 'abcdef1234567' });
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(fakeAstro(league, '?source=live', ADMIN).astro, league);
        expect(sched).not.toHaveBeenCalled(); expect(rows).not.toHaveBeenCalled();
        // the source request holds a minute at most (a failover must not stick for a day); the ESPN side is the public request
        expect(proc.mock.calls).toEqual(expect.arrayContaining([[ID, 60, league, 'live', false], [ID, 86400, league]]));
        expect(sources).toHaveBeenCalledWith(ID, league);
        expect(r.game.provenance.source).toBe('live');
        expect(r.sourceTools.selected).toBe('live');
        expect(r.sourceTools.sources).toEqual(['live', 'espn']);
        expect(r.sourceTools.espn.plays).toHaveLength(496);
    });
    test('no ?source= on an ingested final: the Data API renders, the tool lists the registry, no compare fetch', async () => {
        sched.mockResolvedValueOnce(api().schedule[0]); rows.mockResolvedValueOnce(api());
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(fakeAstro('nba', '', ADMIN).astro, 'nba');
        expect(r.game.source).toBe('data_api');
        expect(r.sourceTools).toEqual({ sources: ['espn'], selected: null, espn: null });
        expect(proc).not.toHaveBeenCalled();
    });
    test('?source=espn on an ingested final is the ESPN processor, not the warehouse, with nothing to compare', async () => {
        espn.mockResolvedValueOnce(finalPage()); procBySource();
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(fakeAstro('nba', '?source=espn', ADMIN).astro, 'nba');
        expect(sched).not.toHaveBeenCalled();
        expect(proc.mock.calls).toEqual([[ID, 60, 'nba', 'espn', false]]);
        expect(r.game.source).toBe('processor');
        expect(r.sourceTools).toEqual({ sources: ['espn'], selected: 'espn', espn: null });
    });
    test('a registry that cannot answer is ESPN alone; a failed ESPN side is an empty column, not a failed page', async () => {
        espn.mockResolvedValueOnce(finalPage());
        proc.mockImplementation(async (_i: string, _t: number, _l: string, source?: string) => { if (source) return mockLive(); throw new Error('espn side down'); });
        sources.mockResolvedValue(null);
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(fakeAstro('nba', '?source=live', ADMIN).astro, 'nba');
        expect(r.sourceTools).toEqual({ sources: ['espn'], selected: 'live', espn: null });
        expect(r.game.provenance.source).toBe('live');
    });
    // Nov 17 decisions (#385): as on football, a source the registry does not list is Game Not Found, not the 503 page
    test.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s: an unknown ?source= is notFound, uncacheable, with no feed read', async (league) => {
        procBySource();
        const { astro, cache } = fakeAstro(league, '?source=bogus', ADMIN);
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(astro, league);
        expect(r).toEqual({ notFound: true });
        expect(cache).toEqual([false]);
        expect(sources).toHaveBeenCalledTimes(1);
        expect(sched).not.toHaveBeenCalled(); expect(espn).not.toHaveBeenCalled(); expect(proc).not.toHaveBeenCalled();
    });
    test('a listed source reads the registry once (the tool reuses it)', async () => {
        espn.mockResolvedValueOnce(finalPage()); procBySource();
        sources.mockResolvedValue({ sources: ['live', 'espn'], contract_version: '0.1.0', contract_sha: 'abcdef1234567' });
        const { prepareBasketballGame } = await import('../../src/routes/basketball/game');
        const r: any = await prepareBasketballGame(fakeAstro('nba', '?source=live', ADMIN).astro, 'nba');
        expect(sources).toHaveBeenCalledTimes(1);
        expect(r.sourceTools.sources).toEqual(['live', 'espn']);
    });
});

describe('the tool on the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    async function render(locals: Record<string, unknown>, search: string, sourceTools?: unknown, payload = procJson()) {
        const { fromProcessor } = await import('../../src/resources/nbaGame');
        const { default: Page } = await import('../../src/components/nba/game/NbaGamePage.astro');
        return container.renderToString(Page, {
            props: { game: fromProcessor(payload, 'nba'), sourceTools },
            request: new Request(`https://gameonpaper.com/nba/game/${ID}${search}`),
            locals: { league: 'nba', ...locals } as any,
        });
    }
    test('without the tool the page is byte-for-byte today\'s, whatever the URL says', async () => {
        // BB-G40's sort link ('bball-pbp-controls', preview) keeps the page's other params, so it is off for the compare
        const off = { preview: true, flagOverrides: { 'bball-pbp-controls': false } };
        const html = await render(off, '?source=live');
        expect(html).not.toContain('data-admin-game-tools');
        expect(html).not.toContain('source-compare');
        expect(html).toBe(await render(off, ''));
    });
    test('a stray tool prop without an admin session still renders nothing', async () => {
        const html = await render({ preview: true }, '?source=live', { sources: ['live', 'espn'], selected: 'live', espn: null }, mockLive());
        expect(html).not.toContain('data-admin-game-tools');
        expect(html).not.toContain('source-compare');
    });
    test('ESPN only (today\'s registry): the select and provenance, no compare', async () => {
        const html = await render(ADMIN, '', { sources: ['espn'], selected: null, espn: null });
        expect(html).toContain('data-admin-game-tools');
        // default (the public render) is selected; ESPN asks for the ESPN processor explicitly
        expect(html).toMatch(/<option value="\/nba\/game\/401766458" selected[^>]*>Source: default/);
        expect(html).toMatch(/<option value="\/nba\/game\/401766458\?source=espn"[^>]*>Source: espn/);
        expect(html).not.toContain('Source: live');
        expect(html).not.toContain('data-admin-source-compare');
    });
    test('a mocked live render: the options, the served feed and the compare table', async () => {
        const { fromProcessor } = await import('../../src/resources/nbaGame');
        const html = await render(ADMIN, '?source=live', { sources: ['live', 'espn'], selected: 'live', espn: fromProcessor(procJson(), 'nba') }, mockLive());
        expect(html).toContain('Source: live');
        expect(html).toMatch(/<option value="\/nba\/game\/401766458\?source=live" selected[^>]*>Source: live/);
        expect(html).toMatch(/<option value="\/nba\/game\/401766458\?source=espn"[^>]*>Source: espn/);
        // default clears ?source=: the public render
        expect(html).toMatch(/<option value="\/nba\/game\/401766458"[^>]*>Source: default/);
        expect(html).toContain('Served: live');
        expect(html).toContain('contract abcdef1');
        expect(html).toContain('data-admin-source-compare');
        expect(html).toContain('Plays: 490 against 496');
        expect(html).toContain('-2'); // the home score delta
        expect(html).toContain('eFG%');
    });
    test('a live request ESPN answered (failover) says so', async () => {
        const html = await render(ADMIN, '?source=live', { sources: ['live', 'espn'], selected: 'live', espn: null }, mockLive({ fallback: true }));
        expect(html).toContain('Served: espn (fallback)');
        expect(html).toContain('the ESPN side did not load');
    });
});
