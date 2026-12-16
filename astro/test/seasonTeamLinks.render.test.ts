/** The Top 25 and the best x most deserving board link each team's page for their own season, not its all-seasons page. */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { FetchState } from 'astro/fetch';
import snapshot from '../src/static/cfb_best_deserving.json' with { type: 'json' };
import type { Board } from '../src/utils/bestDeserving';

vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    // the feed has moved on to 2026 but still carries last season's poll
    retrieveRankings: async () => ({
        latestSeason: { year: 2026 },
        rankings: [{ id: '1', name: 'AP Top 25', type: 'ap', season: { year: 2025 }, ranks: [{ current: 1, previous: 1, recordSummary: '9-0', team: { id: '61', location: 'Georgia', name: 'Bulldogs', abbreviation: 'UGA' } }] }],
    }),
}));

import Rankings from '../src/pages/rankings.astro';
import BestDeservingBoard from '../src/components/BestDeservingBoard.astro';

// The container registers no cache provider, so the page's Astro.cache.set() would throw: hand it a no-op one.
let c: AstroContainer;
const states = Object.getPrototypeOf(FetchState.prototype);
const define = states.defineProviderGetters;
afterAll(() => { states.defineProviderGetters = define; });
beforeAll(async () => {
    states.defineProviderGetters = function (this: unknown, target: object) {
        define.call(this, target);
        if (!('cache' in target)) Object.defineProperty(target, 'cache', { value: { set: () => {} }, enumerable: true, configurable: true });
    };
    const { loadRenderers } = await import('astro:container');
    const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
    c = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
});

test("the Top 25 links the poll's own season, on the page and in its structured data", async () => {
    const html = await c.renderToString(Rankings as any, { request: new Request('https://gameonpaper.com/rankings'), locals: { league: 'cfb' } as any });
    expect(html).toContain('href="/year/2025/team/61"');
    expect(html).toContain('https://gameonpaper.com/year/2025/team/61');
    expect(html).not.toContain('href="/team/61"');
});

test("the board's list and cards link its season", async () => {
    const board = snapshot as Board;
    const html = await c.renderToString(BestDeservingBoard as any, { props: { board, names: {}, abbrs: {}, fieldIds: board.teams.slice(0, 12).map((x) => x.team_id), fieldName: 'Field', cards: true }, locals: { league: 'cfb' } as any });
    const links = [...html.matchAll(/href="([^"]*team\/\d+)"/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThan(10);
    expect(links.filter((l) => !l.startsWith(`/year/${board.season}/team/`))).toEqual([]);
});
