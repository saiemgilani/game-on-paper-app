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
// sdv-py's game_excitement as the processor sends it for TOR @ HOU, 401910072 (the PR's evidence run); this fixture predates it
const EXCITEMENT = { gei: 6.417660645484646, leadChanges: 13, maxSwingPts: 11.864173412322998, completed: true };
const game = (excitement: object | null = EXCITEMENT) => ({ ...fromProcessor(JSON.parse(readFileSync(new URL('./fixtures/nba/game_401766458_processor.json', import.meta.url)).toString()), 'nba'), ...(excitement ? { excitement } : {}) });
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const render = (flagOverrides: Record<string, boolean> = { 'bball-gei': true }) => container.renderToString(Page, {
    request: new Request('https://gameonpaper.com/nba/game/401766458'), params: { id: '401766458' },
    locals: { preview: true, league: 'nba', flagOverrides } as unknown as App.Locals,
});
// the markup between the WP island's opening tag and its close: what a phone lays out before the chart mounts
const wpIsland = (html: string) => {
    const at = html.search(/<astro-island[^>]*WinProbabilityChart\.svelte/);
    return at < 0 ? '' : html.slice(at, html.indexOf('</astro-island>', at));
};

// the island's props, as Astro serializes them ([0, value] pairs)
const prop = (island: string, key: string) => island.match(new RegExp(`&quot;${key}&quot;:\\[0,([^\\]]+)\\]`))?.[1];
const line = (island: string) => island.match(/<p class="text-small invisible">([^]*?)<\/p>/)?.[1].replace(/<!--[^]*?-->/g, '');

describe('basketball game page: reserved boxes for client-only islands', () => {
    test('a completed game paints the GEI once before the island loads and reserves the canvas', async () => {
        prep.mockResolvedValueOnce({ game: game() });
        const html = await render();
        const island = wpIsland(html);
        expect(island).toContain('client="only"');
        expect(prop(island, 'staticHead')).toBe('true');
        expect(line(island)).toBeUndefined();
        expect(island).toContain('aspect-ratio: 2 / 1');
        const gei = Number(prop(island, 'gei')), leads = prop(island, 'leadChanges'), swing = Number(prop(island, 'maxSwingPts'));
        expect({ gei, leadChanges: Number(leads), maxSwingPts: swing }).toEqual({
            gei: EXCITEMENT.gei, leadChanges: EXCITEMENT.leadChanges, maxSwingPts: EXCITEMENT.maxSwingPts,
        });
        // The shared Svelte heading and odds note are football-only.
        expect(prop(island, 'showOdds')).toBe('false');
        const before = html.slice(0, html.indexOf(island));
        expect(before).toContain('data-flag="bball-gei"');
        expect(before.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ')).toContain(
            `Game Excitement Index: ${gei.toFixed(2)} | Lead changes: ${leads} | Biggest WP swing: ${Math.round(swing)}% | Download Chart`);
        expect(html.match(/id="wp-download"/g)).toHaveLength(1);
        const download = before.match(/<a [^>]*id="wp-download"[^>]*>/)?.[0];
        for (const attr of ['aria-disabled="true"', 'tabindex="-1"', 'pointer-events: none', 'onclick="return false"']) {
            expect(download).toContain(attr);
        }
    });
    test("'bball-gei' off: the line is the download link alone", async () => {
        prep.mockResolvedValueOnce({ game: game() });
        expect(line(wpIsland(await render({ 'bball-gei': false })))).toBe('Download Chart');
    });
    test("a live game: the chart's current WP (the last play's, labelled with the side that leads) instead of the GEI", async () => {
        const g = game();
        prep.mockResolvedValueOnce({ game: { ...g, status: { ...g.status, completed: false, name: 'STATUS_IN_PROGRESS' } } });
        const last = g.plays.filter((p) => p.homeWinProb != null).at(-1)!.homeWinProb!;
        const lead = last >= 0.5 ? g.home.team.abbreviation : g.away.team.abbreviation;
        expect(line(wpIsland(await render()))).toBe(`Current: ${lead} ${(Math.round(Math.max(last, 1 - last) * 1000) / 10).toFixed(1)}% | Download Chart`);
    });
    test("the fallback's words are the chart's: WinProbabilityChart.svelte still writes each piece the fallback copies", () => {
        const svelte = readFileSync(new URL('../src/components/charts/WinProbabilityChart.svelte', import.meta.url), 'utf8');
        for (const words of ['>Game Excitement Index:</a> <span class="px-1">{ roundNumber(geiVal, 2, 2) }</span>', '| Lead changes: {geiExtras.leadChanges} |',
            '>Biggest WP swing:</span> {geiExtras.maxSwingPts == null ? \'—\' : `${roundNumber(geiExtras.maxSwingPts, 0, 0)}%`}',
            'Current: {currentHomeWp >= 0.5 ? cleanAbbreviation(homeTeam) : cleanAbbreviation(awayTeam)}', '>Download Chart</a>']) {
            expect(svelte, words).toContain(words);
        }
    });
});
