import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';

// A bowl whose two teams are not set yet (ESPN's placeholder competitors: team id -1 / -2, "TBD", no logos) is a
// pregame preview. The processor has nothing to build (sportsdataverse-py NoDataError), so the page must not ask it:
// asking was a processor 500 and a 503 page for every TBD-vs-TBD bowl (401874403-401874405, 2026-12-05).
// The fixture is ESPN's real summary for 401874403, captured 2026-12-05; python/tests/test_tbd_pregame.py drives the
// processor with the same file.
const summary = JSON.parse(gunzipSync(readFileSync(new URL('../../python/tests/fixtures/cfb_summary_401874403.json.gz', import.meta.url))).toString('utf8'));

vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async (id: string) => ({ page: { gameId: Number(id), gamepackageJSON: summary }, regressed: false, reason: null }),
}));
// the scheduled-game policy as written (a day for a game over a day out), so the TBD hour below is the route's own hold
vi.mock('../src/utils/config', async (orig) => ({
    ...(await orig<typeof import('../src/utils/config')>()),
    getGameCacheConfig: () => ({ maxAge: 60 * 60 * 24, tags: ['game-scheduled-future', 'favorites-enabled'] }),
}));
const processed = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../src/resources/python', async (orig) => {
    const real = await orig<typeof import('../src/resources/python')>();
    return { ...real, retrieveProcessedGame: async () => { processed.calls++; throw new real.ProcessorError(500, 'placeholder competitor'); } };
});

import { loadGameRoute, processable, retrieveProcessedGameAsPage } from '../src/routes/game';

describe('a TBD-vs-TBD bowl', () => {
    test('the captured payload is the placeholder shape', () => {
        const comp = summary.header.competitions[0];
        expect(comp.status.type.name).toBe('STATUS_SCHEDULED');
        expect(comp.competitors.map((c: any) => c.team.id)).toEqual(['-1', '-2']);
        expect(processable(comp)).toBe(false);
        expect(processable({ ...comp, competitors: [{ team: { id: '2' } }, { team: { id: '61' } }] })).toBe(true);
    });

    test('renders the pregame preview, 200 and cached for an hour, without asking the processor', async () => {
        processed.calls = 0;
        const headers = new Headers();
        const cached: unknown[] = [];
        const astro: any = { params: { id: '401874403' }, locals: {}, url: new URL('https://gameonpaper.com/game/401874403'),
            response: { headers }, cache: { set: (c: unknown) => cached.push(c) }, redirect: (l: string) => l };
        const r: any = await loadGameRoute(astro, 'cfb');
        expect(processed.calls).toBe(0);
        expect(astro.response.status).toBeUndefined();
        expect(headers.get('Retry-After')).toBeNull();
        expect(r.pregameState).toBe(true);
        expect(r.game).toBeNull();
        // held an hour at most, whatever the scheduled-game policy says, so named teams show up within the hour
        expect(cached).toEqual([{ maxAge: 60 * 60, tags: ['game-scheduled-future', 'favorites-enabled'] }]);
    });

    test("Plus's export reads it as a game the page does not process", async () => {
        processed.calls = 0;
        expect(await retrieveProcessedGameAsPage('401874403', 'cfb', undefined, false)).toBeNull();
        expect(processed.calls).toBe(0);
    });
});
