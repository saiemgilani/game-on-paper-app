import { readdirSync, readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { JSDOM } from 'jsdom';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { SPECIAL_IMAGES, SPECIAL_IMAGES_DARK } from '../src/utils/constants';
import { chartExportTitle, composeChartPng, exportLinkClass, pngFileName } from '../src/utils/chartExport';

// 'print-export' (ACC-2026-0297): PrintExport.astro is the one line each surface (the team, player and usage boards,
// both team pages, the Matchup Builder, the game pages) renders. Off, it renders nothing, so those pages are byte-for-byte today's.
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });

async function render(locals: Record<string, unknown>, props: { game?: boolean } = {}) {
    const { default: PrintExport } = await import('../src/components/PrintExport.astro');
    return container.renderToString(PrintExport, { props, request: new Request('https://gameonpaper.com/year/2025/teams'), locals: locals as any });
}

test.each([
    ['the team page: a slot as wide as the window', '<div class="team-chart-cq"><div class="team-chart-slot"><astro-island><div class="container"><canvas></canvas></div></astro-island></div></div>', true],
    ['the season team page: a panel in a .container', '<div class="container mb-3"><div class="panel"><astro-island><div class="container"><canvas></canvas></div></astro-island></div></div>', false],
    ['a game page: a panel in a .container-fluid', '<div class="container-fluid"><div class="row"><astro-island><canvas></canvas></astro-island></div></div>', false],
])('the Download PNG line on %s', (_, html, own) => {
    const panel = new JSDOM(html).window.document.querySelector('astro-island')!;
    expect(exportLinkClass(panel).split(' ').includes('container')).toBe(own);
    expect(exportLinkClass(panel)).toMatch(/print-export-control text-small text-end mb-2$/);
});
test('the component places the line with exportLinkClass', () => {
    expect(readFileSync(new URL('../src/components/PrintExportTools.astro', import.meta.url), 'utf8')).toContain('p.className = exportLinkClass(panel);');
});

describe('the print-export gate', () => {
    test('public: every reader gets the button', async () => {
        const button = /<button [^>]*data-print-page[^>]*>Print<\/button>/;
        expect(await render({})).toMatch(button);
        expect(await render({}, { game: true })).toMatch(button);
    });

    test('off (an admin override): not a byte', async () => {
        expect((await render({ flagOverrides: { 'print-export': false } })).trim()).toBe('');
        expect((await render({ preview: true, flagOverrides: { 'print-export': false } })).trim()).toBe('');
    });

    test('on: the Print button, the print stylesheet, and the stylesheet only for print', async () => {
        const html = await render({ preview: true });
        expect(html).toContain('data-flag="print-export"');
        expect(html).toMatch(/<button type="button" class="btn btn-sm btn-outline-secondary" data-print-page>Print<\/button>/);
        expect(html).toContain('PrintExportTools.astro?astro&type=script');   // the Download PNG links' module
        expect(html).toContain('@media print {');
        expect(html).toContain('@media print and (prefers-color-scheme: dark)');
        // every rule sits inside a print query: nothing outside one restyles the screen
        const css = html.match(/<style>([\s\S]*?)<\/style>/)![1];
        const outside = css.replace(/@media print[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '').trim();
        expect(outside).toBe('');
        // the controls hide themselves in print
        expect(css).toMatch(/\.print-export-control \{ display: none !important; \}/);
    });

    test('dark-theme print: text outranks the dark sheets, tints and logos go back to light', async () => {
        const css = (await render({ preview: true })).match(/<style>([\s\S]*?)<\/style>/)![1];
        const dark = css.slice(css.indexOf('@media print and (prefers-color-scheme: dark)'));
        // an id in :not() beats the class-level !important rules in dark-*.css (.text-muted, .badge)
        expect(dark).toContain('body :not(#print) { color: black !important; }');
        // rank shading (hulk-bg-*) is the one background a printed table keeps
        expect(dark).toContain('body :not(#print):not([class*="hulk-bg-"]) { background-color: transparent !important; }');
        expect(dark.match(/background-color:/g)).toHaveLength(1);
        // the target tree's arcs are filled with currentColor: same colors as nav-header.css, or they print grey
        const light = readFileSync(new URL('../public/assets/css/nav-header.css', import.meta.url), 'utf8');
        for (const [cls, level] of [['hulk-text-green', 9], ['hulk-text-purple', 0]] as const) {
            const color = light.match(new RegExp(`\\.hulk-text-level-${level}, \\.${cls} \\{\\s*color: ([^;]+);`))![1];
            expect(dark).toContain(`body .${cls}:not(#print) { color: ${color} !important; }`);
        }
        // the site's own logos (DarkModeLogos.astro) keep their light image instead of falling back to ESPN's
        const own = Object.keys(SPECIAL_IMAGES).sort().map((id) => `:not(.team-logo-${id})`).join('');
        expect(dark).toContain(`img[class*="team-logo-"]:not(#print)${own} { content: normal !important; }`);
        for (const id of Object.keys(SPECIAL_IMAGES_DARK)) expect(dark).toContain(`img.team-logo-${id}:not(#print) { content: url('${SPECIAL_IMAGES[id]}') !important; }`);
    });

    test('print uses the full paper width, without the labels of hidden controls', async () => {
        const css = (await render({ preview: true })).match(/<style>([\s\S]*?)<\/style>/)![1];
        expect(css).toContain('.container { max-width: none !important; }');
        expect(css).toMatch(/select, input, label,/);
        expect(css).toContain('details:not([open]), .print-export-control { display: none !important; }');
        // a radar's two charts share a page
        expect(css).toContain('max-height: 4.2in !important');
        expect(css).toContain('.team-chart-slot { min-height: 0 !important; }');
    });
});

describe('game pages (<PrintExport game />)', () => {
    const gameCss = (html: string) => html.match(/<style data-print-game>([\s\S]*?)<\/style>/)?.[1];

    test('off: not a byte', async () => {
        expect(await render({ flagOverrides: { 'print-export': false } }, { game: true })).toBe('');
        expect(await render({ preview: true, flagOverrides: { 'print-export': false } }, { game: true })).toBe('');
    });

    test('the other pages never carry the game rules, and keep their container', async () => {
        const html = await render({ preview: true });
        expect(gameCss(html)).toBeUndefined();
        expect(html).toContain('<div class="container print-export-control text-end mt-2" data-flag="print-export">');
    });

    test('on: the shared rules, then the game rules, every one inside a print query', async () => {
        const html = await render({ preview: true }, { game: true });
        // the button sits inside the page's own container
        expect(html).toContain('<div class="print-export-control text-end mt-2" data-flag="print-export">');
        expect(html.indexOf('<style data-print-game>')).toBeGreaterThan(html.indexOf('<style>'));
        const css = gameCss(html)!.replace(/\/\*[\s\S]*?\*\//g, '');
        expect(css.match(/@media/g)).toHaveLength(1);
        // bar the one that holds a panel open while its charts get ready
        expect(css.replace(/@media print \{(?:[^{}]*\{[^}]*\})*\s*\}/, '').trim()).toMatch(/^\.panel > \.print-open \{[^{}]*\}$/);
        // the score is a <header>, which the shared rules hide
        expect(css).toContain('header.blog-header.d-lg-none { display: block !important; }');
        // closed panels print; All Plays only when it was opened
        expect(css).toContain('.panel > .collapse, .panel > .collapsing { display: block !important; height: auto !important; overflow: visible !important; }');
        expect(css).toContain('#all-plays:not(.show)) { display: none !important; }');
    });

    test('a shot chart with nothing drawn says so, never a blank box, loaded or not', async () => {
        const css = gameCss(await render({ preview: true }, { game: true }))!;
        expect(css).toContain('.nba-chart:not(:has(g)) { display: none !important; }');
        expect(css).toContain('astro-island:has(.nba-chart):not(:has(.nba-chart g))::after { content: "The charts here had not loaded when this page was printed."');
    });

    test('basketball team stats and player views split between pages, so no heading is left alone on one', async () => {
        const css = gameCss(await render({ preview: true }, { game: true }))!;
        expect(css).toContain('.panel-body [data-view] > .row, #team-grid { display: block; }');
        const src = (f: string) => readFileSync(new URL(`../src/components/nba/game/${f}`, import.meta.url), 'utf8');
        expect(src('NbaTeamGrid.astro')).toContain('<div class="row g-4" id="team-grid">');
        expect(src('NbaPlayerBoxViews.astro')).toContain('<div class="pbv-view" data-view={v}>');
    });

    // an iPhone lays paper out under its screen's width in the media queries: the phone's stacked play rows would print,
    // and their flex table leaves half-page gaps (scripts/ios-print prints one to check)
    test('a play prints as a table row, whatever the phone layout made of it', async () => {
        const css = gameCss(await render({ preview: true }, { game: true }))!;
        const phone = readFileSync(new URL('../src/components/game/plays/PbpTextRowStyle.astro', import.meta.url), 'utf8');
        expect(phone).toContain('table.pbp-tr { display: flex;');
        // doubled class: outranks the phone rules without !important, which would bring back rows the filters hide inline
        expect(css).toContain('table.pbp-tr.pbp-tr { display: table; overflow: visible; }');
        expect(css).toContain('table.pbp-tr.pbp-tr > * > tr:not(.accordion-body), table.pbp-tr.pbp-tr > tbody > tr.accordion-body.show { display: table-row; }');
        expect(css).not.toMatch(/pbp-tr[^{}]*\{[^}]*display:[^;]*!important/);
    });

    // paper is under 768px wide, so a wide-only name (`d-none d-md-inline`) vanishes with its phone twin unless put back
    test('every wide twin of a phone-only element on the pages is put back on paper', async () => {
        const css = gameCss(await render({ preview: true }, { game: true }))!;
        const dirs = ['game', 'nba/game'].map((d) => new URL(`../src/components/${d}/`, import.meta.url));
        const twins = new Set(dirs.flatMap((d) => readdirSync(d, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(astro|svelte)$/.test(f)).flatMap((f) =>
            [...readFileSync(new URL(f.replaceAll('\\', '/'), d), 'utf8').matchAll(/\bd-none (d-md-[a-z-]+)/g)].map((m) => m[1]))));
        // the inline-block one is a button (By period), and paper has none
        twins.delete('d-md-inline-block');
        expect(twins.size).toBeGreaterThan(0);
        for (const t of twins) expect(css).toContain(`.d-none.${t}`);
        // the folded fourth-down explainer too: its toggle doesn't print
        expect(css).toContain('#decision-summary-explainer');
    });

    test('the ids and classes the game rules name are still on the pages', () => {
        const src = (p: string) => readFileSync(new URL(`../src/components/${p}`, import.meta.url), 'utf8');
        for (const page of ['game/GamePage.astro', 'game/PreGamePage.astro', 'nba/game/NbaGamePage.astro']) expect(src(page)).toContain('<PrintExport game />');
        const game = src('game/GamePage.astro');
        for (const s of ['id="all-plays"', 'id="team-stats"', 'id="player-stats"', 'game-nav-sticky']) expect(game).toContain(s);
        expect(src('game/GamePhoneBlock.astro')).toContain('"gp-phone"');
        expect(src('nba/game/NbaGamePage.astro')).toContain('id="shots"');
        expect(src('game/GameHeader.astro')).toMatch(/<header class="[^"]*blog-header[^"]*d-lg-none/);
    });
});

describe('chart image naming', () => {
    test('title: the page title without the site name, then the panel heading without its toggle', () => {
        expect(chartExportTitle('Alabama | 2025 advanced stats | Game on Paper', '\n  Team Radar\n  [show/hide]\n')).toBe('Alabama | 2025 advanced stats: Team Radar');
        expect(chartExportTitle('Matchup Builder | Game on Paper', undefined)).toBe('Matchup Builder');
        expect(chartExportTitle('Matchup Builder | Game on Paper', null)).toBe('Matchup Builder');
    });

    test('file name: lowercase words joined by dashes, never empty', () => {
        expect(pngFileName('Alabama | 2025 advanced stats: Team Radar')).toBe('alabama-2025-advanced-stats-team-radar.png');
        expect(pngFileName('  ')).toBe('chart.png');
    });
});

describe('composeChartPng', () => {
    afterEach(() => vi.unstubAllGlobals());

    function fakeDom() {
        const calls: unknown[][] = [];
        const out = {
            width: 0, height: 0,
            getContext: () => new Proxy({}, {
                get: (_t, k) => (...args: unknown[]) => { calls.push([k, ...args]); },
                set: (_t, k, v) => { calls.push([k, v]); return true; },
            }),
            toDataURL: (type: string) => `data:${type};fake`,
        };
        vi.stubGlobal('window', { devicePixelRatio: 2 });
        vi.stubGlobal('document', { createElement: () => out });
        return { out, calls };
    }
    const page = { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(0, 0, 0)', fontFamily: 'sans-serif' };

    test('one canvas: the WP download layout (title band, chart, footer), unchanged', () => {
        const { out, calls } = fakeDom();
        const src = { width: 800, height: 400 } as HTMLCanvasElement;
        expect(composeChartPng([src], 'T', 'F', page)).toBe('data:image/png;fake');
        // pad 32, title 60, footer 48 at dpr 2
        expect([out.width, out.height]).toEqual([800 + 64, 400 + 60 + 48 + 64]);
        expect(calls).toContainEqual(['drawImage', src, 32, 92]);
        expect(calls).toContainEqual(['fillText', 'T', 32, 68, 800]);
        expect(calls).toContainEqual(['fillText', 'F', 32, out.height - 32, 800]);
    });

    test("a radar's two canvases sit side by side, a pad apart, under one title", () => {
        const { out, calls } = fakeDom();
        const off = { width: 400, height: 400 } as HTMLCanvasElement, def = { width: 400, height: 380 } as HTMLCanvasElement;
        composeChartPng([off, def], 'T', 'F', page);
        expect(out.width).toBe(400 + 32 + 400 + 64);
        expect(out.height).toBe(400 + 60 + 48 + 64);
        expect(calls).toContainEqual(['drawImage', off, 32, 92]);
        expect(calls).toContainEqual(['drawImage', def, 32 + 400 + 32, 92]);
        expect(calls).toContainEqual(['fillText', 'T', 32, 68, 832]);
    });
});
