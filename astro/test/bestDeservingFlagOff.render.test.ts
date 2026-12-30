import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { FetchState } from 'astro/fetch';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { PlayoffProjection } from '../src/resources/playoff';
import { cutAt, dualCards, standardize, type Board, type ZTeam } from '../src/utils/bestDeserving';

// 'cfb-best-deserving' off: the playoff page is byte for byte main's. The snapshots under
// __best_deserving_byte_identity__/ were written by main's code (94515788e), before this change.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

/** a team the projection leaves out (so the page has no name for it), to show the board ranks only the teams it names */
let dropped: string | null = null;
const projection = (): PlayoffProjection => {
    const p: PlayoffProjection = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/playoff-projection-2026.json.gz', import.meta.url))).toString());
    if (dropped) p.teams = p.teams.filter((t) => t.team_id !== dropped);
    // the committee's view renders too, so the off page is checked with both brackets on it
    p.committee = {
        ranking: p.field.map((s) => s.team_id),
        date: '2026-11-24T00:00:00Z',
        ranks: Object.fromEntries(p.field.map((s, i) => [s.team_id, i + 1])),
        field: p.field,
        last_out: p.last_out,
    };
    return p;
};
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/playoff', async (orig) => ({
    ...(await orig<typeof import('../src/resources/playoff')>()),
    retrievePlayoffProjection: async () => projection(),
}));

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

describe("flag off: the playoff page is byte for byte main's", () => {
    let page: AstroContainer;
    // The container registers no cache provider, so the page's Astro.cache.set() would throw: hand it a no-op one.
    const states = Object.getPrototypeOf(FetchState.prototype);
    const define = states.defineProviderGetters;
    afterAll(() => { states.defineProviderGetters = define; });
    beforeAll(async () => {
        states.defineProviderGetters = function (this: unknown, target: object) {
            define.call(this, target);
            if (!('cache' in target)) Object.defineProperty(target, 'cache', { value: { set: () => {} }, enumerable: true, configurable: true });
        };
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    });
    const cases: [string, App.Locals][] = [
        // a public viewer: every 'preview' flag off. 'cfb-best-deserving' is 'on' now, so the board is overridden off here
        // too; 'cfb-conference-ladder' is public and adds a Conferences entry to the college header, and
        // 'championship-gold-contrast' (on) marks the bracket champion's gold cells, so main's page turns them off by override
        ['public', { flagOverrides: { 'cfb-best-deserving': false, 'cfb-conference-ladder': false, 'championship-gold-contrast': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } } as unknown as App.Locals],
        // a preview viewer with only this flag overridden off: every other preview flag on (the ladder off, as above, and
        // 'championship-gold-contrast', which marks the bracket champion's gold cells)
        ['preview-flag-off', { preview: true, flagOverrides: { 'cfb-playoff-history': false, 'cfb-bracket-picker': false, 'cfb-playoff-formats': false, 'cfb-best-deserving': false, 'cfb-conference-ladder': false, 'championship-gold-contrast': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } } as unknown as App.Locals],
    ];
    for (const [name, locals] of cases) {
        test(name, async () => {
            const { default: Page } = await import('../src/pages/playoff.astro');
            const html = await page.renderToString(Page, { request: new Request('https://gameonpaper.com/playoff'), locals });
            expect(html).toContain('Committee seeds');
            expect(normalize(html)).not.toContain('best-deserving');
            await expect(normalize(html)).toMatchFileSnapshot(`./__best_deserving_byte_identity__/${name}.html`);
        });
    }

    test("'cfb-best-deserving-cards' on adds only the cards, under the board, each with both ranks; off, none", async () => {
        const { default: Page } = await import('../src/pages/playoff.astro');
        const render = async (on: boolean) => normalize(await page.renderToString(Page, {
            request: new Request('https://gameonpaper.com/playoff'),
            locals: { preview: true, flagOverrides: { 'cfb-best-deserving-cards': on } } as unknown as App.Locals,
        }));
        const [on, off] = [await render(true), await render(false)];
        const start = on.indexOf('<section id="best-deserving-cards"');
        const end = on.indexOf('</section>', start) + '</section>'.length;
        expect(start).toBeGreaterThan(on.indexOf('id="best-deserving"'));
        expect(end).toBeLessThan(on.indexOf('<h2 class="fs-5 mt-4">Contenders</h2>'));
        expect(on.slice(0, start) + on.slice(end)).toBe(off);
        expect(off).not.toContain('best-deserving-cards');
        const cards = on.slice(start, end);
        expect((cards.match(/<div class="card h-100" data-id="/g) ?? []).length).toBe(25);
        // each card's columns are its own: Best's rank under Best, Most Deserving's under Most Deserving
        const board = JSON.parse(readFileSync(new URL('../src/static/cfb_best_deserving.json', import.meta.url), 'utf8')) as Board;
        const column = (card: string, label: string) => Number(card.match(new RegExp(`>${label}</p><p class="h5 numeral mb-0">#(\\d+)<`))![1]);
        const check = (html: string, shown: Board['teams']) => {
            const want = dualCards(shown, 25);
            const got = html.split('<div class="card h-100" data-id="').slice(1);
            expect(got.map((c) => c.split('"')[0])).toEqual(want.map((c) => c.team_id));
            got.forEach((c, i) => {
                expect(column(c, 'Best')).toBe(want[i].bestRank);
                expect(column(c, 'Most Deserving</span>')).toBe(want[i].deservingRank); // 'Deserving' below md
            });
            expect(html).toContain(`Ranks are among ${shown.length} FBS teams.`);
        };
        const fbs = new Set(projection().teams.map((t) => t.team_id));
        check(cards, board.teams.filter((t) => fbs.has(t.team_id)));
        // a team the page does not name is off the board: out of the ranks, and every team below it moves up one
        const field = new Set(projection().field.map((s) => s.team_id));
        dropped = [...board.teams].sort((a, b) => b.best - a.best).find((t) => !field.has(t.team_id))!.team_id;
        try {
            const fewer = await render(true);
            const shown = board.teams.filter((t) => t.team_id !== dropped);
            expect(shown.length).toBe(board.teams.length - 1);
            check(fewer.slice(fewer.indexOf('<section id="best-deserving-cards"')), shown);
            expect(fewer).not.toContain(`<div class="card h-100" data-id="${dropped}"`);
        } finally { dropped = null; }
    });
    test("flags 'on': a public viewer (no preview, no overrides) sees the board and its cards", async () => {
        const { default: Page } = await import('../src/pages/playoff.astro');
        const html = await page.renderToString(Page, { request: new Request('https://gameonpaper.com/playoff'), locals: {} as App.Locals });
        expect(html).toContain('id="best-deserving"');
        expect(html).toContain('<h2 class="fs-5 mt-4">Best and Most Deserving</h2>');
        // 'cfb-best-deserving-cards' on (owner 2026-12-12)
        expect(html).toContain('id="best-deserving-cards"');
    });

    test('flag on: the board is the only addition, before Contenders, ringing the committee field', async () => {
        const { default: Page } = await import('../src/pages/playoff.astro');
        const render = async (on: boolean) => normalize(await page.renderToString(Page, {
            request: new Request('https://gameonpaper.com/playoff'),
            locals: { preview: true, flagOverrides: { 'cfb-best-deserving': on } } as unknown as App.Locals,
        }));
        const [on, off] = [await render(true), await render(false)];
        const start = on.indexOf('<h2 class="fs-5 mt-4">Best and Most Deserving</h2>');
        const end = on.indexOf('<h2 class="fs-5 mt-4">Contenders</h2>');
        expect(start).toBeGreaterThan(0);
        expect(end).toBeGreaterThan(start);
        expect(on.slice(0, start) + on.slice(end)).toBe(off);

        const boardHtml = on.slice(start, end);
        const p = projection();
        const fbs = new Set(p.teams.map((t) => t.team_id));
        const dots = (boardHtml.match(/<circle data-id=/g) ?? []).length;
        expect(dots).toBeGreaterThanOrEqual(30);
        expect(dots).toBeLessThan(fbs.size);
        expect((boardHtml.match(/r="8"/g) ?? []).length).toBe(p.committee!.field.length);
        expect(boardHtml).toContain("Ringed: the committee's field.".replace("'", '&#39;'));
        expect(boardHtml).toContain('id="best-deserving-weight"');
        expect(boardHtml).toContain('id="best-deserving-cut"');

        // The browser cuts over the shipped teams only: at every slider step that must be the server's full cut.
        const attr = (name: string) => JSON.parse(boardHtml.match(new RegExp(`${name}="([^"]*)"`))![1].replaceAll('&quot;', '"'));
        const shipped: ZTeam[] = attr('data-z');
        const board = JSON.parse(readFileSync(new URL('../src/static/cfb_best_deserving.json', import.meta.url), 'utf8')) as Board;
        const { z } = standardize(board.teams.filter((t) => fbs.has(t.team_id)));
        expect(shipped.length).toBe(dots);
        for (let k = 0; k <= 20; k++) {
            const [a, b] = [cutAt(shipped, k / 20), cutAt(z, k / 20)];
            expect(a.inIds).toEqual(b.inIds);
            expect(a.t).toBeCloseTo(b.t, 3);
        }
        // the lists: every candidate row is rendered, the ones off the 50% cut hidden; the field's rows are its own
        const field = new Set(p.committee!.field.map((s) => s.team_id));
        const { inIds } = cutAt(z, 0.5);
        const rowsOf = (list: string) => [...boardHtml.split(`data-list="${list}"`)[1].split('</tbody>')[0]
            .matchAll(/<tr data-id="([^"]+)"( hidden)?/g)].map((m) => ({ id: m[1], shown: !m[2] }));
        const fieldRows = rowsOf('field-below');
        expect(fieldRows.map((r) => r.id)).toEqual([...field]);
        for (const r of fieldRows) expect(r.shown).toBe(!inIds.has(r.id));
        for (const r of rowsOf('above-out')) {
            expect(field.has(r.id)).toBe(false);
            expect(r.shown).toBe(inIds.has(r.id));
        }
        expect(boardHtml).toContain('autocomplete="off"');
        expect(boardHtml).toContain('aria-live="polite"');
    });
});
