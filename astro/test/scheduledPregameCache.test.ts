import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// A scheduled football game with real teams is a pregame page cached under its getGameCacheConfig tier. The processor
// answers such a game 200 with no plays (python/tests/test_scheduled_no_plays.py drives it with the same fixtures);
// parsePlays read that as an error, so the route's catch sent every one `no-store`, and every view re-fetched ESPN and
// called the processor (Army-Navy 401862844 and MIN@NE 401873109 were BYPASS on 2026-12-05).
// The fixtures are ESPN's real site.api summaries, captured 2026-12-05.
const summary = (file: string) => JSON.parse(gunzipSync(readFileSync(new URL(`../../python/tests/fixtures/${file}`, import.meta.url))).toString('utf8'));
const SUMMARIES: Record<string, any> = {
    '401862844': summary('cfb_summary_401862844.json.gz'), // Army vs Navy, kickoff 2026-12-12T20:00Z
    '401873109': summary('nfl_summary_401873109.json.gz'), // MIN at NE, kickoff 2026-12-11T01:15Z
};

const state = vi.hoisted(() => ({ status: 200, body: '', statusName: null as string | null, statusState: null as string | null }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async (id: string) => {
        const s = structuredClone(SUMMARIES[id]);
        if (state.statusName) s.header.competitions[0].status.type.name = state.statusName;
        if (state.statusState) s.header.competitions[0].status.type.state = state.statusState;
        return { page: { gameId: Number(id), gamepackageJSON: s }, regressed: false, reason: null };
    },
}));
// the processor's answer, through the real retrieveProcessedGame and parsePlays
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    // the pregame page's own FPI and roster talent reads answer with no rows: a failed one holds the page 5 minutes (pregameModels.test.ts)
    wrappedFetch: async (url: unknown) => (/\/(fpi_weekly|team_talent)\b/.test(String(url instanceof Request ? url.url : url))
        ? new Response('{"data":[]}', { status: 200 }) : new Response(state.body, { status: state.status })),
}));

import { loadGameRoute } from '../src/routes/game';
import { CURRENT_SEASON_CONFIG } from '../src/utils/config';

// a pregame page with no plays yet is held 6 h at most, inside the day tier (owner, 2026-12-05: as basketball's)
const SIX_HOURS = 6 * 60 * 60;
const FUTURE = ['game-scheduled-future', 'favorites-enabled'];

async function load(id: string, league: 'cfb' | 'nfl' = 'cfb') {
    const headers = new Headers();
    const cached: unknown[] = [];
    const astro: any = { params: { id }, locals: {}, url: new URL(`https://gameonpaper.com/game/${id}`),
        response: { headers }, cache: { set: (c: unknown) => cached.push(c) }, redirect: (l: string) => l };
    const r: any = await loadGameRoute(astro, league);
    return { r, cached, headers, status: astro.response.status };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    state.status = 200;
    state.statusName = null;
    state.statusState = null;
    // the processor's 200 for a game with no plays yet: everything but plays is beside the point here
    state.body = JSON.stringify({ gameId: 401862844, plays: [] });
});
afterEach(() => vi.useRealTimers());

describe('a scheduled game with real teams and no plays yet', () => {
    test('three days out: the pregame page, held 6 h (the day tier, capped)', async () => {
        vi.setSystemTime(new Date('2026-12-09T20:00:00Z'));
        const { r, cached, headers, status } = await load('401862844');
        expect(r.pregameState).toBe(true);
        expect(r.game).toBeNull();
        expect(status).toBeUndefined();
        expect(headers.get('Cache-Control')).toBeNull();
        expect(cached).toEqual([{ maxAge: SIX_HOURS, tags: FUTURE }]);
    });

    test('three hours out: held an hour', async () => {
        vi.setSystemTime(new Date('2026-12-12T17:00:00Z'));
        const { r, cached, headers } = await load('401862844');
        expect(r.pregameState).toBe(true);
        expect(headers.get('Cache-Control')).toBeNull();
        expect(cached).toEqual([{ maxAge: 60 * 60, tags: ['game-scheduled-today'] }]);
    });

    test('ten minutes out: held until kickoff, not into the game', async () => {
        vi.setSystemTime(new Date('2026-12-12T19:50:00Z'));
        const { cached } = await load('401862844');
        expect(cached).toEqual([{ maxAge: 10 * 60, tags: ['game-scheduled-today'] }]);
    });

    test('an NFL game: the same', async () => {
        vi.setSystemTime(new Date('2026-12-08T01:15:00Z'));
        const { r, cached, headers } = await load('401873109', 'nfl');
        expect(r.pregameState).toBe(true);
        expect(headers.get('Cache-Control')).toBeNull();
        expect(cached).toEqual([{ maxAge: SIX_HOURS, tags: FUTURE }]);
    });

    test('delayed at kickoff with no plays: the pregame page on the live hold, 6 h at most', async () => {
        vi.setSystemTime(new Date('2026-12-12T20:05:00Z'));
        state.statusName = 'STATUS_DELAYED';
        const { r, cached, headers } = await load('401862844');
        expect(r.pregameState).toBe(true);
        expect(headers.get('Cache-Control')).toBeNull();
        expect(cached).toEqual([{ maxAge: Math.min(CURRENT_SEASON_CONFIG.liveGameRefreshRate, SIX_HOURS), swr: CURRENT_SEASON_CONFIG.liveGameRefreshRate * 2, tags: ['game-in-progress', 'favorites-enabled'] }]);
    });

    test('delayed mid-game (state in) with no plays: never cached', async () => {
        vi.setSystemTime(new Date('2026-12-12T21:30:00Z'));
        state.statusName = 'STATUS_DELAYED';
        state.statusState = 'in';
        const { cached, headers } = await load('401862844');
        expect(headers.get('Cache-Control')).toBe('no-store');
        expect(cached).toEqual([false]);
    });

    test("a processor 404 (a malformed payload, every source failing) is not a pregame page: never cached", async () => {
        vi.setSystemTime(new Date('2026-12-09T20:00:00Z'));
        state.status = 404;
        state.body = JSON.stringify({ status: 'bad', message: 'No source could produce this game.' });
        const { cached, headers, status } = await load('401862844');
        expect(status).toBeUndefined();
        expect(headers.get('Cache-Control')).toBe('no-store');
        expect(cached).toEqual([false]);
    });

    test('a processor outage stays a 503, never cached', async () => {
        vi.setSystemTime(new Date('2026-12-09T20:00:00Z'));
        state.status = 500;
        state.body = JSON.stringify({ status: 'bad', message: 'Unknown error occurred, check logs.' });
        const { cached, headers, status } = await load('401862844');
        expect(status).toBe(503);
        expect(headers.get('Cache-Control')).toBe('no-store');
        expect(cached).toEqual([false]);
    });

    test('in progress with no plays is not a pregame page: still never cached', async () => {
        vi.setSystemTime(new Date('2026-12-12T20:10:00Z'));
        state.statusName = 'STATUS_IN_PROGRESS';
        const { r, cached, headers } = await load('401862844');
        expect(r.pregameState).toBe(false);
        expect(headers.get('Cache-Control')).toBe('no-store');
        expect(cached).toEqual([false]);
    });
});
