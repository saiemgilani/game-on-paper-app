import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// Basketball game page phone CLS. The win-probability chart is client:only, so the server sends nothing where
// ~200px of chart lands; its fallback holds the box (a text line, then Chart.js's 2:1 canvas) so the panels below
// don't jump when it mounts. One shared component (components/nba/game/NbaWinProbability.astro) serves all four
// leagues. Real processed game: fixtures/nba/game_401766458_processor.json (ATL @ ORL).
vi.mock('../src/resources/shotQuality', () => ({ retrieveGameShotQuality: async () => [], retrieveTeamShotQuality: async () => [], retrievePlayerShotQuality: async () => [] }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
const prep = vi.fn();
vi.mock('../src/routes/nba/game', () => ({ prepareNbaGame: (...a: unknown[]) => prep(...a) }));
vi.mock('../src/resources/gameLines', async (orig) => ({ ...(await orig<typeof import('../src/resources/gameLines')>()), retrieveGameLine: async () => null }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: async () => [] }));
import Page from '../src/pages/nba/game/[id].astro';
import { fromProcessor } from '../src/resources/nbaGame';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const game = () => fromProcessor(JSON.parse(readFileSync(new URL('./fixtures/nba/game_401766458_processor.json', import.meta.url)).toString()), 'nba');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const render = () => container.renderToString(Page, {
    request: new Request('https://gameonpaper.com/nba/game/401766458'), params: { id: '401766458' },
    locals: { preview: true, league: 'nba', flagOverrides: {} } as unknown as App.Locals,
});
// the markup between the WP island's opening tag and its close: what a phone lays out before the chart mounts
const wpIsland = (html: string) => {
    const at = html.search(/<astro-island[^>]*WinProbabilityChart\.svelte/);
    return at < 0 ? '' : html.slice(at, html.indexOf('</astro-island>', at));
};

describe('basketball game page: reserved boxes for client-only islands', () => {
    test('the win-probability chart holds a text line and a 2:1 canvas box before it mounts', async () => {
        prep.mockResolvedValueOnce({ game: game() });
        const island = wpIsland(await render());
        expect(island).toContain('client="only"');
        expect(island).toMatch(/<p class="text-small">&nbsp;<\/p><div style="aspect-ratio: 2 \/ 1"><\/div>/);
    });
});
