import { selectElement } from '../src/utils/selectElement';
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
async function page(league: keyof typeof FIXTURES, flagOverrides: Record<string, boolean> = {}, edit = (_g: any) => {}) {
    const { retrieveProcessedGame } = await import('../src/resources/python');
    const id = league === 'cfb' ? 400869270 : 401872922;
    const game: any = await retrieveProcessedGame(id, 30, league);
    edit(game);
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const html = await container.renderToString(Page, { props: { id, game, league }, locals: { league, preview: true, flagOverrides } as any });
    return new JSDOM(html, { url: 'https://gameonpaper.com/game/1' });
}

describe('the game page', () => {
    test.each([['cfb', 'ncaa'], ['nfl', 'nfl']] as const)('%s: the View select and the hidden matrix beside the tables', async (league, logos) => {
        const { document } = (await page(league)).window;
        const matrix = document.querySelector<HTMLElement>('#team-stats .panel-body > #period-matrix')!;
        expect(matrix.hidden).toBe(true);
        expect(matrix.dataset.flag).toBe('quarter-heat-matrix');
        expect([...document.querySelectorAll('#team-stats-view option')].map((o) => o.textContent)).toEqual(['Tables', 'By period']);
        expect(matrix.querySelectorAll('thead th')).toHaveLength(8);
        expect(matrix.querySelectorAll('tbody tr')).toHaveLength(16);
        expect(matrix.querySelectorAll('td.numeral')).toHaveLength(16 * 7);
        // no max-width: 100% on the logos: in a table wider than a phone it squeezes their column to nothing
        expect(matrix.querySelectorAll('tbody img:not(.img-fluid)[width="22"]')).toHaveLength(16);
        // the note sits outside the sideways scroller, so a phone shows all of it
        expect(matrix.querySelector('.table-responsive > table')!.getAttribute('aria-describedby')).toBe('period-matrix-note');
        expect(matrix.querySelector(':scope > #period-matrix-note')).not.toBeNull();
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

    test('flag off, or no quarter windows: no select and no matrix', async () => {
        for (const dom of [await page('cfb', { 'quarter-heat-matrix': false }), await page('cfb', {}, (g) => { g.advBoxScoreSpans = {}; })]) {
            const html = dom.serialize();
            // the heading is main's: no row, no empty control column (Astro.slots.has is true for a slot that renders nothing)
            const heading = dom.window.document.querySelector('#team-stats-panel .panel-heading')!;
            expect(heading.className).toBe('panel-heading');
            expect([...heading.children].map((e) => e.className)).toEqual(['panel-title']);
            for (const gone of ['period-matrix', 'team-stats-view', 'quarter-heat-matrix']) expect(html).not.toContain(gone);
        }
    });
});

describe('the View select', () => {
    const wired = async (hash = '') => {
        const dom = await page('cfb', { 'decision-in-team-stats': true });
        const { document } = dom.window;
        if (hash) dom.window.location.hash = hash;
        wirePeriodMatrixView(document, dom.window as any);
        const select = selectElement(document, '#team-stats-view')!;
        const matrix = document.getElementById('period-matrix')!;
        const others = () => [...matrix.parentElement!.children].filter((e) => e !== matrix) as HTMLElement[];
        const pick = (v: string) => { select.value = v; select.dispatchEvent(new dom.window.Event('change', { bubbles: true })); };
        return { dom, document, select, matrix, others, pick };
    };
    test('By period hides the rest of the panel; Tables puts back exactly what it hid', async () => {
        const { document, matrix, others, pick } = await wired();
        // one sibling hidden already, by something else: it stays hidden
        const own = document.createElement('div'); own.hidden = true; matrix.parentElement!.appendChild(own);
        const before = others().map((e) => e.hidden);
        expect(before).toContain(false);
        expect(before).toContain(true);
        pick('matrix');
        expect(matrix.hidden).toBe(false);
        expect(others().every((e) => e.hidden)).toBe(true);
        pick('tables');
        expect(matrix.hidden).toBe(true);
        expect(others().map((e) => e.hidden)).toEqual(before);
    });
    test('#period-matrix opens it', async () => {
        const { matrix, select } = await wired('#period-matrix');
        expect(matrix.hidden).toBe(false);
        expect(select.value).toBe('matrix');
    });
    test('a jump to a section it hides brings the tables back; any other jump does not', async () => {
        const { dom, document, matrix, others, pick } = await wired();
        const inside = others().flatMap((e) => [...e.querySelectorAll<HTMLElement>('[id]')]).find((e) => e.id === 'decision-summary-panel')!;
        expect(inside).toBeDefined();
        const jump = (href: string) => { const a = document.createElement('a'); a.href = href; document.body.appendChild(a); a.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); };
        pick('matrix');
        jump('#wp-section');
        expect(matrix.hidden).toBe(false);
        jump('#decision-summary-panel');
        expect(matrix.hidden).toBe(true);
        // a link to the matrix opens it, also when the address already has its hash (no hashchange then)
        jump('#period-matrix');
        expect(matrix.hidden).toBe(false);
        // the phone section picker
        pick('matrix');
        const picker = document.createElement('select');
        picker.id = 'game-section-picker';
        document.getElementById('game-section-picker')?.remove();
        document.body.appendChild(picker);
        for (const [to, hidden] of [['#wp-section', false], ['#decision-summary-panel', true]] as const) {
            picker.innerHTML = `<option value="${to}" selected></option>`;
            picker.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
            expect(matrix.hidden).toBe(hidden);
        }
    });
    test('a hash set without a click: into the tables and back to the matrix', async () => {
        const { dom, document, matrix } = await wired('#period-matrix');
        const scrolled: string[] = [];
        for (const el of [matrix, document.getElementById('decision-summary-panel')!]) el.scrollIntoView = () => { scrolled.push(el.id); };
        const go = async (hash: string) => { const done = new Promise((r) => dom.window.addEventListener('hashchange', r, { once: true })); dom.window.location.hash = hash; await done; };
        await go('#decision-summary-panel');
        expect(matrix.hidden).toBe(true);
        await go('#period-matrix');
        expect(matrix.hidden).toBe(false);
        expect(scrolled).toEqual(['decision-summary-panel', 'period-matrix']);
    });
    test('each switch tells the phone tabs, which are hidden with the tables', async () => {
        const { document, pick } = await wired();
        const seen: boolean[] = [];
        document.addEventListener('gop:team-stats-view', () => seen.push(document.querySelector<HTMLElement>('.gp-tabs')!.hidden === true));
        pick('matrix'); pick('tables');
        expect(seen).toEqual([true, false]);
    });
});
