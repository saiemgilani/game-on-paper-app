import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// Game page phone CLS (0.24-0.41 on /game/401858540): the WP and EP charts and the header's local date are client:only,
// so the server sent an 80px spinner where ~300px of chart lands, and nothing for the date line; everything below jumped
// when they mounted. Each fallback now repeats its island's markup with the canvas as a 2:1 box. Real processed games
// (fixtures/README.md): game-401729745.json.gz (cfb) and game-401772944-nfl.json.gz.
const GAMES = { cfb: 401729745, nfl: 401772944 } as const;
const payload = {
    cfb: gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString(),
    nfl: gunzipSync(readFileSync(new URL('./fixtures/game-401772944-nfl.json.gz', import.meta.url))).toString(),
};
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const league = (['cfb', 'nfl'] as const).find((l) => String(url).includes(`/${l}/${GAMES[l]}/process`));
        if (!league) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(payload[league], { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
}));

let container: AstroContainer;
const games: Record<string, any> = {};
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    games.cfb = await retrieveProcessedGame(GAMES.cfb, 30);
    games.nfl = await retrieveProcessedGame(GAMES.nfl, 30, 'nfl');
});

async function render(league: 'cfb' | 'nfl', on: boolean) {
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const prefix = league === 'nfl' ? '/nfl' : '';
    return container.renderToString(Page, {
        props: { id: GAMES[league], game: structuredClone(games[league]) },
        request: new Request(`https://gameonpaper.com${prefix}/game/${GAMES[league]}`),
        locals: { league, flagOverrides: { 'game-story': on, 'final-score-first': on } } as any,
    });
}

// the server-rendered content of the (first) island for `component`: for client:only, that is its fallback
const island = (html: string, component: string) => {
    const at = html.search(new RegExp(`<astro-island\\b[^>]*component-url="[^"]*/${component}\\.svelte"`));
    expect(at, component).toBeGreaterThan(-1);
    return html.slice(html.indexOf('>', at) + 1, html.indexOf('</astro-island>', at));
};
const BOX = /<div class="w-100"><div class="d-flex align-items-center justify-content-center" style="aspect-ratio: 2 \/ 1;">/;

// (a Windows checkout may carry CRLF)
const source = (file: string) => readFileSync(new URL(`../src/components/charts/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const WP_SRC = source('WinProbabilityChart.svelte');
const EP_SRC = source('ExpectedPointsChart.svelte');

describe('game page: the client:only islands reserve their final height', () => {
    for (const league of ['cfb', 'nfl'] as const) for (const on of [true, false]) {
        test(`[${league}] game-story/final-score-first ${on ? 'on' : 'off'}: WP and EP fallbacks mirror the charts`, async () => {
            const html = await render(league, on);
            const wp = island(html, 'WinProbabilityChart');
            expect(wp).toMatch(/^\s*<div class="row">\s*<div>\s*<h2 class="mb-0">Win Probability<\/h2>/);
            // the chart's text line, invisible, so it wraps to the same number of lines
            expect(wp).toMatch(/<p class="text-small invisible" aria-hidden="true">Game Excitement Index: \d+\.\d\d \| Odds: (\S+ -?[\d.]+|PUSH), O\/U [\d.]+ \| Download Chart<\/p>/);
            expect(wp).toMatch(BOX);
            const ep = island(html, 'ExpectedPointsChart');
            expect(ep).toMatch(/^\s*<div class="row">\s*<div>\s*<h2 class="mb-0">Expected Points<\/h2>\s*<p class="text-small invisible" aria-hidden="true">Download Chart<\/p>/);
            expect(ep).toMatch(BOX);
            // the header's local date: one invisible line until it mounts (both the desktop and the phone header)
            const dates = [...html.matchAll(/<astro-island\b[^>]*component-url="[^"]*\/LocalDate\.svelte"[^>]*>([\s\S]*?)<\/astro-island>/g)];
            expect(dates.length).toBe(2);
            for (const d of dates) expect(d[1]).toContain('<p class="text-small m-0 invisible" aria-hidden="true">&nbsp;</p>');
        });
    }

    test('the fallbacks track the charts: same headings and text, a 2:1 responsive canvas in a .row', () => {
        // Chart.js keeps its default 2:1 aspect only while no aspectRatio / maintainAspectRatio override exists
        for (const src of [WP_SRC, EP_SRC]) {
            expect(src).toContain('responsive: true');
            expect(src).not.toMatch(/aspectRatio/);
            expect(src).toMatch(/<div class="row">\s*<div>\s*(?:\{#if showOdds\}\s*)?<h2 class="mb-0">/);
        }
        // and the canvas is 2:1 from the moment the island mounts: waitForElement sleeps a tick before Chart.js sizes it,
        // and a bare canvas painted at its default 150px in between (a 39px drop and rise under it on a phone)
        const canvas = (id: string) => new RegExp(`<div class="w-100" {2}width="900" height="380" id="${id}_container"><canvas id="${id}Chart" style="display: block; box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 2 / 1;"></canvas></div>`);
        expect(WP_SRC).toMatch(canvas('wp'));
        expect(EP_SRC).toMatch(canvas('ep'));
        for (const words of ['Game Excitement Index:', 'Odds: {printSpread()}, O/U', 'Download Chart</a>']) expect(WP_SRC).toContain(words);
        expect(EP_SRC).toContain('<h2 class="mb-0">Expected Points</h2>\n        <p class="text-small"><a id="ep-download"');
    });
});
