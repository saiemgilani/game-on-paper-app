import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';

import type { PlayoffProjection } from '../src/resources/playoff';
import { buildBracket } from '../src/utils/playoff';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../src/resources/sdv';

// 'championship-gold-contrast' (preview): the championship gold's text and outline button are #b3a369, 2.5:1 on white,
// under WCAG AA's 4.5:1. With the flag on, each gold element (the scoreboard's title-game cards and phone rows, the
// bracket's champion) carries gold-aa, and the two stylesheets darken it in light mode only. The class sits on the
// element, not the body, so a flag-off render (and every other preview render) is byte for byte today's.
// The slate is CFB championship week 2026 (fixtures/README.md), whose conference title games carry the gold; the
// bracket is the 2026 playoff projection (playoffProjection.test.ts).
const CCG = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/scoreboard-cfb-2026-ccg.json.gz', import.meta.url))).toString());
const PROJ: PlayoffProjection = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/playoff-projection-2026.json.gz', import.meta.url))).toString());
const ON = { league: 'cfb', preview: true };
const OFF = [{ league: 'cfb', preview: false }, { league: 'cfb', preview: true, flagOverrides: { 'championship-gold-contrast': false } }];

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function scoreboard(locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2026, week: 15, isScoreboard: true, games: CCG },
        request: new Request('https://gameonpaper.com/'), locals: locals as any,
    });
}

async function bracket(locals: Record<string, unknown>) {
    const { default: PlayoffBracket } = await import('../src/components/PlayoffBracket.astro');
    const rating = new Map(PROJ.teams.map((t) => [t.team_id, t.rating]));
    const { rounds, champion } = buildBracket(PROJ.field, (a: string, b: string, home: boolean) =>
        calculatePredictedWinProb(calculatePredictedPointMargin(rating.get(b), rating.get(a), !home))!);
    const names = Object.fromEntries(PROJ.teams.map((t) => [t.team_id, t.name]));
    return container.renderToString(PlayoffBracket, { props: { rounds, champion, names, abbrs: names }, locals: locals as any });
}

// the class attribute of every element that carries a gold class
const goldTags = (html: string) => [...html.matchAll(/<[a-z]+ [^>]*class="([^"]*(?:text|btn-outline)-championship[^"]*)"[^>]*>/g)].map((m) => m[0]);

describe.each([['the scoreboard', scoreboard], ['the bracket', bracket]] as const)('%s', (_, render) => {
    test('flag on: every gold element carries gold-aa, under a flag root; the body does not', async () => {
        const html = await render(ON);
        const tags = goldTags(html);
        expect(tags.length).toBeGreaterThan(0);
        for (const t of tags) {
            expect(t).toMatch(/class="[^"]*\bgold-aa\b/);
        }
        // the root: on a card (GameThumb's own root), a phone row's note, a bracket cell
        expect(html).toContain('data-flag="championship-gold-contrast"');
        // gold-aa only ever sits beside a gold class
        expect(html.split('gold-aa').length - 1).toBe(tags.length);
        expect(html).not.toMatch(/<body[^>]*gold-aa/);
    });
    test('flag off (a public viewer, or the override): no gold-aa and no flag root', async () => {
        for (const locals of OFF) {
            const html = await render(locals);
            expect(goldTags(html).length).toBeGreaterThan(0);
            expect(html).not.toContain('gold-aa');
            expect(html).not.toContain('championship-gold-contrast');
        }
    });
    test('the flag changes nothing but those attributes', async () => {
        const strip = (h: string) => h.replace(/ gold-aa/g, '').replace(/ data-flag="championship-gold-contrast"/g, '')
            .replace(/astro-island uid="[^"]*"/g, '').replace(/data-astro-cid-[a-z0-9]+/g, '');
        expect(strip(await render(ON))).toBe(strip(await render(OFF[1])));
    });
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
        expect(block).toContain('.gold-aa.text-championship');
        expect(block).not.toMatch(/\.gold-aa \./); // on the element itself: a descendant selector would need a class above it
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
