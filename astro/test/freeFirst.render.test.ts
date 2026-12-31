import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// Plus items go below the free ones in every list that mixes them (utils/freeFirst.ts), once Plus is on sale for the viewer.
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

import Header from '../src/components/Header.astro';
import PlayerMetricDropdown from '../src/components/dropdowns/PlayerMetricDropdown.svelte';
import TeamMetricDropdown from '../src/components/dropdowns/TeamMetricDropdown.svelte';
import { PREVIEW_FLAG_NAMES } from '../src/features/flags/registry';
import { freeFirst, plusLinesLast } from '../src/utils/freeFirst';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const strip = (html: string) => html.replace(/<!--[\s\S]*?-->/g, '');
const options = (html: string, label: string) => [...(new RegExp(`aria-label="${label}"[\\s\\S]*?</select>`).exec(strip(html))?.[0] ?? '').matchAll(/<option[^>]*>([^<]*)</g)].map((m) => m[1]!.trim());
/** No free line after a Plus one. */
const isOrdered = (lines: string[]) => { const at = lines.findIndex((l) => l.includes('(Plus)')); return at < 0 || lines.slice(at).every((l) => l.includes('(Plus)')); };

test('freeFirst keeps each half in its order, and a list with nothing Plus as it is', () => {
    expect(freeFirst([1, 2, 3, 4, 5], (n) => n % 2)).toEqual([2, 4, 1, 3, 5]);
    expect(freeFirst(['b', 'a'], () => '')).toEqual(['b', 'a']);
});

test('plusLinesLast orders each heading and sends one that is all Plus to the end; without a mark not a byte moves', () => {
    const li = (s: string) => `<li><a href="#">${s}</a></li>`, h = (s: string) => `<h6 class="dropdown-header">${s}</h6>`;
    const names = (html: string) => [...html.matchAll(/>([^<>]+)</g)].map((m) => m[1]);
    expect(names(plusLinesLast(li('Top') + h('A') + li('One (Plus)') + li('Two') + h('B') + li('Three (Plus)') + h('C') + li('Four'))))
        .toEqual(['Top', 'A', 'Two', 'One (Plus)', 'C', 'Four', 'B', 'Three (Plus)']);
    const today = `\n  ${h('A')}\n  ${li('One')}\n`;
    expect(plusLinesLast(today)).toBe(today);
});

describe('the dropdowns', () => {
    const team = (props: object) => container.renderToString(TeamMetricDropdown as any, { props: { season: 2025, category: 'luck', metric: 'x', onChangeValue: null, league: 'nfl', ...props } });
    const flaggedCategories = ['drive-efficiency', 'deserved-wins', 'position-defense', 'turnover-luck', 'situational', 'special-teams'];
    test('team boards: free ones, then the Plus ones', async () => {
        const plusCategories = flaggedCategories.slice(0, 5);
        const marked = options(await team({ flaggedCategories, plusCategories }), 'Category');
        expect(marked.filter((o) => o.includes('(Plus)'))).toHaveLength(5);
        expect(isOrdered(marked), marked.join()).toBe(true);
        const plain = options(await team({ flaggedCategories }), 'Category');
        expect(plain.slice(-6)).toEqual(['Drive Efficiency', 'Deserved Wins', 'Position Defense', 'Turnover Luck', 'Situational', 'Special Teams']);
    });
    test('player boards: All-Time leads the seasons, and closes them once it is Plus', async () => {
        const player = (allTimeMark: string, season: number | null) => container.renderToString(PlayerMetricDropdown as any, { props: { season, category: 'passing', metric: 'EPAplay', allTime: true, allTimeMark } });
        expect(options(await player('', 2025), 'Season')[1]).toBe('All-Time');
        const html = await player(' (Plus)', null), marked = options(html, 'Season');
        expect(marked.at(-1)).toBe('All-Time (Plus)');
        expect(marked.filter((o) => o.startsWith('All-Time'))).toHaveLength(1);
        expect(strip(html)).toMatch(/<option value="all-time" selected[^>]*>All-Time \(Plus\)/);
    });
});

describe('the Header with every page listed and Plus on sale', () => {
    const everything = { ...Object.fromEntries(PREVIEW_FLAG_NAMES.map((n) => [n, true])), 'task-navigation': false };
    const menus = async (league: string, flags: object) => {
        const html = strip(await container.renderToString(Header, { request: new Request('https://gameonpaper.com/standings'), locals: { league, flagOverrides: { ...everything, ...flags } } as any }));
        return [...html.matchAll(/<ul class="dropdown-menu[^"]*">([\s\S]*?)<\/ul>/g)].map((m) => m[1]!.split('<h6').map((g) => [...g.matchAll(/<li\b[\s\S]*?<\/li>/g)].map((l) => l[0].replace(/<[^>]+>/g, ''))));
    };
    test.each(['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'])('%s: no free line under a Plus one, in the new menu or today\'s', async (league) => {
        for (const siteMenu of [true, false]) {
            const lists = await menus(league, { 'site-menu': siteMenu });
            expect(lists.flat(2).some((l) => l.includes('(Plus)')), `${league} ${siteMenu}`).toBe(true);
            for (const groups of lists) for (const lines of groups) expect(isOrdered(lines), lines.join(' | ')).toBe(true);
        }
    });
    test("today's menu marks the college pages that are Plus whole", async () => {
        const lines = (await menus('cfb', { 'site-menu': false })).flat(2);
        for (const page of ['Careers', 'Coach Records', 'Win Totals', 'Yards Projections', 'Lines', 'Against the Spread', 'Prediction Tracker']) expect(lines, page).toContain(`${page} (Plus)`);
    });
});
