// ACC-2026-0360 ('bball-scatter-extras', owner 2026-12-12 NM-0396): football's chart-builder extras on the basketball
// scatter. Helpers on real 2025-26 rows (the byte-identity suite's season player rows), and the page with the flag on and off.
import { renderLocals } from '../helpers/renderLocals';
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

    // the plot's width at a chart width (scatterChart.ts M: left 54, right 16)
    const plotW = (w: number) => w - 54 - 16;
    const pairs = (ms: readonly AxisMetric[]) => ms.flatMap((x) => ms.filter((y) => y !== x).map((y) => [x, y] as const));
    const VIEWS = [[...SCATTER_METRICS], [...SCATTER_METRICS, ...IMPACT_METRICS], [...TEAM_METRICS]];

    test('football\'s rule: all four corners where two of the widest fit side by side with 16 px to spare, else none', () => {
        let four = 0, none = 0;
        for (const w of [350, 600, 1000, 1280]) for (const ms of VIEWS) for (const [x, y] of pairs(ms)) {
            const q = scatterQuadrants(x, y);
            const marks = quadrantMarks(q, w);
            const fits = 2 * Math.max(...Object.values(q).map(labelWidth)) + 16 < plotW(w);
            expect(marks.length, `${w} ${x} ${y}`).toBe(fits ? 4 : 0);
            if (!fits) { none++; continue; }
            four++;
            const at = Object.fromEntries(marks.map((m) => [m.key, m]));
            for (const [l, r] of [['topLeft', 'topRight'], ['bottomLeft', 'bottomRight']]) {
                expect(at[l].x + at[l].width, `${w} ${x} ${y} ${l}`).toBeLessThan(at[r].x - at[r].width); // the pair on an edge never overlaps
            }
            for (const m of marks) expect(m.anchor === 'end' ? m.x - m.width >= 54 : m.x + m.width <= w - 16, `${w} ${x} ${y} ${m.key}`).toBe(true);
        }
        expect(none).toBeGreaterThan(0);
        expect(four).toBeGreaterThan(0);
        // a phone gets none, even for a short pair; a desktop all four
        expect(quadrantMarks(scatterQuadrants('tsPct', 'ptsPg'), 350)).toHaveLength(0);
        expect(quadrantMarks(scatterQuadrants('tsPct', 'ptsPg'), 1000)).toHaveLength(4);
        // each in its own corner of the plot (M: top 16, right 16, bottom 46, left 54; chart height 460)
        const at = Object.fromEntries(quadrantMarks(scatterQuadrants('tsPct', 'ptsPg'), 1000).map((m) => [m.key, m]));
        expect([at.topLeft.x, at.topLeft.anchor, at.bottomLeft.x, at.bottomLeft.anchor]).toEqual([58, 'start', 58, 'start']);
        expect([at.topRight.x, at.topRight.anchor, at.bottomRight.x, at.bottomRight.anchor]).toEqual([980, 'end', 980, 'end']);
        expect(at.topLeft.y).toBe(at.topRight.y);
        expect(at.topRight.y).toBeLessThan(60);
        expect(at.bottomRight.y).toBe(at.bottomLeft.y);
        expect(at.bottomLeft.y).toBeGreaterThan(400);
    });

    test('a reversed metric reads without "(reversed)" in the title and summary too', () => {
        const e = scatterExtras([], 'adjDefRtg', 'adjNetRtg', 'NBA 2025-26', 'team');
        expect(e.title).toBe('Adj. net rating vs Adj. def rating (NBA 2025-26)');
        expect(e.summary).not.toContain('reversed');
        expect(e.summary).toContain('Median Adj. def rating:');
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
        return container.renderToString(Page, { request: new Request('https://gameonpaper.com/nba/scatter?season=2026'), locals: renderLocals({ flagOverrides: { nba: true, 'bball-impact-scatter': false, ...flags } }) });
    };

    test('on: the flag root, the generated title, Copy link and the summary around the same explorer', async () => {
        const html = await render({ 'bball-scatter-extras': true });
        expect(html).toContain('data-flag="bball-scatter-extras"');
        expect(html).toMatch(/<h2 class="h6 mb-0" id="nba-scatter-title">[^<]+ vs [^<]+ \(NBA 2025-26\)<\/h2>/);
        expect(html).toContain('>Copy link</button>');
        expect(html).toMatch(/<p class="visually-hidden" id="nba-scatter-summary">\d+ players\. Median /);
        expect(html).toContain('role="figure" aria-labelledby="nba-scatter-title" aria-describedby="nba-scatter-summary"');
        expect(html).toContain('<select name="y"');
        expect(withoutRoot(html)).not.toMatch(/undefined|NaN/);
    }, 60_000);

    test('a shared link opens on its axes in the server\'s HTML (no switch after hydration); a foreign axis keeps the default', async () => {
        const { default: Page } = await import('../../src/pages/nba/scatter.astro');
        const at = (q: string) => container.renderToString(Page, { request: new Request(`https://gameonpaper.com/nba/scatter?season=2026${q}`), locals: renderLocals({ flagOverrides: { nba: true, 'bball-impact-scatter': false, 'bball-scatter-extras': true } }) });
        expect(await at('&x=tsPct&y=usgPct')).toMatch(/id="nba-scatter-title">USG% vs TS% \(NBA 2025-26\)</);
        expect(await at('&x=netRtg&y=usgPct')).toMatch(/id="nba-scatter-title">USG% vs PTS\/g \(NBA 2025-26\)</);
    }, 60_000);

    test('off: none of it', async () => {
        const html = await render({ 'bball-scatter-extras': false });
        expect(html).not.toContain('bball-scatter-extras');
        expect(html).not.toContain('nba-scatter-summary');
        expect(html).toContain('<select name="y"');
    }, 60_000);
});
