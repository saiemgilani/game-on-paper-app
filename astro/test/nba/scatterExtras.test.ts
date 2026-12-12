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

import { labelWidth, quadrantMarks, scatterLayout } from '../../src/nba/charts/scatterChart';
import { axesFromQuery, scatterExtras, scatterQuadrants } from '../../src/nba/scatterExtras';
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
    });

    test('title and summary from the plotted points: the count and both medians are the chart\'s own', async () => {
        const { scatterPoints } = await import('../../src/nba/data/scatter');
        const { headshotsFromRows, playerSeasonsFromRows } = await import('../../src/nba/adapters');
        const rows = apiSeasonPlayerRows();
        const points: ScatterPoint[] = scatterPoints(playerSeasonsFromRows(rows), headshotsFromRows(rows), 1610612751);
        const e = scatterExtras(points, 'tsPct', 'ptsPg', 'NBA 2025-26', 'player');
        const { visible } = scatterLayout(points, 'tsPct', 'ptsPg');
        expect(visible.length).toBeGreaterThan(50);
        expect(e.title).toBe('PTS/g vs TS% (NBA 2025-26)');
        expect(e.summary).toMatch(new RegExp(`^${visible.length} players\\. Median TS%: [\\d.]+%\\. Median PTS/g: [\\d.]+\\. Top right: Better PTS/g / Better TS%\\. Bottom left: Worse PTS/g / Worse TS%\\.$`));
        expect(scatterExtras([], 'tsPct', 'ptsPg', 'x', 'team').summary.startsWith('0 teams.')).toBe(true);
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
