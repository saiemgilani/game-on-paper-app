// @vitest-environment jsdom
// The builder's team marks are offscreen canvases that Chart.js draws at their width x height in CSS pixels. Sized in CSS
// pixels too, their bitmap was stretched on a 2x screen and every logo looked grainy. Through the page's own client entry
// and the real Chart.js: the bitmap has the screen's pixels, and the logo is still drawn at the size it always was.
import client from '@astrojs/svelte/client.js';
import Chart from 'chart.js/auto';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ChartBuilder from '../src/components/charts/ChartBuilder.svelte';

const TEN = 'https://a.espncdn.com/i/teamlogos/nfl/500/ten.png';
type Draw = { on: HTMLCanvasElement; args: any[]; scale: number };
let draws: Draw[] = [];
let images: HTMLImageElement[] = [];
/** the canvas's real bitmap width, whatever its `width` property is made to say */
const bitmapWidth = (c: HTMLCanvasElement) => Number(c.getAttribute('width'));

beforeEach(() => {
    Chart.defaults.animation = false;
    draws = [];
    images = [];
    window.innerWidth = 1363;
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(performance.now()), 0));
    const RealImage = window.Image;
    vi.stubGlobal('Image', function (w: number, h: number) { const img = new RealImage(w, h); images.push(img); return img; });
    // jsdom has no canvas: one context per canvas that takes any call and keeps the images drawn on it
    const contexts = new WeakMap<HTMLCanvasElement, unknown>();
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
        let scale = 1;
        const ctx: Record<string | symbol, unknown> = {
            canvas: this, font: '', getLineDash: () => [], scale: (x: number) => { scale *= x; },
            drawImage: (...args: any[]) => draws.push({ on: this, args, scale }),
            measureText: () => ({ width: 10, actualBoundingBoxAscent: 1, actualBoundingBoxDescent: 1 }),
        };
        if (!contexts.has(this)) contexts.set(this, new Proxy(ctx, { get: (t, k) => (k in t ? t[k] : () => {}) }));
        return contexts.get(this);
    } as any;
});
afterEach(() => { Chart.getChart('metric_chart_canvas')?.destroy(); document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const points = [
    { team_id: '10', pos_team: 'Tennessee Titans', conference: 'AFC', x: 0.44, y: 0.05 },
    { team_id: '11', pos_team: 'Indianapolis Colts', conference: 'AFC', x: 0.47, y: -0.02 },
];
const player = { category: 'passing', pos: 'all', min: 0, colors: {}, abbrs: { 10: 'TEN' } };
const players = [{ ...points[0], player_id: '1', name: 'A Passer', pos: 'QB', vol: 300 }];

// 37 and 19 CSS px are the desktop sizes of the team chart and of the player chart's logo mode
test.each([
    ['team chart', 1, 37, {}],
    ['team chart', 2, 37, {}],
    ['team chart', 3, 37, {}],
    ['player chart', 2, 19, { points: players, x: 'EPAplay', y: 'success', players: true, player }],
] as const)('%s at pixel ratio %d: the logo has a pixel per screen pixel and is drawn %d px wide', async (_, ratio, drawn, props) => {
    vi.stubGlobal('devicePixelRatio', ratio);
    const island = document.body.appendChild(document.createElement('astro-island'));
    island.setAttribute('ssr', '');
    await client(island)(ChartBuilder as any, { league: 'nfl', season: 2026, x: 'success_def_pass', y: 'EPAplay_def_pass', points, v2: true, ...props }, {}, { client: 'only' });
    flushSync();
    const chart = await vi.waitFor(() => { const c = Chart.getChart('metric_chart_canvas'); expect(c).toBeDefined(); return c!; });
    chart.resize(1000, 500);

    const logo = images.find((i) => i.src === TEN)!;
    expect(logo.crossOrigin).toBe('anonymous');
    logo.onload!(new Event('load'));
    draws.splice(0, draws.length, ...draws.filter((d) => d.args[0] === logo));
    const { on: mark, args: [, , , width], scale } = draws[0]; // the offscreen mark this logo was painted into
    // the load asks for one redraw of the chart, which draws the mark
    const onChart = await vi.waitFor(() => { const d = draws.find((d) => d.on === chart.canvas && d.args[0] === mark); expect(d).toBeDefined(); return d!; });

    expect(onChart.args.slice(1)).toEqual([-drawn / 2, -drawn / 2, drawn, drawn]);
    expect(bitmapWidth(mark)).toBeGreaterThanOrEqual(drawn * Math.max(2, ratio)); // two at least, for a later move to a 2x screen
    expect(width * scale).toBeCloseTo(bitmapWidth(mark)); // and it fills the bitmap, not a corner of it
});

test('once Plus is in play the Plus stats close each family of the metric menus; before that the menus keep their order', async () => {
    const families = async (props: object) => {
        const island = document.body.appendChild(document.createElement('astro-island'));
        island.setAttribute('ssr', '');
        await client(island)(ChartBuilder as any, { league: 'nfl', season: 2026, x: 'success_def_pass', y: 'EPAplay_def_pass', points, v2: true, sharedMetrics: true, ...props }, {}, { client: 'only' });
        flushSync();
        const lists = [...island.querySelectorAll('#builder-x optgroup')].map((g) => [...g.querySelectorAll('option')].map((o) => o.textContent!));
        Chart.getChart('metric_chart_canvas')?.destroy();
        island.remove();
        return lists;
    };
    const plain = await families({}), marked = await families({ plus: true });
    expect(plain.flat().some((l) => l.includes('(Plus)'))).toBe(false);
    expect(marked.flat().filter((l) => l.includes('(Plus)')).length).toBeGreaterThan(20);
    marked.forEach((list, i) => {
        const isPlus = (l: string) => l.endsWith(' (Plus)');
        expect(list).toEqual([...list.filter((l) => !isPlus(l)), ...list.filter(isPlus)]);
        // the free ones keep the order they had
        expect(list.filter((l) => !isPlus(l))).toEqual(plain[i]!.filter((l) => !list.includes(`${l} (Plus)`)));
    });
});
