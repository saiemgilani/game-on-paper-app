import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
// @ts-expect-error: a plain .mjs build script, no types
import { buildLeanCss, OUTPUT, SAFELIST, selectorText, SHEETS } from '../scripts/lean-css.mjs';

// 'lean-game-css' (on): the game page links public/assets/css/game-lean.css in place of the four sheets
// scripts/lean-css.mjs builds it from. Off, the head is today's: the four links, in order, nothing between them.
const GAME_ID = 401729745;
const NFL_ID = 401772944;
const payloads: Record<string, string> = {
    [`/cfb/${GAME_ID}/process`]: gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString(),
    [`/nfl/${NFL_ID}/process`]: gunzipSync(readFileSync(new URL('./fixtures/game-401772944-nfl.json.gz', import.meta.url))).toString(),
};
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const hit = Object.keys(payloads).find((p) => String(url).includes(p));
        if (!hit) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(payloads[hit], { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

const FOUR = '<link href="/assets/css/bootstrap.min.css" rel="stylesheet" crossorigin="anonymous">'
    + '<link href="/assets/css/base.css" rel="stylesheet">'
    + '<link href="/assets/css/nav-header.css" rel="stylesheet">'
    + '<link href="/assets/css/dark-game.css" rel="stylesheet">';
const LEAN = '<link href="/assets/css/game-lean.css" rel="stylesheet">';

describe('game-lean.css', () => {
    test('the committed sheet is what scripts/lean-css.mjs builds today (run `node scripts/lean-css.mjs` if not)', async () => {
        const committed = readFileSync(new URL(`../${OUTPUT}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
        expect(committed === (await buildLeanCss())).toBe(true);
    }, 120_000);

    test('add-only: a rule the last published sheet had stays after a regenerate, though no page source mentions it now; --prune drops it', async () => {
        // a final game page caches for a year and an old game-lean hash is answered with the current sheet
        // (utils/assetUrl.ts staleAssetResponse), so today's sheet must still carry every rule an older one did
        const committed = readFileSync(new URL(`../${OUTPUT}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
        const bootstrap = readFileSync(new URL('../public/assets/css/bootstrap.min.css', import.meta.url), 'utf8');
        // .offcanvas-header: a bootstrap rule no file the game page renders mentions (so not in today's sheet)
        expect(bootstrap).toContain('.offcanvas-header{');
        expect(committed).not.toContain('.offcanvas-header');
        const older = `${committed}.offcanvas-header{display:flex}\n`;
        const kept = await buildLeanCss(undefined, older);
        expect(kept).toContain('.offcanvas-header{');
        // a superset of the older sheet's selectors, in the source sheets' order: only that rule is new
        const sel = (css: string) => new Set(selectorText(css).split('\n'));
        expect([...sel(older)].filter((s) => !sel(kept).has(s))).toEqual([]);
        expect([...sel(kept)].filter((s) => !sel(committed).has(s)).every((s) => s.includes('offcanvas-header'))).toBe(true);
        // a rebuild from the add-only sheet is that sheet (what --check and the deploy's regenerate see)
        expect(await buildLeanCss(undefined, kept)).toBe(kept);
        expect(await buildLeanCss(undefined, '')).not.toContain('.offcanvas-header');
    }, 120_000);

    test('it keeps the sheets in order, their fonts, the dark-mode rules, and each runtime-built class family', () => {
        const css = readFileSync(new URL(`../${OUTPUT}`, import.meta.url), 'utf8');
        // bootstrap first (its @charset must be the file's first bytes), then the others, each after a marker
        expect(css.startsWith('@charset "UTF-8";')).toBe(true);
        const at = SHEETS.slice(1).map((s: string) => css.indexOf(`/* ${s} */`));
        expect(at.every((i: number, n: number) => i > 0 && (n === 0 || i > at[n - 1]))).toBe(true);
        expect(css).toContain("url('../fonts/chivo/Chivo-Regular.woff2')");
        expect(css).toContain('@media (prefers-color-scheme: dark)');
        expect(css).not.toContain('sourceMappingURL');
        const safe = (name: string) => SAFELIST.some((r: RegExp | string) => (typeof r === 'string' ? r === name : r.test(name)));
        for (const cls of ['hulk-bg-level-9', 'pi-td', 'play-marks']) {
            expect(safe(cls)).toBe(true);
            expect(css).toContain(`.${cls}`);
        }
        // what browser extensions inject, which dark-game.css darkens
        for (const id of ['bit-notification-bar-iframe', 'edge-translate-panel-body']) {
            expect(safe(id)).toBe(true);
            expect(css).toContain(`#${id}`);
        }
    });
});

let container: AstroContainer;
let game: any;
let nflGame: any;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    game = await retrieveProcessedGame(GAME_ID, 30);
    nflGame = await retrieveProcessedGame(NFL_ID, 30, 'nfl');
}, 60_000);

async function page(locals: Record<string, unknown> | undefined) {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(GamePage, {
        props: { id: GAME_ID, game },
        request: new Request(`https://gameonpaper.com/game/${GAME_ID}`),
        ...(locals ? { locals: locals as any } : {}),
    });
}

async function nflPage() {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(GamePage, {
        props: { id: NFL_ID, game: nflGame, league: 'nfl' },
        request: new Request(`https://gameonpaper.com/nfl/game/${NFL_ID}`),
        locals: { league: 'nfl' } as any,
    });
}

describe("the game page's stylesheets", () => {
    test('public and preview: one link, to game-lean.css, where the four were', async () => {
        for (const locals of [undefined, { league: 'cfb', preview: true }]) {
            const html = await page(locals);
            expect(html.split(LEAN)).toHaveLength(2); // exactly one link
            expect(html.match(/game-lean/g)).toHaveLength(1);
            for (const s of SHEETS) expect(html).not.toContain(`/assets/css/${s}`);
        }
    }, 120_000);

    test('the flag overridden off: the four links, in order and adjacent, and no game-lean', async () => {
        const html = await page({ league: 'cfb', preview: true, flagOverrides: { 'lean-game-css': false } });
        expect(html).toContain(FOUR);
        expect(html).not.toContain('game-lean');
    }, 60_000);

    test('every selector of the four sheets whose classes, tags and ids all sit on the rendered page is still in game-lean.css', async () => {
        // a class that reaches the page some way the token scan can't see (server data, an unscanned script) fails here.
        // Selectors are the innermost `selector{...}` blocks (inside @media too), split on commas the same way for both files.
        const selectors = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\r\n/g, '\n')
            .matchAll(/([^{}]+)\{[^{}]*\}/g)].map((m) => m[1].trim()).filter((s) => !s.startsWith('@'))
            .flatMap((s) => s.split(',').map((x) => x.trim().replace(/\s+/g, ' ')));
        const classes = (sel: string) => [...sel.replace(/url\([^)]*\)/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
        // element names: a lower-case word that starts a compound (`fieldset:disabled .btn`), not a class, id, pseudo or a
        // pseudo's argument (`:nth-of-type(odd)`, `:not(caption)`)
        const bare = (sel: string) => { let s = sel.replace(/\[[^\]]*\]/g, ''); while (/\([^()]*\)/.test(s)) s = s.replace(/\([^()]*\)/g, ''); return s; };
        const tags = (sel: string) => [...bare(sel).matchAll(/(?:^|[\s>+~])([a-z][a-z0-9]*)(?![\w-])/g)].map((m) => m[1]);
        const ids = (sel: string) => [...bare(sel).matchAll(/#(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]);
        const sheet = (f: string) => readFileSync(new URL(`../public/assets/css/${f}`, import.meta.url), 'utf8');
        const lean = new Set(selectors(readFileSync(new URL(`../${OUTPUT}`, import.meta.url), 'utf8')));
        // a CFB final and an NFL final: public pages of both leagues link the sheet
        for (const html of [await page({ league: 'cfb', preview: true }), await nflPage()]) {
            expect(html).toContain(LEAN);
            const used = new Set([...html.matchAll(/\sclass="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean));
            const needed = [...new Set(SHEETS.flatMap((s: string) => selectors(sheet(s))))]
                .filter((sel) => {
                    const c = classes(sel), t = tags(sel), i = ids(sel);
                    return c.length + t.length > 0 && c.every((x) => used.has(x)) && t.every((x) => new RegExp(`<${x}[\\s>/]`).test(html))
                        && i.every((x) => html.includes(`id="${x}"`));
                });
            expect(needed.length).toBeGreaterThan(200);
            expect(needed.filter((sel) => !lean.has(sel))).toEqual([]);
        }
    }, 120_000);

    test('on and off differ only in those links', async () => {
        const on = await page({ league: 'cfb', preview: true });
        const off = await page({ league: 'cfb', preview: true, flagOverrides: { 'lean-game-css': false } });
        const norm = (h: string) => h.replace(/astro-island uid="[^"]*"/g, '').replace(/uid="[^"]*"/g, '');
        expect(norm(on.replace(LEAN, FOUR))).toBe(norm(off));
    }, 120_000);
});
