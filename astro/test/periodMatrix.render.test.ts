import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';
import { hasPeriods, marginShade, periodMatrix } from '../src/utils/periodMatrix';
import { wirePeriodMatrixView } from '../src/utils/periodMatrixView';

// G1, 'quarter-heat-matrix': Team Stats "By period", on real offline payloads (fixtures/README.md): CMU (2117) at OKST
// (197) 2016 and CLE (5) at JAX (30) 2026.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'usage-nfl-401872922.json.gz' } as const;
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const m = String(url).match(/\/(cfb|nfl)\/(\d+)\/process/);
        if (!m) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(JSON.stringify(loadGzJson(FIXTURES[m[1] as keyof typeof FIXTURES])), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

const spansOf = (league: keyof typeof FIXTURES) => { const g: any = structuredClone(loadGzJson(FIXTURES[league])); return { ...g.advBoxScoreSpans, all: g.advBoxScore }; };
const CFB = [2117, 197], NFL = [5, 30];
const level = (c: string | null) => c === null ? null : Number(c.match(/^hulk-bg-level-(\d)$/)![1]);

describe('periodMatrix on real payloads', () => {
    test('college: the windows in game order, two rows per metric, the payload\'s own values', () => {
        const spans = spansOf('cfb'), m = periodMatrix(spans, CFB);
        expect(m.columns.map((c) => c.label)).toEqual(['Q1', 'Q2', 'Q3', 'Q4', '1st half', '2nd half', 'Game']);
        expect(m.rows.map((r) => r.teamId)).toEqual(Array.from({ length: 8 }, () => ['2117', '197']).flat());
        const row = (key: string, team: string) => m.rows.find((r) => r.key === key && r.teamId === team)!;
        const q1 = (section: string, key: string, team: number) => spans.q1[section].find((r: any) => r[key] === team);
        expect(row('team.EPA_per_play', '197').cells[0].value).toBe(q1('team', 'pos_team', 197).EPA_per_play);
        // the defense's own row: OKST's defense, 14.3% in Q1 and 19.1% for the game
        expect(row('defensive.havoc_total_rate', '197').cells[0].value).toBe(q1('defensive', 'def_pos_team', 197).havoc_total_rate);
        expect(row('defensive.havoc_total_rate', '197').cells.map((c) => c.text)).toEqual(['14%', '19%', '16%', '29%', '17%', '21%', '19%']);
        expect(row('situational.EPA_success_rate', '2117').cells.map((c) => c.text)).toEqual(['29%', '57%', '32%', '57%', '46%', '42%', '44%']);
        expect(row('drives.avg_start_ep', '197').cells[0].text).not.toBe('—');
    });

    test.each([['cfb', CFB], ['nfl', NFL]] as const)('%s: the side ahead is never purple, the side behind never green, and a pair mirrors', (league, teams) => {
        const m = periodMatrix(spansOf(league), [...teams]);
        let shaded = 0;
        for (let i = 0; i < m.rows.length; i += 2) {
            const [a, b] = [m.rows[i], m.rows[i + 1]];
            a.cells.forEach((cell, c) => {
                const other = b.cells[c], [la, lb] = [level(cell.shade), level(other.shade)];
                if (la === null || lb === null) { expect([la, lb]).toEqual([null, null]); return; }
                shaded++;
                expect(la + lb).toBe(9);
                expect(la > 5).toBe(cell.value! > other.value!);
            });
            // the row's widest margin, over every window, takes the end of the ramp
            expect(Math.max(...a.cells.concat(b.cells).map((c) => level(c.shade) ?? 0)), a.key).toBe(9);
        }
        expect(shaded).toBeGreaterThan(20);
    });

    test('each cell is scaled by the row\'s widest margin, not its own window\'s: CMU EPA/play, worked out by hand', () => {
        // margins over OKST: -0.33 0.40 0.03 0.68 0.06 0.38 0.21, widest 0.68 (Q4)
        const row = periodMatrix(spansOf('cfb'), CFB).rows[0];
        expect(row.cells.map((c) => level(c.shade))).toEqual([2, 8, null, 9, null, 8, 7]);
        // the widest can be a half or the game too
        const box = (a: number) => ({ team: [{ pos_team: 1, EPA_per_play: a }, { pos_team: 2, EPA_per_play: 0 }] });
        const spec = { key: 'team.EPA_per_play', section: 'team', teamKey: 'pos_team', label: 'x', format: 'decimal' } as const;
        expect(periodMatrix({ q1: box(0.2), all: box(1) }, [1, 2], [spec]).rows[0].cells.map((c) => level(c.shade))).toEqual([6, 9]);
    });

    test('overtime sits before the halves; equal, missing and lower-is-better cells', () => {
        const spans = spansOf('cfb');
        const withOt = periodMatrix({ ...spans, ot: spans.q4 }, CFB);
        expect(withOt.columns.map((c) => c.key)).toEqual(['q1', 'q2', 'q3', 'q4', 'ot', 'h1', 'h2', 'all']);
        const box = (a: number | null, b: number | null) => ({ team: [{ pos_team: 1, EPA_per_play: a }, { pos_team: 2, EPA_per_play: b }] });
        const spec = { key: 'team.EPA_per_play', section: 'team', teamKey: 'pos_team', label: 'x', format: 'decimal' } as const;
        const m = periodMatrix({ q1: box(0.2, 0.2), q2: box(null, 0.1), q3: box(0.5, 0.1) }, [1, 2], [spec]);
        expect(m.rows.map((r) => r.cells.map((c) => [c.text, c.shade]))).toEqual([
            [['0.20', null], ['—', null], ['0.50', 'hulk-bg-level-9']],
            [['0.20', null], ['0.10', null], ['0.10', 'hulk-bg-level-0']],
        ]);
        expect(periodMatrix({ q1: box(0.5, 0.1) }, [1, 2], [{ ...spec, lowerIsBetter: true }]).rows[0].cells[0].shade).toBe('hulk-bg-level-0');
        // under a tenth of the row's widest margin stays unshaded
        expect([marginShade(0.09, 1), marginShade(-0.09, 1)]).toEqual([null, null]);
        expect([marginShade(0.2, 1), marginShade(-0.2, 1)]).toEqual(['hulk-bg-level-6', 'hulk-bg-level-3']);
    });

    test('a metric the payload predates is left out; no quarter windows means no matrix', () => {
        const spans = spansOf('cfb');
        for (const box of Object.values(spans) as any[]) for (const d of box.drives) delete d.avg_start_ep;
        expect(periodMatrix(spans, CFB).rows.some((r) => r.key === 'drives.avg_start_ep')).toBe(false);
        expect(hasPeriods(periodMatrix(spans, CFB))).toBe(true);
        expect(hasPeriods(periodMatrix({ all: spans.all }, CFB))).toBe(false);
        expect(hasPeriods(periodMatrix(null, CFB))).toBe(false);
    });
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
async function page(league: keyof typeof FIXTURES, flagOverrides: Record<string, boolean> = {}, edit = (_g: any) => {}, preview = true) {
    const { retrieveProcessedGame } = await import('../src/resources/python');
    const id = league === 'cfb' ? 400869270 : 401872922;
    const game: any = await retrieveProcessedGame(id, 30, league);
    edit(game);
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const html = await container.renderToString(Page, { props: { id, game, league }, locals: (preview ? { league, preview, flagOverrides } : { league }) as any });
    return new JSDOM(html, { url: 'https://gameonpaper.com/game/1' });
}

describe('the game page', () => {
    test.each([['cfb', 'ncaa'], ['nfl', 'nfl']] as const)('%s: the button above the Binion box and the closed pop-out', async (league, logos) => {
        const { document } = (await page(league)).window;
        const matrix = document.querySelector<HTMLElement>('dialog#period-matrix')!;
        expect(matrix.hasAttribute('open')).toBe(false);
        expect(matrix.dataset.flag).toBe('quarter-heat-matrix');
        // outside the panels and the phone tabs: a dialog inside a hidden box never shows
        expect(matrix.closest('#team-stats, [data-ptab], [data-psec], .gp-phone')).toBeNull();
        expect(document.getElementById(matrix.getAttribute('aria-labelledby')!)!.textContent).toBe('Team Stats by period');
        const openers = document.querySelectorAll<HTMLElement>('[data-period-matrix-open]');
        // one shows at a time: in the "Show only" row from md up, above the Binion box on a phone
        expect([...openers].map((o) => [o.textContent, o.getAttribute('aria-controls')])).toEqual([['By period', 'period-matrix'], ['By period', 'period-matrix']]);
        expect(openers[0].className).toContain('d-none d-md-inline-block');
        expect(openers[0].parentElement!.querySelector('#span-stats')).not.toBeNull();
        expect(openers[1].className).toContain('d-md-none');
        // lifted with the Binion box by the phone layout, which orders the blocks without the class first
        expect(openers[1].parentElement!.classList.contains('d-md-none')).toBe(false);
        expect(openers[1].parentElement!.nextElementSibling!.textContent).toContain('EPA/Play');
        expect(matrix.querySelectorAll('thead th')).toHaveLength(8);
        expect(matrix.querySelectorAll('tbody tr')).toHaveLength(16);
        expect(matrix.querySelectorAll('td.numeral')).toHaveLength(16 * 7);
        // no max-width: 100% on the logos: in a table wider than a phone it squeezes their column to nothing
        expect(matrix.querySelectorAll('tbody img:not(.img-fluid)[width="22"]')).toHaveLength(16);
        // the note sits outside the sideways scroller, so a phone shows all of it
        expect(matrix.querySelector('.table-responsive > table')!.getAttribute('aria-describedby')).toBe('period-matrix-note');
        expect(matrix.querySelector('.table-responsive #period-matrix-note')).toBeNull();
        expect(matrix.querySelector('#period-matrix-note')).not.toBeNull();
        // each number's row names its team: the metric heads the pair, the logo's team the row
        const names = [...matrix.querySelectorAll('tbody th[scope="row"] img')].map((i) => i.getAttribute('alt'));
        expect(names).toEqual(Array.from({ length: 8 }, () => league === 'cfb' ? ['CMU', 'OKST'] : ['CLE', 'JAX']).flat());
        // the shades reach the cells
        const shown = [...matrix.querySelector('tbody tr')!.querySelectorAll('td.numeral')].map((td) => td.className.match(/hulk-bg-level-\d/)?.[0] ?? null);
        const g: any = loadGzJson(FIXTURES[league]);
        expect(shown).toEqual(periodMatrix({ ...g.advBoxScoreSpans, all: g.advBoxScore }, league === 'cfb' ? CFB : NFL).rows[0].cells.map((c) => c.shade));
        for (const td of matrix.querySelectorAll('td')) expect(td.getAttribute('style')).toBeNull();
        expect(matrix.querySelector('img')!.getAttribute('src')).toContain(`teamlogos/${logos}/`);
    });

    test.each(['cfb', 'nfl'] as const)('%s: public since 2026-12-22: a visitor with no preview or override gets both buttons and the pop-out', async (league) => {
        const { document } = (await page(league, {}, undefined, false)).window;
        expect(document.querySelectorAll('[data-period-matrix-open]')).toHaveLength(2);
        expect(document.querySelector('dialog#period-matrix')).not.toBeNull();
    });

    test('flag off, or no quarter windows: no button and no matrix', async () => {
        for (const dom of [await page('cfb', { 'quarter-heat-matrix': false }), await page('cfb', {}, (g) => { g.advBoxScoreSpans = {}; })]) {
            const html = dom.serialize();
            // the heading is main's: no row, no empty control column (Astro.slots.has is true for a slot that renders nothing)
            const heading = dom.window.document.querySelector('#team-stats-panel .panel-heading')!;
            expect(heading.className).toBe('panel-heading');
            expect([...heading.children].map((e) => e.className)).toEqual(['panel-title']);
            for (const gone of ['period-matrix', 'By period', 'quarter-heat-matrix']) expect(html).not.toContain(gone);
        }
    });
});

describe('the pop-out', () => {
    // jsdom has no showModal/close: the open attribute and the close event are what the wiring reads
    const wired = async (hash = '') => {
        const dom = await page('cfb');
        const { document, HTMLDialogElement, Event, MouseEvent } = dom.window;
        const calls = { open: 0, scrolled: 0 };
        Object.assign(HTMLDialogElement.prototype, {
            showModal(this: HTMLDialogElement) { if (this.open) throw new Error('already open'); this.open = true; calls.open++; },
            close(this: HTMLDialogElement) { if (!this.open) return; this.open = false; this.dispatchEvent(new Event('close')); },
        });
        // the first is the hidden one (jsdom lays nothing out, so every element has no rects)
        const opener = document.querySelectorAll<HTMLElement>('[data-period-matrix-open]')[1];
        opener.getClientRects = () => [{}] as unknown as DOMRectList;
        opener.scrollIntoView = () => { calls.scrolled++; };
        if (hash) dom.window.location.hash = hash;
        wirePeriodMatrixView(document, dom.window as any);
        const dialog = document.querySelector<HTMLDialogElement>('#period-matrix')!;
        const fire = (el: Element, type: string) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
        const go = async (to: string) => { const done = new Promise((r) => dom.window.addEventListener('hashchange', r, { once: true })); dom.window.location.hash = to; await done; };
        return { dom, document, dialog, opener, calls, fire, go };
    };
    test('the button opens it over the page, the close button closes it', async () => {
        const { dialog, opener, calls, fire } = await wired();
        expect(dialog.open).toBe(false);
        fire(opener, 'click');
        expect(dialog.open).toBe(true);
        fire(dialog.querySelector('[data-period-matrix-close]')!, 'click');
        expect(dialog.open).toBe(false);
        expect(calls).toEqual({ open: 1, scrolled: 0 });
    });
    test('a press on the backdrop closes it; a press that starts on the table does not', async () => {
        const { dialog, opener, fire } = await wired();
        fire(opener, 'click');
        fire(dialog.querySelector('td')!, 'pointerdown');
        fire(dialog, 'click');
        expect(dialog.open).toBe(true);
        fire(dialog, 'pointerdown');
        fire(dialog, 'click');
        expect(dialog.open).toBe(false);
    });
    test('#period-matrix opens it on arrival with the button in view, and closing clears the address', async () => {
        const { dom, dialog, calls } = await wired('#period-matrix');
        expect(dialog.open).toBe(true);
        expect(calls).toEqual({ open: 1, scrolled: 1 });
        dialog.close();
        expect(dom.window.location.hash).toBe('');
    });
    test('a link to it opens it and puts it in the address, again after closing; a jump elsewhere closes it', async () => {
        const { dom, document, dialog, go } = await wired();
        const a = document.createElement('a'); a.href = '#period-matrix'; document.body.appendChild(a);
        for (let i = 0; i < 2; i++) {
            const moved = new Promise((r) => dom.window.addEventListener('hashchange', r, { once: true }));
            a.click();
            await moved;
            expect(dialog.open).toBe(true);
            expect(dom.window.location.hash).toBe('#period-matrix');
            if (i === 0) dialog.close();
        }
        await go('#wp-section');
        expect(dialog.open).toBe(false);
        await go('#period-matrix');
        expect(dialog.open).toBe(true);
    });
});
