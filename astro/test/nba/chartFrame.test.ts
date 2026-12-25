// test/nba/chartFrame.test.ts
// @vitest-environment jsdom
import { describe, expect, test, vi } from 'vitest';
import { chartFrame, RESIZE_DEBOUNCE_MS } from '../../src/components/nba/chartFrame';

class FakeResizeObserver {
    static last: FakeResizeObserver | null = null;
    cb: (entries: { contentRect: { width: number } }[]) => void;
    constructor(cb: (entries: { contentRect: { width: number } }[]) => void) { this.cb = cb; FakeResizeObserver.last = this; }
    observe() {}
    disconnect() {}
    fire(width: number) { this.cb([{ contentRect: { width } }]); }
}

describe('chartFrame', () => {
    test('a closed panel (width 0) keeps its drawing only on a page that prints', () => {
        vi.useFakeTimers();
        (globalThis as any).ResizeObserver = FakeResizeObserver;
        window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
        const widths = (html: string) => {
            document.head.innerHTML = html;
            const calls: string[] = [];
            const action = chartFrame(document.createElementNS('http://www.w3.org/2000/svg', 'svg'), (_s, w) => { calls.push(`draw ${w}`); return () => calls.push('clear'); })!;
            for (const w of [300, 0]) { FakeResizeObserver.last!.fire(w); vi.advanceTimersByTime(RESIZE_DEBOUNCE_MS); }
            const seen = [...calls];
            action.destroy!();
            return seen;
        };
        expect(widths('<style data-print-game></style>')).toEqual(['draw 300']);
        // without 'print-export': as before it
        expect(widths('')).toEqual(['draw 300', 'clear']);
        vi.useRealTimers();
    });

    test('a chart that first draws for the Print button draws whole, without its entrance', () => {
        (globalThis as any).ResizeObserver = FakeResizeObserver;
        window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
        const first = (style: string, cls: string) => {
            document.head.innerHTML = style;
            document.body.innerHTML = `<div class="${cls}"><svg></svg></div>`;
            let animated: boolean | undefined;
            const action = chartFrame(document.querySelector('svg')!, (_s, _w, a) => { animated = a; })!;
            FakeResizeObserver.last!.fire(300);
            action.destroy!();
            return animated;
        };
        expect(first('<style data-print-game></style>', 'print-open')).toBe(false);
        expect(first('<style data-print-game></style>', '')).toBe(true);
        expect(first('', 'print-open')).toBe(true);
        document.head.innerHTML = '';
    });

    test('draws at the first measured width at once, debounces later ones, cleans up before each redraw', () => {
        vi.useFakeTimers();
        (globalThis as any).ResizeObserver = FakeResizeObserver;
        window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const calls: [number, boolean][] = [];
        const cleanups: number[] = [];
        const draw = (_: SVGSVGElement, width: number, animate: boolean) => { calls.push([width, animate]); return () => cleanups.push(width); };
        const action = chartFrame(svg, draw)!;
        expect(calls).toEqual([]);
        FakeResizeObserver.last!.fire(300);
        expect(calls).toEqual([[300, true]]);
        FakeResizeObserver.last!.fire(310);
        FakeResizeObserver.last!.fire(320);
        expect(calls.length).toBe(1);
        vi.advanceTimersByTime(RESIZE_DEBOUNCE_MS);
        expect(calls).toEqual([[300, true], [320, false]]);
        expect(cleanups).toEqual([300]);
        // a new draw function (data changed) redraws at the known width, no animation
        action.update!((_s, w, a) => { calls.push([w, a]); return () => cleanups.push(-w); });
        expect(calls.at(-1)).toEqual([320, false]);
        expect(cleanups).toEqual([300, 320]);
        action.destroy!();
        expect(cleanups).toEqual([300, 320, -320]);
        vi.useRealTimers();
    });
});
