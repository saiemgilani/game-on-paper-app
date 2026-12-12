// ACC-2026-0360 ('bball-scatter-extras', owner 2026-12-12 NM-0396): football's chart-builder extras on the basketball
// scatter. Helpers on real 2025-26 rows (the byte-identity suite's season player rows), and the page with the flag on and off.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { apiSeasonPlayerRows } from './rows';

vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => apiSeasonPlayerRows(),
}));

import { fmtMetric, labelWidth, quadrantMarks, scatterLayout } from '../../src/nba/charts/scatterChart';
import { axesFromQuery, scatterExtras, scatterQuadrants, withAxes } from '../../src/nba/scatterExtras';
import { IMPACT_METRICS, SCATTER_METRICS, TEAM_METRICS, type AxisMetric, type ScatterPoint } from '../../src/nba/scatterMetrics';
import { withoutRoot } from '../helpers/astroRoot';

describe('the helpers', () => {
    test('corners: Better/Worse on a ranked axis, High/Low on a volume axis; an inverted axis is still better up and right', () => {
        expect(scatterQuadrants('tsPct', 'ptsPg')).toEqual({
            topRight: 'Better PTS/g / Better TS%', topLeft: 'Better PTS/g / Worse TS%',
            bottomRight: 'Worse PTS/g / Better TS%', bottomLeft: 'Worse PTS/g / Worse TS%',
        });
        expect(scatterQuadrants('fgaPg', 'usgPct').topRight).toBe('High USG% / High FGA/g');
        expect(scatterQuadrants('defRtg', 'offRtg').bottomLeft).toBe('Worse Off rating / Worse Def rating');
    });

    test('corners drop "(reversed)": the axis already runs the other way', () => {
        expect(scatterQuadrants('defRtg', 'offRtg').topRight).toBe('Better Off rating / Better Def rating');
    });

    // the plot's inner width at a chart width (scatterChart.ts M: left 54, right 16; 12 px of padding)
    const inner = (w: number) => w - 54 - 16 - 12;
    const pairs = (ms: readonly AxisMetric[]) => ms.flatMap((x) => ms.filter((y) => y !== x).map((y) => [x, y] as const));
    const VIEWS = [[...SCATTER_METRICS], [...SCATTER_METRICS, ...IMPACT_METRICS], [...TEAM_METRICS]];

    test('every corner of every axis pair fits inside the plot on a 350 px phone and a desktop, on two lines if need be', () => {
        for (const w of [350, 600, 1000]) for (const ms of VIEWS) for (const [x, y] of pairs(ms)) {
            for (const m of quadrantMarks(scatterQuadrants(x, y), w)) {
                for (const line of m.lines) expect(labelWidth(line), `${w} ${x} ${y} ${line}`).toBeLessThanOrEqual(inner(w));
                const span = m.anchor === 'end' ? [m.x - m.width, m.x] : [m.x, m.x + m.width];
                expect(span[0] >= 54 && span[1] <= w - 16, `${w} ${x} ${y} ${m.key}`).toBe(true);
            }
        }
    });

    test('the two corners on an edge never overlap: all four only where each pair fits, else top right and bottom left', () => {
        let four = 0, two = 0;
        for (const w of [350, 600, 1000]) for (const ms of VIEWS) for (const [x, y] of pairs(ms)) {
            const marks = quadrantMarks(scatterQuadrants(x, y), w);
            const at = (k: string) => marks.find((m) => m.key === k);
            expect(at('topRight') && at('bottomLeft')).toBeTruthy();
            if (marks.length === 2) { two++; continue; }
            four++;
            for (const [l, r] of [['topLeft', 'topRight'], ['bottomLeft', 'bottomRight']]) {
                expect(at(l)!.x + at(l)!.width + 12, `${w} ${x} ${y} ${l}`).toBeLessThanOrEqual(at(r)!.x - at(r)!.width);
            }
        }
        expect(two).toBeGreaterThan(0);
        expect(four).toBeGreaterThan(0);
        // a phone always gets two: short pairs included
        expect(quadrantMarks(scatterQuadrants('tsPct', 'ptsPg'), 350)).toHaveLength(2);
        expect(quadrantMarks(scatterQuadrants('tsPct', 'ptsPg'), 1000)).toHaveLength(4);
        // each in its own corner of the plot (M: top 16, right 16, bottom 46, left 54; chart height 460)
        const at = Object.fromEntries(quadrantMarks(scatterQuadrants('tsPct', 'ptsPg'), 1000).map((m) => [m.key, m]));
        expect([at.topLeft.x, at.topLeft.anchor, at.bottomLeft.x, at.bottomLeft.anchor]).toEqual([60, 'start', 60, 'start']);
        expect([at.topRight.x, at.topRight.anchor, at.bottomRight.x, at.bottomRight.anchor]).toEqual([978, 'end', 978, 'end']);
        expect(at.topLeft.y).toBe(at.topRight.y);
        expect(at.topRight.y).toBeLessThan(60);
        expect(at.bottomRight.y).toBe(at.bottomLeft.y);
        expect(at.bottomLeft.y).toBeGreaterThan(400);
    });

    test('title and summary from the plotted points: the count and both medians are the chart\'s own', async () => {
        const { scatterPoints } = await import('../../src/nba/data/scatter');
        const { headshotsFromRows, playerSeasonsFromRows } = await import('../../src/nba/adapters');
        const rows = apiSeasonPlayerRows();
        const points: ScatterPoint[] = scatterPoints(playerSeasonsFromRows(rows), headshotsFromRows(rows), 1610612751);
        const e = scatterExtras(points, 'tsPct', 'ptsPg', 'NBA 2025-26', 'player');
        const { visible, medianX, medianY } = scatterLayout(points, 'tsPct', 'ptsPg');
        expect(visible.length).toBeGreaterThan(50);
        expect(e.title).toBe('PTS/g vs TS% (NBA 2025-26)');
        expect(medianX).not.toBeNull();
        expect(e.summary).toBe(`${visible.length} players. Median TS%: ${fmtMetric('tsPct', medianX)}. Median PTS/g: ${fmtMetric('ptsPg', medianY)}. `
            + 'Top right: Better PTS/g / Better TS%. Bottom left: Worse PTS/g / Worse TS%.');
        expect(scatterExtras([], 'tsPct', 'ptsPg', 'x', 'team').summary.startsWith('0 teams.')).toBe(true);
    });

    test('the season picker\'s links and the address keep their other parameters when the axes are set', () => {
        expect(withAxes('/nba/scatter?season=2025&view=teams', 'netRtg', 'pace')).toBe('/nba/scatter?season=2025&view=teams&x=netRtg&y=pace');
        expect(withAxes('/preview/mbb/scatter?x=ptsPg&y=tsPct#chart', 'tsPct', 'usgPct')).toBe('/preview/mbb/scatter?x=tsPct&y=usgPct#chart');
        expect(withAxes('https://gameonpaper.com/wbb/scatter', 'tsPct', 'ptsPg')).toBe('https://gameonpaper.com/wbb/scatter?x=tsPct&y=ptsPg');
    });

    test('a shared link\'s axes count only when they are this view\'s', () => {
        expect(axesFromQuery('?x=tsPct&y=usgPct&season=2026', SCATTER_METRICS)).toEqual({ x: 'tsPct', y: 'usgPct' });
        expect(axesFromQuery('?x=netRtg&y=<script>', SCATTER_METRICS)).toEqual({ x: undefined, y: undefined });
        expect(axesFromQuery('?x=netRtg', TEAM_METRICS)).toEqual({ x: 'netRtg', y: undefined });
        expect(axesFromQuery('', SCATTER_METRICS)).toEqual({ x: undefined, y: undefined });
    });
});

describe('/nba/scatter with and without the flag', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const render = async (flags: Record<string, boolean>) => {
        const { default: Page } = await import('../../src/pages/nba/scatter.astro');
        return container.renderToString(Page, { request: new Request('https://gameonpaper.com/nba/scatter?season=2026'), locals: { flagOverrides: { nba: true, 'bball-impact-scatter': false, ...flags } } as App.Locals });
    };

    test('on: the flag root, the generated title, Copy link and the summary around the same explorer', async () => {
        const html = await render({ 'bball-scatter-extras': true });
        expect(html).toContain('data-flag="bball-scatter-extras"');
        expect(html).toMatch(/<h2 class="h6 mb-0" id="nba-scatter-title">[^<]+ vs [^<]+ \(NBA 2025-26\)<\/h2>/);
        expect(html).toContain('>Copy link</button>');
        expect(html).toMatch(/id="nba-scatter-summary">\d+ players\. Median /);
        expect(html).toContain('<select name="y"');
        expect(withoutRoot(html)).not.toMatch(/undefined|NaN/);
    }, 60_000);

    test('off: none of it', async () => {
        const html = await render({ 'bball-scatter-extras': false });
        expect(html).not.toContain('bball-scatter-extras');
        expect(html).not.toContain('nba-scatter-summary');
        expect(html).toContain('<select name="y"');
    }, 60_000);
});
