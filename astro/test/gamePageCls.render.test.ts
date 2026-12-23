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
// 'static-wp-line' renders the WP chart's text with the page on a game that is not live, so the WP fallback's invisible
// copy is for a live game, or that flag overridden off (staticWp = false).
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

async function render(league: 'cfb' | 'nfl', on: boolean, edit: (game: any) => void = () => {}, flags: Record<string, boolean> = {}, staticWp = false) {
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const prefix = league === 'nfl' ? '/nfl' : '';
    const game = structuredClone(games[league]);
    edit(game);
    return container.renderToString(Page, {
        props: { id: GAMES[league], game },
        request: new Request(`https://gameonpaper.com${prefix}/game/${GAMES[league]}`),
        locals: { league, flagOverrides: { 'game-story': on, 'final-score-first': on, 'static-wp-line': staticWp, ...flags } } as any,
    });
}
// the fallback's invisible copy of the WP chart's text line
const wpTextLine = (wp: string) => wp.match(/<p class="text-small invisible" aria-hidden="true">([\s\S]*?)<\/p>/)?.[1];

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
            // (the GEI value in the chart's px-1 span)
            expect(wpTextLine(wp)).toMatch(/^Game Excitement Index: <span class="px-1">\d+\.\d\d<\/span> \| Odds: (\S+ -?[\d.]+|PUSH), O\/U [\d.]+ \| Download Chart$/);
            expect(wp).toMatch(BOX);
            const ep = island(html, 'ExpectedPointsChart');
            expect(ep).toMatch(/^\s*<div class="row">\s*<div>\s*<h2 class="mb-0">Expected Points<\/h2>\s*<p class="text-small invisible" aria-hidden="true">Download Chart<\/p>/);
            expect(ep).toMatch(BOX);
            // the header's local date (desktop and phone header): the same line, server-formatted and invisible, until it mounts
            const dates = [...html.matchAll(/<astro-island\b[^>]*component-url="[^"]*\/LocalDate\.svelte"[^>]*>([\s\S]*?)<\/astro-island>/g)];
            expect(dates.length).toBeGreaterThan(0);
            for (const d of dates) expect(d[1]).toMatch(/^\s*<p class="text-small m-0 invisible" aria-hidden="true">Final - [A-Z][a-z]+ \d{1,2}, \d{4} at \d{1,2}:\d{2}\s?[AP]M \S+<\/p>/);
        });
    }

    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] 'static-wp-line' (public): the page's own head sits above a WP fallback of only the 2:1 canvas box`, async () => {
            const html = await render(league, true, () => {}, {}, true);
            const wp = island(html, 'WinProbabilityChart');
            expect(wp).toMatch(BOX);
            // nothing held twice: the text is in the page's head, not repeated invisibly under it
            expect(wp).not.toContain('Win Probability</h2>');
            expect(wpTextLine(wp)).toBeUndefined();
            const head = html.match(/<div class="row" data-flag="static-wp-line"[^>]*>[\s\S]*?<\/div>\s*<\/div>/)![0];
            expect(head).toContain('<h2 class="mb-0">Win Probability</h2>');
            expect(head).not.toContain('invisible');
        });
    }

    test('a live game: the line carries Current and no GEI, as the chart does mid-game', async () => {
        // ('static-wp-line' on, as it is in public: a live game keeps the line in the fallback)
        const wp = island(await render('cfb', true, (g) => {
            g.header.competitions[0].status.type = { ...g.header.competitions[0].status.type, completed: false, name: 'STATUS_IN_PROGRESS', description: 'In Progress', state: 'in' };
        }, {}, true), 'WinProbabilityChart');
        expect(wpTextLine(wp)).toMatch(/^Odds: (\S+ -?[\d.]+|PUSH), O\/U [\d.]+ \| Current: \S+ 00\.0% \| Download Chart$/);
    });

    test('no spread: the no-odds note is held too; the lens row follows its flag', async () => {
        const noSpread = (g: any) => { for (const p of g.plays) p.gameSpreadAvailable = false; };
        const wp = island(await render('cfb', true, noSpread, { 'cfb-wp-naive-lens': true }), 'WinProbabilityChart');
        expect(wp).toMatch(/<p class="m-0 text-muted text-small invisible" aria-hidden="true">ESPN does not list betting odds for this game, so we've used default values: \S+ -2\.5, O\/U 55\.5\.<\/p>/);
        expect(wp).toMatch(/<div class="btn-group btn-group-sm mb-2 flex-wrap invisible" aria-hidden="true">(\s*<span class="btn btn-outline-secondary">[^<]+<\/span>){2,}/);
        const withSpread = (g: any) => { for (const p of g.plays) p.gameSpreadAvailable = true; };
        const plain = island(await render('cfb', true, withSpread, { 'cfb-wp-naive-lens': false }), 'WinProbabilityChart');
        expect(plain).not.toContain('ESPN does not list betting odds');
        expect(plain).not.toContain('btn-group');
    });

    test('the fallbacks track the charts: same headings and text, a 2:1 responsive canvas in a .row', () => {
        // Chart.js keeps its default 2:1 aspect only while no aspectRatio / maintainAspectRatio override exists
        for (const src of [WP_SRC, EP_SRC]) {
            expect(src).toContain('responsive: true');
            expect(src).not.toMatch(/(aspectRatio|maintainAspectRatio)\s*:/);
            // ('static-wp-line' wraps the WP chart's head in {#if !staticHead}: the page renders it then)
            expect(src).toMatch(/<div class="row">\s*<div>\s*(?:\{#if !staticHead\}\s*)?(?:\{#if showOdds\}\s*)?<h2 class="mb-0">/);
        }
        // and the canvas is 2:1 from the moment the island mounts: waitForElement sleeps a tick before Chart.js sizes it,
        // and a bare canvas painted at its default 150px in between (a 39px drop and rise under it on a phone)
        const canvas = (id: string) => new RegExp(`<div class="w-100" {2}width="900" height="380" id="${id}_container"><canvas id="${id}Chart" style="display: block; box-sizing: border-box; width: 100%; height: auto; aspect-ratio: 2 / 1;"></canvas></div>`);
        for (const [id, source] of [['wp', WP_SRC], ['ep', EP_SRC]]) {
            expect(source).toContain("toBase64Image('image/png')");
            expect(source).toContain('download={`game-' + id + '-${id}.png`}');
            expect(source).toContain(`href="#${id}Chart" inert>Download Chart`);
            expect(source).toMatch(/download\.onclick =[\s\S]+download\.removeAttribute\('inert'\)/);
        }
        expect(WP_SRC).toMatch(canvas('wp'));
        expect(EP_SRC).toMatch(canvas('ep'));
        for (const words of ["Game Excitement Index:</a> <span class={`${geiPctl.ramp_class ?? ''} px-1`}", 'Odds: {printSpread()}, O/U', 'Download Chart</a>', 'Current: {currentHomeWp']) expect(WP_SRC).toContain(words);
        // and LocalDate's line is "<prefix> - <date>", which the header's fallback copies
        const localDate = readFileSync(new URL('../src/components/LocalDate.svelte', import.meta.url), 'utf8');
        expect(localDate).toContain('{`${prefix} - ${formattedDate}`}');
        expect(EP_SRC).toContain('<h2 class="mb-0">Expected Points</h2>\n        <p class="text-small"><a id="ep-download"');
    });
});
