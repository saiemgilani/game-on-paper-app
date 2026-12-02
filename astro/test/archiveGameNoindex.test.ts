import { describe, expect, test, vi } from 'vitest';

// 2004-2009 college football game pages are noindex (utils/seo isArchiveGame), set by the game route
// on any render of one. robots.txt cannot Disallow them: /game/<id> carries no season.
const espn = vi.hoisted(() => ({ year: 2008 }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    // a postponed game: the route reads no processed game for it, so the test needs no processor
    retrieveGamePageGuarded: async (id: string) => ({
        page: { gameId: Number(id), gamepackageJSON: { header: { id, season: { year: espn.year, type: 2 }, competitions: [{ date: `${espn.year}-09-06T16:00Z`, status: { type: { name: 'STATUS_POSTPONED', completed: false } }, competitors: [] }] } } },
        regressed: false, reason: null,
    }),
}));

import { loadGameRoute } from '../src/routes/game';
import { CFB_INDEXED_GAMES_FROM, isArchiveGame } from '../src/utils/seo';

async function robots(league: 'cfb' | 'nfl', year: number): Promise<string | null> {
    espn.year = year;
    const headers = new Headers();
    const astro: any = { params: { id: '282420228' }, locals: { league }, url: new URL('https://gameonpaper.com/game/282420228'), response: { headers }, cache: { set: () => {} }, redirect: (l: string) => l };
    await loadGameRoute(astro, league);
    return headers.get('X-Robots-Tag');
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
        expect(await robots('cfb', 2004)).toBe('noindex');
        expect(await robots('cfb', 2009)).toBe('noindex');
        expect(await robots('cfb', 2010)).toBeNull();
        expect(await robots('cfb', 2025)).toBeNull();
        expect(await robots('nfl', 2008)).toBeNull();
    });
});
