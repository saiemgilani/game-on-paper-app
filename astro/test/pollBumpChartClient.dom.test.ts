// @vitest-environment jsdom
// S10: the Movement chart as a page starts it: through @astrojs/svelte's own client entry, which wraps every prop in $state,
// and into the real Chart.js, which redefines the methods of the data arrays it is given. On a $state proxy that throws
// (state_descriptors_fixed) and no chart draws; mounting the component on plain props (pollBumpChart.dom.test.ts) cannot see it.
import client from '@astrojs/svelte/client.js';
import Chart from 'chart.js/auto';
import { flushSync } from 'svelte';
import { expect, test } from 'vitest';
import PollBumpChart from '../src/components/charts/PollBumpChart.svelte';

test('the chart draws from props the client has wrapped', async () => {
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
    // jsdom has no canvas: a context that takes any call and measures every text the same, but the bold short names in a wide font
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
        const ctx: Record<string | symbol, unknown> = { canvas: this, font: '', measureText: (t: string) => ({ width: String(ctx.font).startsWith('bold 12px') ? t.length * 20 : 10, actualBoundingBoxAscent: 1, actualBoundingBoxDescent: 1 }) };
        return new Proxy(ctx, { get: (t, k) => (k in t ? t[k] : () => {}) });
    } as any;
    const props = { poll: 'AP', weeks: [{ tick: '2', name: 'Week 2' }, { tick: '3', name: 'Week 3' }], lines: [{ name: 'Utah', abbr: 'UTAH', ranks: [3, 1] }, { name: 'Army', abbr: 'ARMY', ranks: [null, 25] }] };
    const island = document.body.appendChild(document.createElement('astro-island'));
    island.setAttribute('ssr', '');
    await client(island)(PollBumpChart as any, props, {}, { client: 'only' });
    flushSync();
    const canvas = island.querySelector('canvas')!;
    const chart = Chart.getChart(canvas)!;
    expect(chart.data.datasets.map((d) => d.data)).toEqual([[3, 1], [null, 25]]);
    expect([chart.scales.y.min, chart.scales.y.max, chart.options.scales!.y!.reverse]).toEqual([0.5, 25.5, true]);
    // the names after the last points end inside the canvas, however wide the viewer's font draws them (jsdom lays nothing out, so the size is given)
    chart.resize(600, 420);
    expect(chart.chartArea.right).toBeGreaterThan(300);
    expect(chart.width - chart.chartArea.right).toBeGreaterThanOrEqual(8 + 'UTAH'.length * 20);
    island.dispatchEvent(new Event('astro:unmount'));
    flushSync();
    expect(Chart.getChart(canvas)).toBeUndefined();
});
