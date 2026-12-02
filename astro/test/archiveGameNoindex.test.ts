import { describe, expect, test, vi } from 'vitest';

// 2004-2009 college football game pages are noindex (utils/seo isArchiveGame), set by the game route
// on any render of one. robots.txt cannot Disallow them: /game/<id> carries no season.
const espn = vi.hoisted(() => ({ year: 2008, status: 'STATUS_POSTPONED', completed: false, missing: false }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async (id: string) => espn.missing ? { page: null, regressed: false, reason: null } : ({
        page: { gameId: Number(id), gamepackageJSON: { header: { id, season: { year: espn.year, type: 2 }, competitions: [{ date: `${espn.year}-09-06T16:00Z`, status: { type: { name: espn.status, completed: espn.completed } }, competitors: [] }] } } },
        regressed: false, reason: null,
    }),
}));
// a final reads the processed game: here the processor is down (the route's 503), so the error path is covered too
const processed = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../src/resources/python', async (orig) => {
    const real = await orig<typeof import('../src/resources/python')>();
    return { ...real, retrieveProcessedGame: async () => { processed.calls++; throw new real.ProcessorError(503, 'down'); } };
});

import { loadGameRoute } from '../src/routes/game';
import { CFB_INDEXED_GAMES_FROM, isArchiveGame } from '../src/utils/seo';

async function robots(league: 'cfb' | 'nfl', year: number, final = false): Promise<{ robots: string | null; status?: number }> {
    espn.year = year;
    espn.status = final ? 'STATUS_FINAL' : 'STATUS_POSTPONED';
    espn.completed = final;
    const headers = new Headers();
    const astro: any = { params: { id: '282420228' }, locals: { league }, url: new URL('https://gameonpaper.com/game/282420228'), response: { headers }, cache: { set: () => {} }, redirect: (l: string) => l };
    await loadGameRoute(astro, league);
    return { robots: headers.get('X-Robots-Tag'), status: astro.response.status };
}

describe('archive football game pages', () => {
    test('the rule: college seasons before 2010, nothing else', () => {
        expect(CFB_INDEXED_GAMES_FROM).toBe(2010);
        expect(isArchiveGame('cfb', 2004)).toBe(true);
        expect(isArchiveGame('cfb', 2009)).toBe(true);
        expect(isArchiveGame('cfb', 2010)).toBe(false);
        expect(isArchiveGame('nfl', 2005)).toBe(false);
        expect(isArchiveGame('nba', 2005)).toBe(false);
        expect(isArchiveGame('cfb', undefined)).toBe(false);
        expect(isArchiveGame('cfb', null)).toBe(false);
    });

    test('the game route sends noindex for a 2004-2009 college game, and only for one', async () => {
        expect((await robots('cfb', 2004)).robots).toBe('noindex');
        expect((await robots('cfb', 2009)).robots).toBe('noindex');
        expect((await robots('cfb', 2010)).robots).toBeNull();
        expect((await robots('cfb', 2025)).robots).toBeNull();
        expect((await robots('nfl', 2008)).robots).toBeNull();
    });

    test('a final whose processing fails (the 503) still carries it', async () => {
        processed.calls = 0;
        const r = await robots('cfb', 2007, true);
        expect(processed.calls).toBe(1);
        expect(r.status).toBe(503);
        expect(r.robots).toBe('noindex');
        expect((await robots('cfb', 2012, true)).robots).toBeNull();
    });

    test('no ESPN page at all: the error render has no season and no game, so it is noindex in any league', async () => {
        espn.missing = true;
        try {
            expect((await robots('cfb', 2007)).robots).toBe('noindex');
            expect((await robots('nfl', 2024)).robots).toBe('noindex');
        } finally { espn.missing = false; }
    });
});
