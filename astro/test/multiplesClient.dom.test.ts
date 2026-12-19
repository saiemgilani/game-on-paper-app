// @vitest-environment jsdom
// S11: the league charts' island as a page starts it: through @astrojs/svelte's own client entry, which wraps every prop
// in $state, and into the real Chart.js, which redefines the methods of the arrays it is given. On a $state proxy that
// throws (state_descriptors_fixed) and no chart draws; mounting the component on plain props (multiples.dom.test.ts)
// cannot see it.
import client from '@astrojs/svelte/client.js';
import Chart from 'chart.js/auto';
import { flushSync } from 'svelte';
import { expect, test } from 'vitest';
import LeagueMultiples from '../src/components/charts/LeagueMultiples.svelte';

const game = (x: number, y: number) => ({ x, y, label: `Week ${x} vs X, W 7-0` });
const color = { line: '#123456', median: '#2394fd' };
const props = {
    title: 'Off EPA/Play', conference: 'SEC', metric: 'off', scale: { min: -0.5, max: 0.75 },
    weeks: [{ x: 1, label: '1' }, { x: 2, label: '2' }, { x: 3, label: 'P1' }], median: [{ x: 1, y: 0.1, teams: 4 }, { x: 2, y: null, teams: 2 }, { x: 3, y: 0.2, teams: 4 }],
    teams: ['Alabama', 'Auburn'].map((name, i) => ({ id: String(i), name, logo: `/${i}.png`, colors: { light: color, dark: color }, games: [game(1, 0.2), game(2, 0.3 + i / 10)] })),
};

test('every small chart and the enlarged one draw from props the client has wrapped', async () => {
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    // jsdom has no canvas: a context that takes any call and measures every text the same
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
        const ctx: Record<string | symbol, unknown> = { canvas: this, measureText: () => ({ width: 10, actualBoundingBoxAscent: 1, actualBoundingBoxDescent: 1 }) };
        return new Proxy(ctx, { get: (t, k) => (k in t ? t[k] : () => {}) });
    } as any;
    const island = document.body.appendChild(document.createElement('astro-island'));
    island.setAttribute('ssr', '');
    // the props as the page carries them: serialized, so nothing here is shared with the component
    await client(island)(LeagueMultiples as any, JSON.parse(JSON.stringify(props)), {}, { client: 'only' });
    flushSync();
    const drawn = (c: Element) => Chart.getChart(c as HTMLCanvasElement)?.data.datasets.map((d) => d.data);
    const small = [...island.querySelectorAll('#multiples-grid canvas')];
    expect(small.map(drawn)).toEqual(props.teams.map((t) => [t.games]));
    island.querySelectorAll<HTMLButtonElement>('#multiples-grid button')[1].click();
    flushSync();
    expect(island.querySelector('dialog')!.open).toBe(true);
    const large = Chart.getChart(island.querySelector<HTMLCanvasElement>('dialog canvas')!)!;
    expect(large.data.datasets.map((d) => d.data)).toEqual([props.teams[1].games, props.median]);
    // laid out from the wrapped weeks and scale too (a canvas without a width keeps only the first tick)
    expect([large.scales.x.min, large.scales.x.max, large.scales.y.min, large.scales.y.max]).toEqual([0.5, 3.5, -0.5, 0.75]);
    expect(large.scales.x.ticks[0].label).toBe('1');
    expect(large.getDatasetMeta(0).data.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))).toBe(true);
    // a week without a median breaks its line: two pieces, nothing drawn or hovered at the gap, and a dash in both tables
    large.resize(600, 400);
    const line = large.getDatasetMeta(1);
    expect(line.data.map((p) => 'skip' in p ? p.skip : undefined)).toEqual([false, true, false]);
    expect((line.dataset as any).segments.map((s: any) => [s.start, s.end])).toEqual([[0, 0], [2, 2]]);
    const hovered = (week: number) => large.getElementsAtEventForMode({ type: 'mousemove', native: {}, x: large.scales.x.getPixelForValue(week), y: 100 } as any, 'nearest', { axis: 'x', intersect: false }, true).map((e) => [e.datasetIndex, e.index]);
    expect([hovered(1), hovered(2), hovered(3)]).toEqual([[[0, 0], [1, 0]], [[0, 1]], [[1, 2]]]);
    expect([...island.querySelectorAll('#multiples-table tbody tr:last-child td')].map((c) => c.textContent)).toEqual(['0.10', '—', '0.20']);
    expect([...island.querySelectorAll('dialog tbody td:last-child')].map((c) => c.textContent)).toEqual(['0.10', '—']);
    island.dispatchEvent(new Event('astro:unmount'));
    flushSync();
    expect(small.map((c) => Chart.getChart(c as HTMLCanvasElement))).toEqual([undefined, undefined]);
});
