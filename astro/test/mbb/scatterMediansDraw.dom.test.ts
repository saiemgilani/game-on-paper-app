// @vitest-environment jsdom
// ACC-2026-0374 ('bball-scatter-conference-medians'): renderScatter draws the crosshair at fixed medians (D-I's, against a
// conference's teams) even where they lie outside the plotted points, widening the domain to keep them on the plot, and
// the summary line names them. Without fixed medians the crosshair is the points' own.
import { zoomIdentity } from 'd3-zoom';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { renderScatter, type Medians } from '../../src/nba/charts/scatterChart';
import { scatterExtras } from '../../src/nba/scatterExtras';
import { AXIS_METRICS, type ScatterPoint } from '../../src/nba/scatterMetrics';

beforeEach(() => {
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    (globalThis as any).requestAnimationFrame = (cb: () => void) => { cb(); return 1; };
});
afterEach(() => { document.body.innerHTML = ''; });

// a conference's 16 teams: offense 100-115, defense 96-102
const teams = Array.from({ length: 16 }, (_, i): ScatterPoint => {
    const v = Array<number | null>(AXIS_METRICS.length).fill(null);
    v[AXIS_METRICS.indexOf('adjOffRtg')] = 100 + i;
    v[AXIS_METRICS.indexOf('adjDefRtg')] = 96 + (i % 7);
    return { person_id: i, name: `T${i}`, team_id: i, team: 'T', color: '#123456', nets: false, headshot: null, v };
});

function crosshair(medians?: Medians, points: ScatterPoint[] = teams) {
    const svg = document.body.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    const canvas = { width: 0, height: 0, getContext: () => new Proxy({}, { get: () => () => {} }) } as unknown as HTMLCanvasElement;
    renderScatter(svg, points, { width: 390, x: 'adjOffRtg', y: 'adjDefRtg', faces: false, filter: '', transform: zoomIdentity, onZoom: () => {}, canvas, medians });
    const lines = [...svg.querySelectorAll('line')].filter((l) => l.style.strokeDasharray.replace(/px/g, '') === '4 4');
    const at = (l: Element, a: string) => Number(l.getAttribute(a));
    const vertical = lines.find((l) => at(l, 'x1') === at(l, 'x2'))!;
    const horizontal = lines.find((l) => at(l, 'y1') === at(l, 'y2'))!;
    const labels = [...svg.querySelectorAll('text')].map((t) => t.textContent ?? '').filter((t) => t.startsWith('median '));
    return { vertical, horizontal, labels, at };
}

test('D-I medians outside the conference points: the crosshair is drawn at them, inside the plot', () => {
    const { vertical, horizontal, labels, at } = crosshair({ adjOffRtg: 130, adjDefRtg: 80 });
    expect(labels.join(' | ')).toMatch(/median 130/);
    expect(labels.join(' | ')).toMatch(/median 80/);
    // the plot frame is the horizontal line's x span and the vertical line's y span: each line sits inside the other's
    const [left, right] = [at(horizontal, 'x1'), at(horizontal, 'x2')];
    const [top, bottom] = [at(vertical, 'y1'), at(vertical, 'y2')];
    expect(at(vertical, 'x1')).toBeGreaterThanOrEqual(left);
    expect(at(vertical, 'x1')).toBeLessThanOrEqual(right);
    expect(at(horizontal, 'y1')).toBeGreaterThanOrEqual(top);
    expect(at(horizontal, 'y1')).toBeLessThanOrEqual(bottom);
});

test('a conference with no plotted team still shows the D-I crosshair inside the plot', () => {
    const { vertical, horizontal, labels, at } = crosshair({ adjOffRtg: 130, adjDefRtg: 80 }, []);
    expect(labels.join(' | ')).toMatch(/median 130/);
    expect(at(vertical, 'x1')).toBeGreaterThanOrEqual(at(horizontal, 'x1'));
    expect(at(vertical, 'x1')).toBeLessThanOrEqual(at(horizontal, 'x2'));
    expect(at(horizontal, 'y1')).toBeGreaterThanOrEqual(at(vertical, 'y1'));
    expect(at(horizontal, 'y1')).toBeLessThanOrEqual(at(vertical, 'y2'));
});

test('without fixed medians the crosshair is the points\' own (offense 107.5)', () => {
    const { labels } = crosshair();
    expect(labels.join(' | ')).toMatch(/median 107\.5/);
    expect(labels.join(' | ')).not.toMatch(/median 130/);
});

test('the builder summary names the fixed medians, and the points\' own without them', () => {
    expect(scatterExtras(teams, 'adjOffRtg', 'adjDefRtg', 'SEC', 'team', { adjOffRtg: 130, adjDefRtg: 80 }).summary).toMatch(/^16 teams\. Median .*: 130(\.0)?\. Median .*: 80(\.0)?\./);
    expect(scatterExtras(teams, 'adjOffRtg', 'adjDefRtg', 'SEC', 'team').summary).toMatch(/^16 teams\. Median .*: 107\.5\./);
});
