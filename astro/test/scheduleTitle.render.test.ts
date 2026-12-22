/**
 * ACC-2026-0243: an address with no week (/year/2026, /year/2026/type/2) is handed one by loadWeek, and its rendered
 * title must not name it, or it would repeat that week's own page.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test, vi } from 'vitest';
import CfbYear from '../src/pages/year/[year].astro';
import CfbType from '../src/pages/year/[year]/type/[type].astro';
import CfbWeek from '../src/pages/year/[year]/type/[type]/week/[week].astro';
import NflYear from '../src/pages/nfl/year/[year].astro';
import NflType from '../src/pages/nfl/year/[year]/type/[type].astro';
import NflWeek from '../src/pages/nfl/year/[year]/type/[type]/week/[week].astro';

vi.mock('../src/routes/week', () => ({ loadWeek: async () => ({ season: 2026, seasontype: 2, week: 13, group: undefined, games: [], paperIndex: null }) }));

const title = async (page: any, league: 'cfb' | 'nfl') => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const html = await container.renderToString(page, { request: new Request('https://gameonpaper.com/year/2026'), locals: { league } as any });
    return /<title>([^<]*)<\/title>/.exec(html)?.[1];
};

describe('schedule page titles, rendered', () => {
    test.each([
        ['cfb', 'College Football', CfbYear, CfbType, CfbWeek],
        ['nfl', 'NFL', NflYear, NflType, NflWeek],
    ] as const)('[%s] only the week address names the week loadWeek picked', async (league, name, year, type, week) => {
        expect(await title(year, league)).toBe(`${name} Schedule &amp; Scores, 2026 | Game on Paper`);
        expect(await title(type, league)).toBe(`${name} Regular Season Schedule &amp; Scores, 2026 | Game on Paper`);
        expect(await title(week, league)).toBe(`${name} Week 13 Schedule &amp; Scores, 2026 | Game on Paper`);
    });
});
