// @vitest-environment jsdom
// G23 'game-drive-filters': the bar's script (wireDriveFilters) on a real table: each summary row keeps its chart row
// under it, both hide together, the count reads right, and a choice the browser restored is applied at load.
import { selectElement } from '../src/utils/selectElement';
import { describe, expect, test } from 'vitest';
import { driveDataAttributes, wireDriveFilters, type DriveFacts } from '../src/utils/driveFilters';

const drives: DriveFacts[] = [
    { team: '1', period: 1, result: 'Punt', group: '', sr: 0.2, epa: -1, epaPlay: -0.2, order: 0 },
    { team: '2', period: 1, result: 'TD', group: 'score', sr: 0.6, epa: 4, epaPlay: 0.5, order: 1 },
    { team: '1', period: 4, result: 'FG', group: 'score', sr: NaN, epa: NaN, epaPlay: NaN, order: 2 },
    { team: '2', period: 4, result: 'INT', group: 'turnover', sr: 0.4, epa: -3, epaPlay: -0.6, order: 3 },
];

const attrs = (d: DriveFacts) => Object.entries(driveDataAttributes(d)).map(([k, v]) => `${k}="${v}"`).join(' ');
const select = (k: string, opts: string[]) => `<select data-drive-choice="${k}">${opts.map((o) => `<option value="${o}">${o}</option>`).join('')}</select>`;

function mount(choice: Record<string, string> = {}) {
    document.body.innerHTML = `<div>
        <div data-drive-filters>${select('team', ['', '1', '2'])}${select('period', ['', 'q1', 'q4'])}${select('result', ['', 'g:score', 'r:INT'])}${select('sort', ['', 'sr', 'epa'])}<p data-drive-count></p></div>
        <div class="table"><table><tbody>${drives.map((d) => `<tr ${attrs(d)}></tr><tr data-chart="${d.order}"></tr>`).join('')}</tbody></table></div>
    </div>`;
    for (const [k, v] of Object.entries(choice)) selectElement(document, `[data-drive-choice="${k}"]`)!.value = v;
    wireDriveFilters(document);
}

const choose = (k: string, v: string) => {
    const s = selectElement(document, `[data-drive-choice="${k}"]`)!;
    s.value = v;
    s.dispatchEvent(new Event('change', { bubbles: true }));
};
// the tbody as [order, hidden] per row: summary rows read their order, chart rows the order they belong to
const rows = () => [...document.querySelectorAll<HTMLElement>('tbody tr')]
    .map((r) => `${r.dataset.driveOrder ?? 'c' + r.dataset.chart}${r.hidden ? '-' : ''}`);
const count = () => document.querySelector('[data-drive-count]')!.textContent;

describe('wireDriveFilters', () => {
    test('a missing EPA sorts after losses and a missing chart cannot borrow another summary', () => {
        mount();
        document.querySelector('[data-drive-order="2"]')!.removeAttribute('data-drive-epa');
        document.querySelector('[data-chart="0"]')!.remove();
        document.dispatchEvent(new Event('gop:refreshed'));
        choose('sort', 'epa');
        expect(rows()).toEqual(['1', 'c1', '0', '3', 'c3', '2', 'c2']);
    });

    test('a refreshed body keeps the filter without repeating its announcement', () => {
        mount({ team: '1' });
        const body = document.querySelector('tbody')!;
        body.replaceWith(body.cloneNode(true));
        for (const row of document.querySelectorAll('tr')) row.hidden = false;
        const live = document.querySelector('[data-drive-count]')!;
        const initial = live.firstChild;
        document.dispatchEvent(new Event('gop:refreshed'));
        expect(rows()).toEqual(['0', 'c0', '1-', 'c1-', '2', 'c2', '3-', 'c3-']);
        expect(live.firstChild).toBe(initial);
    });

    test('restoring a period without a change event reapplies it to both rows', () => {
        mount();
        selectElement(document, '[data-drive-choice="period"]')!.value = 'q4';
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        expect(rows()).toEqual(['0-', 'c0-', '1-', 'c1-', '2', 'c2', '3', 'c3']);
    });

    test('untouched: game order, everything shown, no count', () => {
        mount();
        expect(rows()).toEqual(['0', 'c0', '1', 'c1', '2', 'c2', '3', 'c3']);
        expect(count()).toBe('');
    });

    test('a sort moves each chart row with its drive; a drive without the number sorts last', () => {
        mount();
        choose('sort', 'epa');
        expect(rows()).toEqual(['1', 'c1', '0', 'c0', '3', 'c3', '2', 'c2']);
        choose('sort', '');
        expect(rows()).toEqual(['0', 'c0', '1', 'c1', '2', 'c2', '3', 'c3']);
    });

    test('a filter hides the drive and its chart row together, and counts what is left', () => {
        mount();
        choose('result', 'g:score');
        expect(rows()).toEqual(['0-', 'c0-', '1', 'c1', '2', 'c2', '3-', 'c3-']);
        expect(count()).toBe('Showing 2 of 4 drives');
        choose('team', '2');
        expect(rows().filter((r) => !r.endsWith('-'))).toEqual(['1', 'c1']);
        expect(count()).toBe('Showing 1 of 4 drives');
    });

    test('a choice already in the selects at load (a browser restore) is applied', () => {
        mount({ period: 'q4', sort: 'sr' });
        expect(rows()).toEqual(['1-', 'c1-', '3', 'c3', '0-', 'c0-', '2', 'c2']);
        expect(count()).toBe('Showing 2 of 4 drives');
    });
});
