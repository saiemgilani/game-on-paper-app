// @vitest-environment jsdom
// What the Print button waits for on a basketball game page ('print-export'): utils/printPage.ts.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DRAW_MS, LOAD_MS, START_MS, printPage } from '../src/utils/printPage';

const chart = (island = '', svg = '<g></g>') => `<astro-island ${island}><div><svg class="nba-chart">${svg}</svg></div></astro-island>`;
const panel = (cls: string, body: string) => `<div class="panel"><div class="${cls}">${body}</div></div>`;
const $ = (s: string) => document.querySelector(s)!;
let prints: string[];

beforeEach(() => {
    vi.useFakeTimers();
    prints = [];
    window.scrollTo = (() => {}) as any;
    Element.prototype.scrollIntoView = () => {};
    // as desktop browsers do it: both events fire before print() returns
    window.print = () => {
        window.dispatchEvent(new Event('beforeprint'));
        prints.push(document.querySelector('.panel > div')?.className ?? '');
        window.dispatchEvent(new Event('afterprint'));
    };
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

// Safari on iOS: print() returns at once, and the page is laid out for paper seconds later, 18 in one logged print that
// Safari asked about first
test.each([['printed', true], ['refused in the dialog', false]])('a print that starts after print() returned (%s): panels stay open for it, then close', async (_, goes) => {
    document.body.innerHTML = panel('collapse', chart());
    let calls = 0;
    window.print = () => { calls++; };
    const done = printPage();
    await vi.advanceTimersByTimeAsync(DRAW_MS + START_MS + 100);
    await done;
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect($('.panel > div').className).toBe('collapse print-open');
    if (goes) {
        window.dispatchEvent(new Event('beforeprint'));
        expect($('.panel > div').className).toBe('collapse print-open');
        window.dispatchEvent(new Event('afterprint'));
    } else $('svg').dispatchEvent(new Event('click'));
    expect($('.panel > div').className).toBe('collapse');
});

test('beforeprint inside print(), layout later: panels stay open until afterprint', async () => {
    document.body.innerHTML = panel('collapse', chart());
    window.print = () => { window.dispatchEvent(new Event('beforeprint')); };
    const done = printPage();
    await vi.runAllTimersAsync();
    await done;
    expect($('.panel > div').className).toBe('collapse print-open');
    window.dispatchEvent(new Event('afterprint'));
    expect($('.panel > div').className).toBe('collapse');
});

test('the button stays busy until a late print starts, so a second tap cannot ask for another', async () => {
    document.body.innerHTML = panel('collapse', chart());
    window.print = () => { prints.push('called'); };
    let busy = true;
    const done = printPage().then(() => { busy = false; });
    await vi.advanceTimersByTimeAsync(2000);
    expect([prints, busy]).toEqual([['called'], true]);
    window.dispatchEvent(new Event('beforeprint'));
    await vi.advanceTimersByTimeAsync(100);
    await done;
    expect(busy).toBe(false);
    expect($('.panel > div').className).toBe('collapse print-open');
    window.dispatchEvent(new Event('afterprint'));
    expect($('.panel > div').className).toBe('collapse');
});

test("the browser's own print during the wait is the only one", async () => {
    document.body.innerHTML = panel('collapse', chart('ssr client="visible"'));
    const done = printPage();
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new Event('beforeprint'));
    window.dispatchEvent(new Event('afterprint'));
    await vi.runAllTimersAsync();
    await done;
    expect(prints).toEqual([]);
    expect($('.panel > div').className).toBe('collapse');
});

test('a native print stops the remaining chart scrolls', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    document.body.innerHTML = chart('ssr client="visible"').repeat(2);
    const done = printPage();
    window.print();
    await vi.runAllTimersAsync();
    await done;
    expect(scroll).toHaveBeenCalledOnce();
    expect(prints).toHaveLength(1);
});

test('a chart error restores both axes and closes temporary panels', async () => {
    document.body.innerHTML = panel('collapse', chart('ssr client="visible"'));
    window.scrollTo = vi.fn();
    Element.prototype.scrollIntoView = () => { throw new Error('scroll interrupted'); };
    await expect(printPage()).rejects.toThrow('scroll interrupted');
    expect(window.scrollTo).toHaveBeenCalledWith({ top: window.scrollY, left: window.scrollX, behavior: 'instant' });
    expect($('.panel > div').className).toBe('collapse');
});
