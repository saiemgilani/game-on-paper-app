// @vitest-environment jsdom
// 'bball-scatter-extras': renderScatter draws the corner labels the page asks for (and none when it asks for none),
// in a real DOM, as the island does after hydration. Synthetic points: only the corners are checked.
import { zoomIdentity } from 'd3-zoom';
import { describe, expect, test } from 'vitest';
import { renderScatter } from '../../src/nba/charts/scatterChart';
import { scatterQuadrants } from '../../src/nba/scatterExtras';
import type { ScatterPoint } from '../../src/nba/scatterMetrics';

const POINTS = Array.from({ length: 12 }, (_, i) => ({
    person_id: i + 1, name: `P${i}`, team_id: 1, color: '#333', headshot: null, highlight: false,
    v: { tsPct: 0.5 + i / 100, ptsPg: 5 + i, adjDefRtg: 100 + i, adjNetRtg: i - 5 },
})) as unknown as ScatterPoint[];

function draw(width: number, x: 'tsPct' | 'adjDefRtg', y: 'ptsPg' | 'adjNetRtg', withCorners: boolean) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    document.body.append(svg);
    renderScatter(svg, POINTS, { width, x, y, faces: false, filter: '', transform: zoomIdentity, onZoom: () => {}, canvas: null, ...(withCorners ? { quadrants: scatterQuadrants(x, y) } : {}) });
    return svg;
}

describe('the corner labels in the chart', () => {
    test('a desktop chart draws all four, each its own text; a phone two', () => {
        const wide = draw(1000, 'tsPct', 'ptsPg', true);
        expect([...wide.querySelectorAll('text.quadrant')].map((t) => t.textContent).sort()).toEqual([
            'Better PTS/g / Better TS%', 'Better PTS/g / Worse TS%', 'Worse PTS/g / Better TS%', 'Worse PTS/g / Worse TS%']);
        const phone = draw(350, 'tsPct', 'ptsPg', true);
        expect([...phone.querySelectorAll('text.quadrant')].map((t) => t.getAttribute('class'))).toEqual(['quadrant topRight', 'quadrant bottomLeft']);
    });

    test('a label too wide for a phone breaks into two lines, y metric over x metric', () => {
        const svg = draw(350, 'adjDefRtg', 'adjNetRtg', true);
        const tr = svg.querySelector('text.topRight')!;
        expect([...tr.querySelectorAll('tspan')].map((t) => t.textContent)).toEqual(['Better Adj. net rating', 'Better Adj. def rating']);
    });

    test('no corners asked for, none drawn (the flag off)', () => {
        expect(draw(1000, 'tsPct', 'ptsPg', false).querySelectorAll('text.quadrant')).toHaveLength(0);
    });
});
