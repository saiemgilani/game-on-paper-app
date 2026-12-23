// @vitest-environment jsdom
// What the Print button waits for on a basketball game page ('print-export'): utils/printPage.ts.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DRAW_MS, LOAD_MS, printPage } from '../src/utils/printPage';

const chart = (island = '', svg = '<g></g>') => `<astro-island ${island}><div><svg class="nba-chart">${svg}</svg></div></astro-island>`;
const panel = (cls: string, body: string) => `<div class="panel"><div class="${cls}">${body}</div></div>`;
const $ = (s: string) => document.querySelector(s)!;
let prints: string[];

beforeEach(() => {
    vi.useFakeTimers();
    prints = [];
    window.scrollTo = (() => {}) as any;
    Element.prototype.scrollIntoView = () => {};
    window.print = () => { prints.push(document.querySelector('.panel > div')?.className ?? ''); };
});
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ''; });

test('no shot charts: prints at once', async () => {
    document.body.innerHTML = panel('collapse', '<table></table>');
    await printPage();
    expect(prints).toEqual(['collapse']);
});

test('a closed panel is held open until printed, and a panel opened meanwhile stays open', async () => {
    document.body.innerHTML = panel('collapse', chart());
    const done = printPage();
    expect($('.panel > div').className).toBe('collapse print-open');
    $('.panel > div').classList.add('show');
    await vi.runAllTimersAsync();
    await done;
    expect(prints).toEqual(['collapse print-open show']);
    expect($('.panel > div').className).toBe('collapse show');
});

test('a panel caught halfway is held open', async () => {
    document.body.innerHTML = panel('collapsing', chart());
    const done = printPage();
    expect($('.panel > div').classList.contains('print-open')).toBe(true);
    await vi.runAllTimersAsync();
    await done;
    expect(prints).toHaveLength(1);
});

test.each(['ssr client="visible"', 'ssr client="load"'])('waits for a chart that has not loaded (%s), up to the limit', async (attrs) => {
    document.body.innerHTML = panel('collapse show', chart(attrs));
    let done = printPage();
    await vi.advanceTimersByTimeAsync(1000);
    expect(prints).toEqual([]);
    $('astro-island').removeAttribute('ssr');
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(prints).toHaveLength(1);
    $('astro-island').setAttribute('ssr', '');
    done = printPage();
    await vi.advanceTimersByTimeAsync(LOAD_MS + 100);
    await done;
    expect(prints).toHaveLength(2);
});

test('waits for a drawing that is still growing in, or not there yet, up to the limit', async () => {
    document.body.innerHTML = panel('collapse show', chart());
    ($('g') as any).__transition = {};
    let done = printPage();
    await vi.advanceTimersByTimeAsync(600);
    expect(prints).toEqual([]);
    delete ($('g') as any).__transition;
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(prints).toHaveLength(1);
    $('svg').innerHTML = '';
    done = printPage();
    await vi.advanceTimersByTimeAsync(DRAW_MS - 100);
    expect(prints).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(prints).toHaveLength(2);
});

test("the browser's own print during the wait is the only one", async () => {
    document.body.innerHTML = panel('collapse', chart('ssr client="visible"'));
    const done = printPage();
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new Event('beforeprint'));
    await vi.runAllTimersAsync();
    await done;
    expect(prints).toEqual([]);
    expect($('.panel > div').className).toBe('collapse');
});
