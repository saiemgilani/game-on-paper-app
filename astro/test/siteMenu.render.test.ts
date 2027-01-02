import './helpers/basketballPreview'; // first: this file's "off" states are from before the sections opened
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// The regrouped menu ('site-menu') in the Header: the sections, the tab row, the scoreboard's shortcuts and /pages.
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

import Header from '../src/components/Header.astro';
import HeadCoachViews from '../src/components/teamtools/HeadCoachViews.astro';
import Pages from '../src/pages/pages.astro';
import { PREVIEW_FLAG_NAMES } from '../src/features/flags/registry';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const everything = { ...Object.fromEntries(PREVIEW_FLAG_NAMES.map((n) => [n, true])), 'task-navigation': false };
const render = (component: any, path: string, locals: Record<string, unknown> = {}) =>
    container.renderToString(component, { request: new Request('https://gameonpaper.com' + path), locals: { flagOverrides: everything, ...locals } as any });
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, '|').replace(/\|[\s|]*/g, '|');
const row = (html: string) => {
    const nav = /<nav class="site-tabs[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
    return { label: /aria-label="([^"]*)"/.exec(nav)?.[1], tabs: [...nav.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)</g)].map(([, href, name]) => [name, href]), on: /aria-current="page"[^>]*>([^<]*)</.exec(nav)?.[1] };
};

test('off, a visitor and a preview viewer keep today\'s Header', async () => {
    for (const locals of [{}, { preview: true }]) {
        const html = await container.renderToString(Header, { locals: locals as any });
        expect(html).not.toMatch(/site-menu|site-tabs/);
        expect(html).toContain('Leaderboards');
    }
});

describe('on', () => {
    test('six sections in college football, five elsewhere, and today\'s lists gone', async () => {
        const sections = (html: string) => [...html.matchAll(/dropdown" data-flag="site-menu"[^>]*>\s*<a[^>]*>([^<]*)</g)].map((m) => m[1]);
        expect(sections(await render(Header, '/standings'))).toEqual(['Scores', 'Teams', 'Players', 'Season', 'Rosters', 'Tools']);
        for (const league of ['nfl', 'nba', 'wnba', 'mbb', 'wbb']) {
            const html = await render(Header, `/${league}/standings`, { league });
            expect(sections(html), league).toEqual(['Scores', 'Teams', 'Players', 'Season', 'Tools']);
            expect(text(html), league).not.toContain('|Leaderboards|');
        }
    });

    test('a hub\'s pages carry its tabs with this one marked, whatever the season', async () => {
        const board = row(await render(Header, '/year/2019/teams/offensive'));
        expect([board.label, board.on]).toEqual(['Team stats', 'Offense']);
        const coaches = row(await render(Header, '/preview/head-coaches/records'));
        expect(coaches.on).toBe('Records (Plus)');
        expect(coaches.tabs).toContainEqual(['Above expected', '/head-coaches']);
        // the page's own pills give way to that row, but one coach's page and a page not listed yet have only the pills
        const pills = (view: string | null, flags: object = {}) => container.renderToString(HeadCoachViews, { props: { view }, locals: { preview: true, flagOverrides: { ...everything, ...flags } } as any, request: new Request('https://gameonpaper.com/head-coaches/records') } as any);
        expect(await pills('records')).not.toContain('head-coach-views');
        expect(await pills(null)).toContain('head-coach-views');
        const { 'cfb-coach-records': _, ...unlisted } = everything as Record<string, boolean>;
        // while one of them is not listed, every one keeps the pills: they are the only way to it
        for (const view of ['records', 'wins']) expect(await container.renderToString(HeadCoachViews, { props: { view }, locals: { preview: true, flagOverrides: unlisted } as any }), view).toContain('head-coach-views');
        const flow = row(await render(Header, '/nba/leaderboards?board=teams&group=flow', { league: 'nba' }));
        expect([flow.label, flow.on]).toEqual(['Team stats', 'Game flow']);
        // a link that names no view opens the board the page does: impact, or for a college reader without Plus the ratings
        const bare = async (league: string, extra: object = {}) => row(await render(Header, `/${league}/leaderboards`, { league, ...extra }));
        expect((await bare('nba')).label).toBe('Player stats');
        expect((await bare('mbb')).label).toBe('Team stats');
        expect((await bare('mbb', { adminPlus: true })).label).toBe('Player stats');
        expect(row(await render(Header, '/nba/leaderboards?board=teams', { league: 'nba' })).on).toBe('Ratings');
        // a page of its own, and one the menu does not list, have none
        expect(row(await render(Header, '/tv')).tabs).toEqual([]);
        expect(row(await render(Header, '/team/61')).tabs).toEqual([]);
    });

    test('the scoreboard has the shortcut row', async () => {
        for (const [path, league] of [['/', 'cfb'], ['/nfl', 'nfl'], ['/nba/scoreboard', 'nba'], ['/wbb/scoreboard', 'wbb']]) {
            const { label, tabs } = row(await render(Header, path, { league }));
            expect(label, path).toBe('Shortcuts');
            expect(tabs.at(-1), path).toEqual(['All pages', `${league === 'cfb' ? '' : '/' + league}/pages`]);
        }
    });

    test('a page whose flag is not public is left out, and what Plus will sell waits for the sale', async () => {
        const few = await container.renderToString(Header, { locals: { league: 'nba', flagOverrides: { 'site-menu': true, nba: true, 'bball-leaderboards-v2': true, 'bball-war-boards': true } } as any, request: new Request('https://gameonpaper.com/nba/leaderboards?board=impact') });
        expect(row(few).tabs).toEqual([]); // the one listed Player stats page
        expect(text(few)).not.toContain('The Daily');
        const selling = row(await render(Header, '/nba/leaderboards?board=impact', { league: 'nba' }));
        expect(selling.tabs.map(([n]) => n)).toContain('Wins above replacement (Plus)');
        const menu = text(await render(Header, '/nba/standings', { league: 'nba' }));
        for (const line of ['Teams tonight (Plus)', 'Trade builder (Plus)', 'Lineups (Plus)', 'Player table (Plus)']) expect(menu).toContain(`|${line}|`);
        const before = text(await render(Header, '/nba/standings', { league: 'nba', flagOverrides: { ...everything, 'gop-plus': false } }));
        expect(before).not.toMatch(/Teams tonight|Trade builder|Lineups|Player table|\(Plus\)/);
    });

    test('a line names only the pages this league and viewer have', async () => {
        expect(text(await render(Header, '/nfl/standings', { league: 'nfl' }))).toContain('|Coaches|Fourth downs, pace, coordinators, careers|');
        const wbb = text(await render(Header, '/wbb/standings', { league: 'wbb' }));
        expect(wbb).toContain('|WNBA draft|');
        expect(wbb).not.toContain('NBA draft|D');
        // basketball's tracker opens on its own log, with the pregame number shown
        const tracker = (flags: object) => render(Header, '/nba/standings', { league: 'nba', flagOverrides: { nba: true, 'site-menu': true, ...flags } });
        expect(await tracker({ 'bball-prediction-log': true, 'bball-pregame-projection': true })).toContain('/nba/predictions');
        expect(await tracker({ 'prediction-tracker': true, 'bball-pregame-projection': false })).not.toContain('/nba/predictions');
    });

    test('/pages lists every page and year', async () => {
        const html = await render(Pages, '/pages');
        for (const href of ['/play', '/stay-or-go', '/tv', '/territory', '/stadiums', '/records', '/ballot', '/kneel', '/head-coaches/recent', '/year/2004/teams']) expect(html, href).toContain(`href="${href}"`);
        // a hub of several pages is named once, over them
        expect(html).toMatch(/<div data-hub="Coaches">\s*<h3[^>]*>Coaches<\/h3>/);
        expect(text(html)).toContain('|Records (Plus)|');
        expect(text(html)).not.toMatch(/Coaches: |: current/);
    });
});
