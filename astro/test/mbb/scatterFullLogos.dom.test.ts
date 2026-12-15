// @vitest-environment jsdom
// ACC-2026-0383 ('bball-scatter-full-logos'): renderScatter's Faces mode on a recording canvas. Uncrowded, each logo is
// drawn whole (its own aspect, no circle clip or ring); crowded, or with the option off, every face keeps the circle crop.
import { zoomIdentity } from 'd3-zoom';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderScatter } from '../../src/nba/charts/scatterChart';
import { AXIS_METRICS, type ScatterPoint } from '../../src/nba/scatterMetrics';

type Call = [string, ...unknown[]];
function recordingCanvas() {
    const calls: Call[] = [];
    const rec = (name: string) => (...a: unknown[]) => { calls.push([name, ...a]); };
    const ctx = new Proxy({} as Record<string, unknown>, {
        get: (t, k: string) => (k in t ? t[k] : (t[k] = rec(k))),
        set: (t, k: string, v) => { t[k] = v; return true; },
    });
    const canvas = { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
    return { canvas, calls };
}
// every logo "loaded": a 500 x 250 image, so a whole-logo draw keeps the 2:1 aspect
class LoadedImage { complete = true; naturalWidth = 500; naturalHeight = 250; onload: (() => void) | null = null; src = ''; }
const RealImage = globalThis.Image;
beforeEach(() => {
    (globalThis as any).Image = LoadedImage;
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    (globalThis as any).requestAnimationFrame = (cb: () => void) => { cb(); return 1; };
});
afterEach(() => { (globalThis as any).Image = RealImage; document.body.innerHTML = ''; });

const teams = (n: number, tag: string) => Array.from({ length: n }, (_, i): ScatterPoint => {
    const v = Array<number | null>(AXIS_METRICS.length).fill(null);
    v[AXIS_METRICS.indexOf('adjOffRtg')] = 100 + i;
    v[AXIS_METRICS.indexOf('adjDefRtg')] = 100 - (i % 7);
    return { person_id: i, name: `T${i}`, team_id: i, team: 'T', color: '#123456', nets: false, headshot: `https://a.espncdn.com/i/teamlogos/ncaa/500/${tag}${i}.png`, v };
});
function draw(points: ScatterPoint[], width: number, fullLogos: boolean) {
    const svg = document.body.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    const { canvas, calls } = recordingCanvas();
    renderScatter(svg, points, { width, x: 'adjOffRtg', y: 'adjDefRtg', faces: true, filter: '', transform: zoomIdentity, onZoom: () => {}, canvas, fullLogos });
    // the faces are redrawn on every zoom event (the first draw, then the identity transform): the last pass, from its setTransform
    const last = calls.map((c) => c[0]).lastIndexOf('setTransform');
    return calls.slice(last);
}
const n = (calls: Call[], name: string) => calls.filter((c) => c[0] === name).length;

test('a conference (16 logos) at phone width: whole logos, 30 px on their long side, no circle clip or ring', () => {
    const calls = draw(teams(16, 'a'), 390, true);
    const images = calls.filter((c) => c[0] === 'drawImage');
    expect(images.length).toBe(16);
    for (const [, , , , w, h] of images) expect([w, h]).toEqual([30, 15]);
    // the one clip is the plot frame's; no per-logo circle, clip or stroke
    expect(n(calls, 'clip')).toBe(1);
    expect(n(calls, 'arc')).toBe(0);
    expect(n(calls, 'stroke')).toBe(0);
    // the logo is fetched square from ESPN's combiner
    expect(String((images[0][1] as LoadedImage).src)).toMatch(/combiner\/i\?img=%2Fi%2Fteamlogos%2Fncaa%2F500%2Fa0\.png&w=96&h=96$/);
});

test('the highlighted team\'s logo is drawn larger (38 px on its long side)', () => {
    const points = teams(8, 'h');
    points[3] = { ...points[3], nets: true };
    const sizes = draw(points, 390, true).filter((c) => c[0] === 'drawImage').map(([, , , , w, h]) => [w, h]);
    expect(sizes.filter(([w]) => w === 38)).toEqual([[38, 19]]);
    expect(sizes.filter(([w]) => w === 30).length).toBe(7);
});

test('dark mode draws the 500-dark file', () => {
    window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as any;
    const images = draw(teams(4, 'd'), 1280, true).filter((c) => c[0] === 'drawImage');
    expect(String((images[0][1] as LoadedImage).src)).toContain('%2F500-dark%2Fd0.png');
});

test('crowded (All D-I, 360 teams) or the option off: the circle crop, one clip and ring per face', () => {
    for (const calls of [draw(teams(360, 'b'), 1280, true), draw(teams(16, 'c'), 390, false)]) {
        const faces = n(calls, 'drawImage');
        expect(faces).toBeGreaterThan(0);
        expect(n(calls, 'clip')).toBe(1 + faces);
        expect(n(calls, 'stroke')).toBe(faces);
    }
});
