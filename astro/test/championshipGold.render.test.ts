import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';

import type { PlayoffProjection } from '../src/resources/playoff';
import { buildBracket } from '../src/utils/playoff';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../src/resources/sdv';
import { withTokens } from './helpers/gopTokens';

// 'championship-gold-contrast' (on): the championship gold's text and outline button are #b3a369, 2.5:1 on white,
// under WCAG AA's 4.5:1. With the flag on, each gold element (the scoreboard's title-game cards and phone rows, the
// bracket's champion) carries gold-aa, and the two stylesheets darken it in light mode only. The class sits on the
// element, not the body, so a flag-off render (and every other preview render) is byte for byte today's.
// The slate is CFB championship week 2026 (fixtures/README.md), whose conference title games carry the gold; the
// bracket is the 2026 playoff projection (playoffProjection.test.ts).
const CCG = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/scoreboard-cfb-2026-ccg.json.gz', import.meta.url))).toString());
const PROJ: PlayoffProjection = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/playoff-projection-2026.json.gz', import.meta.url))).toString());
const ON = { league: 'cfb', preview: true };
// the flag is on for everyone, so off is the override: for a public viewer and for a preview one
const OFF = [{ league: 'cfb', flagOverrides: { 'championship-gold-contrast': false } }, { league: 'cfb', preview: true, flagOverrides: { 'championship-gold-contrast': false } }];
const PUBLIC = { league: 'cfb' };

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

// the slate's title games, final; and the same games live and close late, which takes the phone row's spice-cue note
const TITLE_GAMES = CCG.filter((g: any) => (g.competitions[0].notes?.[0]?.headline ?? '').includes('Championship'));
const LIVE_TITLE_GAMES = TITLE_GAMES.map((final: any) => {
    const e = structuredClone(final);
    for (const c of e.competitions[0].competitors) c.score = '17';
    const live = { clock: 120, displayClock: '2:00', period: 4,
        type: { ...e.status.type, name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, detail: '2:00 - 4th', shortDetail: '2:00 - 4th' } };
    e.status = live; e.competitions[0].status = live;
    return e;
});

async function scoreboard(locals: Record<string, unknown>, games: any[] = CCG) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2026, week: 15, isScoreboard: true, games },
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

const liveScoreboard = (locals: Record<string, unknown>) => scoreboard(locals, LIVE_TITLE_GAMES);

// the NFL: the 2025 conference championships (fixtures/scoreboard-nfl-2025-post.json.gz, week 3), whose notes carry the gold
const NFL_CCG = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/scoreboard-nfl-2025-post.json.gz', import.meta.url))).toString())
    .filter((e: any) => e.week.number === 3);
async function nflScoreboard(locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2025, seasontype: 3, week: 3, isScoreboard: false, games: NFL_CCG },
        request: new Request('https://gameonpaper.com/nfl/year/2025/type/3/week/3'), locals: { ...locals, league: 'nfl' } as any,
    });
}

// the class attribute of every element that carries a gold class
const goldTags = (html: string) => [...html.matchAll(/<[a-z][a-z0-9]* [^>]*class="([^"]*(?:text|btn-outline)-championship[^"]*)"[^>]*>/g)].map((m) => m[0]);

// cards: the page draws title-game cards (each its own root); liveRow: its phone rows take the spice-cue note branch
const CASES = [
    ['the scoreboard', scoreboard, { cards: true, liveRow: false }],
    ['the scoreboard, its title games live and close', liveScoreboard, { cards: true, liveRow: true }],
    ['the NFL conference championships', nflScoreboard, { cards: true, liveRow: false }],
    ['the bracket', bracket, { cards: false, liveRow: false }],
] as const;
describe.each(CASES)('%s', (_, render, want) => {
    test('flag on: every gold element carries gold-aa, under a flag root; the body does not', async () => {
        const html = await render(ON);
        const tags = goldTags(html);
        expect(tags.length).toBeGreaterThan(0);
        for (const t of tags) {
            expect(t).toMatch(/class="[^"]*\bgold-aa\b/);
        }
        // the roots: one per title-game card (GameThumb's own root, around its gold), one per phone row's gold note, one per
        // gold bracket cell. Each card and each row has exactly one gold note, and a bracket cell is its own root.
        const notes = tags.filter((t) => /^<(p|span) /.test(t) || t.startsWith('<td ')).length;
        expect(notes).toBeGreaterThan(0);
        expect(html.split('data-flag="championship-gold-contrast"').length - 1).toBe(notes);
        // a card's root is the card itself (the evidence card crops to it), one per card, and each card has one gold <p> note
        const cardNotes = tags.filter((t) => t.startsWith('<p ')).length;
        expect(cardNotes > 0).toBe(want.cards);
        expect(html.match(/<div class="row border rounded[^"]*" data-flag="championship-gold-contrast"/g)?.length ?? 0).toBe(cardNotes);
        // gold-aa only ever sits beside a gold class
        expect(html.split('gold-aa').length - 1).toBe(tags.length);
        expect(html).not.toMatch(/<body[^>]*gold-aa/);
    });
    test("'on': a public viewer gets gold-aa on every gold element", async () => {
        const html = await render(PUBLIC);
        const tags = goldTags(html);
        expect(tags.length).toBeGreaterThan(0);
        for (const t of tags) expect(t).toMatch(/class="[^"]*\bgold-aa\b/);
        // and only there
        expect(html.split('gold-aa').length - 1).toBe(tags.length);
    });
    test('flag off (the override, for a public or a preview viewer): no gold-aa and no flag root', async () => {
        for (const locals of OFF) {
            const html = await render(locals);
            expect(goldTags(html).length).toBeGreaterThan(0);
            expect(html).not.toContain('gold-aa');
            expect(html).not.toContain('championship-gold-contrast');
        }
    });
    test('the phone row\'s note: the spice-cue branch (a live, close title game) or the plain one', async () => {
        const html = await render(ON);
        // GameCompactRow's spice-cue note is the flex span; its plain note is the truncating one
        const cueNote = /<span class="gb-note small d-flex justify-content-center overflow-hidden text-championship gold-aa"/.test(html);
        const plainNote = /<span class="gb-note small text-center text-truncate text-championship gold-aa"/.test(html);
        expect(cueNote).toBe(want.liveRow);
        expect(plainNote).toBe(want.cards && !want.liveRow);
    });
    test('the flag changes nothing but those attributes', async () => {
        const strip = (h: string) => h.replace(/ gold-aa/g, '').replace(/ data-flag="championship-gold-contrast"/g, '')
            .replace(/astro-island uid="[^"]*"/g, '').replace(/data-astro-cid-[a-z0-9]+/g, '').replace(/data-rendered-at="[^"]*"/g, ''); // a live page stamps its render time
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
    const css = withTokens(readFileSync(new URL(`../public/assets/css/${sheet}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
    const at = css.indexOf('@media not all and (prefers-color-scheme: dark) {\n    .gold-aa')
        + css.indexOf('@media not all and (prefers-color-scheme: dark) {\n  .gold-aa') + 1;
    const block = css.slice(at, css.indexOf('\n}\n', at));

    test('every gold-aa rule sits in the light-mode block, so dark mode keeps #b3a369', () => {
        expect(at).toBeGreaterThan(0);
        expect(css.split('.gold-aa').length - 1).toBe(block.split('.gold-aa').length - 1);
        // the text rule, by its exact selector (not a substring: '.gold-aa.text-championship:hover' must not pass)
        const rules = [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sels: m[1].split(',').map((x) => x.trim()), body: m[2] }));
        expect(rules.filter((r) => r.sels.includes('.gold-aa.text-championship')).map((r) => r.body).join(''))
            .toMatch(/(?<![a-z-])color: #7d6e31 !important/);
        // every declaration wins over the sheet's own (0,1,0) !important gold rules
        const decls = [...block.matchAll(/^\s+[a-z-]+: [^;]+;/gm)].map((m) => m[0]);
        expect(decls.length).toBeGreaterThan(0);
        for (const d of decls) expect(d).toMatch(/!important;$/);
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

test('index.css darkens the outline button too: its text, its border, and its hover fill', () => {
    const css = withTokens(readFileSync(new URL('../public/assets/css/index.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
    const rule = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel)).map((m) => m[2]).join('');
    expect(rule('.gold-aa.btn-outline-championship')).toMatch(/(?<![a-z-])color: #7d6e31 !important/);
    expect(rule('.gold-aa.btn-outline-championship')).toMatch(/border-color: #7d6e31 !important/);
    expect(rule('.gold-aa.btn-outline-championship:hover')).toMatch(/background-color: #7d6e31 !important/);
    expect(rule('.gold-aa.btn-outline-championship:hover')).toMatch(/(?<![a-z-])color: #ffffff !important/);
});

test('dark-index.css is untouched: no gold-aa rule there', () => {
    expect(readFileSync(new URL('../public/assets/css/dark-index.css', import.meta.url), 'utf8')).not.toContain('gold-aa');
});
