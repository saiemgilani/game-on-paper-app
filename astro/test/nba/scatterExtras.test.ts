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

import { QUADRANT_ALL_MIN_WIDTH, quadrantMarks, scatterLayout } from '../../src/nba/charts/scatterChart';
import { axesFromQuery, scatterExtras, scatterQuadrants } from '../../src/nba/scatterExtras';
import { SCATTER_METRICS, TEAM_METRICS, type ScatterPoint } from '../../src/nba/scatterMetrics';
import { withoutRoot } from '../helpers/astroRoot';

describe('the helpers', () => {
    test('corners: Better/Worse on a ranked axis, High/Low on a volume axis; an inverted axis is still better up and right', () => {
        expect(scatterQuadrants('tsPct', 'ptsPg')).toEqual({
            topRight: 'Better PTS/g / Better TS%', topLeft: 'Better PTS/g / Worse TS%',
            bottomRight: 'Worse PTS/g / Better TS%', bottomLeft: 'Worse PTS/g / Worse TS%',
        });
        expect(scatterQuadrants('fgaPg', 'usgPct').topRight).toBe('High USG% / High FGA/g');
        expect(scatterQuadrants('defRtg', 'offRtg').topRight).toBe('Better Off rating / Better Def rating (reversed)');
    });

    test('a phone-width chart draws only top right and bottom left; a wide one all four, inside the plot', () => {
        const q = scatterQuadrants('tsPct', 'ptsPg');
        expect(quadrantMarks(q, 390).map((m) => m.key)).toEqual(['topRight', 'bottomLeft']);
        const wide = quadrantMarks(q, QUADRANT_ALL_MIN_WIDTH);
        expect(wide.map((m) => m.key).sort()).toEqual(['bottomLeft', 'bottomRight', 'topLeft', 'topRight']);
        for (const m of wide) expect(m.x > 0 && m.x < QUADRANT_ALL_MIN_WIDTH && m.y > 0 && m.y < 460).toBe(true);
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
