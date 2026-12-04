import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';

// 'championship-gold-contrast' (preview): the championship gold's text and outline button are #b3a369, 2.5:1 on white,
// under WCAG AA's 4.5:1. With the flag on, each page shell that draws it (SchedulePage for the scoreboard,
// GenericPage for the bracket) puts gold-aa on its body, and the two stylesheets darken that text in light mode only.
// The slate is CFB championship week 2026 (fixtures/README.md), whose conference title games carry the gold.
const CCG = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/scoreboard-cfb-2026-ccg.json.gz', import.meta.url))).toString());
const ON = { league: 'cfb', preview: true };
const OFF = [{ league: 'cfb', preview: false }, { league: 'cfb', preview: true, flagOverrides: { 'championship-gold-contrast': false } }];

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const body = (html: string) => html.match(/<body[^>]*>/)?.[0];

async function scoreboard(locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2026, week: 15, isScoreboard: true, games: CCG },
        request: new Request('https://gameonpaper.com/'), locals: locals as any,
    });
}

async function generic(locals: Record<string, unknown>) {
    const { default: GenericPage } = await import('../src/layouts/GenericPage.astro');
    return container.renderToString(GenericPage, {
        props: { title: 'Playoff', subtitle: 'Bracket', slug: 'playoff', breadcrumbs: [] },
        request: new Request('https://gameonpaper.com/playoff'), locals: locals as any,
    });
}

describe.each([['SchedulePage', scoreboard], ['GenericPage', generic]] as const)('%s', (_, render) => {
    test('flag on: the body carries gold-aa and the flag root', async () => {
        expect(body(await render(ON))).toBe('<body class="gold-aa" data-flag="championship-gold-contrast">');
    });
    test('flag off (a public viewer, or the override): the body is a bare <body>', async () => {
        for (const locals of OFF) expect(body(await render(locals))).toBe('<body>');
    });
});

test('the championship week slate draws gold text the class reaches', async () => {
    expect(await scoreboard(ON)).toContain('text-championship');
});

// relative luminance and contrast ratio (WCAG 2.x)
const lum = (hex: string) => {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
};

describe.each(['index.css', 'nav-header.css'])('%s', (sheet) => {
    const css = readFileSync(new URL(`../public/assets/css/${sheet}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const at = css.indexOf('@media not all and (prefers-color-scheme: dark) {\n    .gold-aa')
        + css.indexOf('@media not all and (prefers-color-scheme: dark) {\n  .gold-aa') + 1;
    const block = css.slice(at, css.indexOf('\n}\n', at));

    test('every gold-aa rule sits in the light-mode block, so dark mode keeps #b3a369', () => {
        expect(at).toBeGreaterThan(0);
        expect(css.split('.gold-aa').length - 1).toBe(block.split('.gold-aa').length - 1);
        expect(block).toContain('.gold-aa .text-championship');
    });

    test('the gold text it sets is AA on white and on the light gray', () => {
        const colours = [...block.matchAll(/(?<!background-)color: #([0-9a-f]{6})/g)].map((m) => m[1]).filter((c) => c !== 'ffffff');
        expect(colours.length).toBeGreaterThan(0);
        for (const c of colours) {
            expect(contrast(c, 'ffffff')).toBeGreaterThanOrEqual(4.5);
            expect(contrast(c, 'f8f9fa')).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrast('b3a369', 'ffffff')).toBeLessThan(3); // today's gold, for the record
    });
});

test('dark-index.css is untouched: no gold-aa rule there', () => {
    expect(readFileSync(new URL('../public/assets/css/dark-index.css', import.meta.url), 'utf8')).not.toContain('gold-aa');
});
