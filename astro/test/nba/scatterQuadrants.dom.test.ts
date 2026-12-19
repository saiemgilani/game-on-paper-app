// @vitest-environment jsdom
// 'bball-scatter-extras': renderScatter draws the corner labels the page asks for (and none when it asks for none),
// in a real DOM, as the island does after hydration. Synthetic points: only the corners are checked.
import { zoomIdentity } from 'd3-zoom';
import { describe, expect, test } from 'vitest';
import { renderScatter } from '../../src/nba/charts/scatterChart';
import { scatterQuadrants } from '../../src/nba/scatterExtras';
import type { ScatterPoint } from '../../src/nba/scatterMetrics';

import { AXIS_METRICS } from '../../src/nba/scatterMetrics';

// v is indexed by AXIS_METRICS (pointValue); only the two plotted axes matter
const POINTS = Array.from({ length: 12 }, (_, i) => {
    const v: (number | null)[] = AXIS_METRICS.map(() => null);
    v[AXIS_METRICS.indexOf('tsPct')] = 0.5 + i / 100;
    v[AXIS_METRICS.indexOf('ptsPg')] = i < 4 ? 5 : 500; // skewed: the median is the maximum, under the top corner row
    return { person_id: i + 1, name: `P${i}`, team_id: 1, color: '#333', headshot: null, highlight: false, v };
}) as unknown as ScatterPoint[];

function draw(width: number, x: 'tsPct' | 'adjDefRtg', y: 'ptsPg' | 'adjNetRtg', withCorners: boolean, transform = zoomIdentity) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    document.body.appendChild(svg);
    renderScatter(svg, POINTS, { width, x, y, faces: false, filter: '', transform, onZoom: () => {}, canvas: null, ...(withCorners ? { quadrants: scatterQuadrants(x, y) } : {}) });
    return svg;
}

describe('the corner labels in the chart', () => {
    test('a desktop chart draws all four, each its own text; a phone none (football\'s rule)', () => {
        const wide = draw(1000, 'tsPct', 'ptsPg', true);
        expect([...wide.querySelectorAll('text.quadrant')].map((t) => t.textContent).sort()).toEqual([
            'Better PTS/g / Better TS%', 'Better PTS/g / Worse TS%', 'Worse PTS/g / Better TS%', 'Worse PTS/g / Worse TS%']);
        expect(wide.querySelector<SVGGElement>('g.quadrants')!.style.display).toBe('');
        expect(draw(350, 'tsPct', 'ptsPg', true).querySelectorAll('text.quadrant')).toHaveLength(0);
    });

    test('zoomed in, the corners hide: they would sit over points on the wrong side of the medians', () => {
        const svg = draw(1000, 'tsPct', 'ptsPg', true, zoomIdentity.scale(3));
        expect(svg.querySelector<SVGGElement>('g.quadrants')!.style.display).toBe('none');
    });

    test('the y median\'s label stays between the corner rows while they show', () => {
        const svg = draw(1000, 'tsPct', 'ptsPg', true);
        const rows = [...svg.querySelectorAll('text.quadrant')].map((t) => Number(t.getAttribute('y')));
        const yLabel = [...svg.querySelectorAll('text')].filter((t) => t.textContent?.startsWith('median ') && t.getAttribute('text-anchor') === 'end')[0];
        const at = Number(yLabel.getAttribute('y'));
        expect(at).toBeGreaterThanOrEqual(Math.min(...rows) + 11 + 4);
        expect(at).toBeLessThanOrEqual(Math.max(...rows) - 11 - 4);
    });

    test('no corners asked for, none drawn (the flag off)', () => {
        const svg = draw(1000, 'tsPct', 'ptsPg', false);
        expect(svg.querySelectorAll('text.quadrant')).toHaveLength(0);
        expect(svg.querySelector('g.quadrants')).toBeNull();
    });
});
