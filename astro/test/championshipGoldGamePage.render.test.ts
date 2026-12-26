import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { withTokens } from './helpers/gopTokens';

// 'championship-gold-contrast' (on) on a title game's own page. The page loads championship.css, whose gold
// (#b3a369, 2.5:1 on white) colours its links, outline buttons and note. With the flag on, the body carries gold-aa
// (and the flag root), and championship.css darkens that gold text to #7d6e31 in light mode only. Off, the page is
// today's byte for byte. The game is a real title game: 401729745, the FCS Championship second round
// (gamePage.render.test.ts captures it), which isChampionshipEvent counts.
const GAME_ID = 401729745;
const apiPayload = gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString();
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${GAME_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(apiPayload, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

const ON = { league: 'cfb', preview: true };
const OFF_OVERRIDE = { league: 'cfb', preview: true, flagOverrides: { 'championship-gold-contrast': false } };

let container: AstroContainer;
let game: any;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    game = await retrieveProcessedGame(GAME_ID, 30);
}, 60_000);

async function page(locals: Record<string, unknown> | undefined, g: any = game) {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(GamePage, {
        props: { id: GAME_ID, game: g },
        request: new Request(`https://gameonpaper.com/game/${GAME_ID}`),
        ...(locals ? { locals: locals as any } : {}),
    });
}

const body = (html: string) => html.match(/<body[^>]*>/)?.[0];

describe('a title game\'s page', () => {
    test('it is one: championship.css loads', async () => {
        expect(await page(ON)).toContain('<link href="/assets/css/championship.css" rel="stylesheet">');
    }, 60_000);

    test('flag on: the body carries gold-aa and the flag root, and nothing else does', async () => {
        const html = await page(ON);
        expect(body(html)).toBe('<body class="gold-aa" data-flag="championship-gold-contrast">');
        expect(html.split('gold-aa').length - 1).toBe(1);
        expect(html.split('data-flag="championship-gold-contrast"').length - 1).toBe(1);
    }, 60_000);

    test("'on': a public viewer gets it too", async () => {
        for (const locals of [undefined, { league: 'cfb', preview: false }]) {
            expect(body(await page(locals))).toBe('<body class="gold-aa" data-flag="championship-gold-contrast">');
        }
    }, 120_000);

    test('flag off (the override, for a public or a preview viewer): the body is bare and gold-aa appears nowhere', async () => {
        for (const locals of [{ league: 'cfb', preview: false, flagOverrides: { 'championship-gold-contrast': false } }, OFF_OVERRIDE]) {
            const html = await page(locals);
            expect(body(html)).toBe('<body>');
            expect(html).not.toContain('gold-aa');
            expect(html).not.toContain('championship-gold-contrast');
        }
    }, 120_000);

    test('the flag changes nothing but the body\'s two attributes', async () => {
        const strip = (h: string) => h.replace('<body class="gold-aa" data-flag="championship-gold-contrast">', '<body>')
            .replace(/astro-island uid="[^"]*"/g, '').replace(/data-astro-cid-[a-z0-9]+/g, '').replace(/data-rendered-at="[^"]*"/g, '');
        expect(strip(await page(ON))).toBe(strip(await page(OFF_OVERRIDE)));
    }, 120_000);

    test('a game that is not a title game: no championship.css, so no gold-aa either', async () => {
        const plain = structuredClone(game);
        plain.header.gameNote = '';
        const html = await page(ON, plain);
        expect(html).not.toContain('championship.css');
        expect(body(html)).toBe('<body>');
    }, 60_000);
});

// relative luminance and contrast ratio (WCAG 2.x), as championshipGold.render.test.ts
const lum = (hex: string) => {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
};

describe('championship.css', () => {
    const css = withTokens(readFileSync(new URL('../public/assets/css/championship.css', import.meta.url), 'utf8')).replace(/\r\n/g, '\n')
        .replace(/\/\*[\s\S]*?\*\//g, ''); // the comments name the class and the colour; count only the rules
    const at = css.indexOf('@media not all and (prefers-color-scheme: dark) {\n    :where(.gold-aa)');
    const block = css.slice(at, css.indexOf('\n}', at));
    const rules = (src: string) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .map((m) => ({ sels: m[1].split(',').map((x) => x.trim().replace(/^.*\n/s, '')), body: m[2] }));
    const rule = (src: string, sel: string) => rules(src).filter((r) => r.sels.includes(sel)).map((r) => r.body).join('');
    const before = css.slice(0, at);

    test('every gold-aa rule sits in the light-mode block, so dark mode keeps #b3a369', () => {
        expect(at).toBeGreaterThan(0);
        expect(css.split('gold-aa').length - 1).toBe(block.split('gold-aa').length - 1);
        expect(css.split('#7d6e31').length - 1).toBe(block.split('#7d6e31').length - 1);
        // the gold itself is untouched: the fills and dark mode still read #b3a369
        expect(before).toMatch(/--bs-primary: #b3a369;/);
    });

    // each light-mode gold text rule above gets a darker twin with the same specificity (:where adds none) and the same
    // !important, so it wins where its twin wins and nowhere else (a bare `a` must not beat a nav link's own colour)
    const TEXT_RULES = ['a', 'a:hover', '.championship-text', '.btn-outline-primary'];
    test.each(TEXT_RULES)('%s: darkened, with the same weight as the rule it overrides', (sel) => {
        const orig = rule(before.slice(0, before.indexOf('@media')), sel);
        const twin = rule(block, `:where(.gold-aa) ${sel}`);
        expect(orig).toMatch(/(?<![a-z-])color:/);
        expect(twin).toMatch(/(?<![a-z-])color: #7d6e31/);
        expect(/(?<![a-z-])color:[^;]*!important/.test(twin)).toBe(/(?<![a-z-])color:[^;]*!important/.test(orig));
        if (/border-color/.test(orig)) expect(twin).toMatch(/border-color: #7d6e31;/);
    });

    test('the outline button\'s hover, pressed and selection fill darkens with its text, and its text turns white', () => {
        // pressed: bootstrap 5.0's own pressed fill is #0d6efd, under the !important gold text, unless this rule covers it
        for (const sel of [':hover', '::selection', ':active', '.active']) {
            const twin = rule(block, `:where(.gold-aa) .btn-outline-primary${sel}`);
            expect(twin).toMatch(/background-color: #7d6e31 !important/);
            expect(twin).toMatch(/(?<![a-z-])color: #ffffff !important/);
        }
    });

    test('the gold text it sets is AA on white and on the light gray; the hover\'s white text is AA on it', () => {
        expect(contrast('7d6e31', 'ffffff')).toBeGreaterThanOrEqual(4.5);
        expect(contrast('7d6e31', 'f8f9fa')).toBeGreaterThanOrEqual(4.5);
        expect(contrast('b3a369', 'ffffff')).toBeLessThan(3); // today's gold, for the record
    });
});
