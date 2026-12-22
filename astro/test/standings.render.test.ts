/**
 * Review on #336: a conference with divisions (the Sun Belt) renders as ONE
 * table with a heading row per division, PlayerBoxScore-style, and a meme-list
 * team's mobile abbreviation is lowercased like its name.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { loadRenderers } from 'astro:container';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test, vi } from 'vitest';
import StandingsTable from '../src/components/StandingsTable.astro';
import StandingsRoute from '../src/components/routes/StandingsRoute.astro';
import { loadStandings } from '../src/utils/standings';

const capture = (g: string) =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/standings-cfb-${g}-2026.json.gz`, import.meta.url))).toString());
vi.mock('../src/resources/espn', () => ({
    retrieveConferenceStandings: async (g: string) => (['8', '37'].includes(String(g)) ? capture(String(g)) : null),
}));

describe('StandingsRoute title', () => {
    const render = async (conferences: unknown[], league = 'cfb') => (await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) })).renderToString(StandingsRoute, {
        props: { league, conferences }, request: new Request('https://gameonpaper.com/standings'), locals: { league } as any,
    });
    test("names the season of ESPN's table and the grouping, and leaves the heading alone", async () => {
        const html = await render(await loadStandings('cfb'));
        expect(html).toContain('<title>2026 College Football Standings by Conference | Game on Paper</title>');
        expect(html).toContain('<h1 class="fs-3 m-0">College Football Standings</h1>');
    });
    test('conferences on two seasons (a rollover caught halfway): no year', async () => {
        const [sec, belt] = await loadStandings('cfb');
        const moved = { ...belt, rows: belt.rows.map((r) => ({ ...r, season: 2027 })) };
        expect(await render([sec, moved])).toContain('<title>College Football Standings by Conference | Game on Paper</title>');
    });
    test('no table, no year', async () => {
        expect(await render([], 'nfl')).toContain('<title>NFL Standings by Division | Game on Paper</title>');
    });
});

describe('StandingsTable', () => {
    test('the Sun Belt is one table: a heading row per division, the "Team" header visually hidden', async () => {
        const [, belt] = await loadStandings('cfb');
        const html = await (await AstroContainer.create()).renderToString(StandingsTable, { props: { league: 'cfb', sections: belt.divisions } });
        expect(html.match(/<table/g)).toHaveLength(1);
        expect([...html.matchAll(/gt_group_heading[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['Sun Belt - East', 'Sun Belt - West']);
        expect(html).not.toMatch(/<th[^>]*>Team<\/th>/);
        expect(html).toMatch(/<th[^>]*><span class="visually-hidden">Team<\/span><\/th>/);
    });

    test('a plain conference keeps its "Team" header; a meme-list abbreviation is lowercased', async () => {
        const [sec] = await loadStandings('cfb');
        const html = await (await AstroContainer.create()).renderToString(StandingsTable, { props: { league: 'cfb', sections: [{ rows: sec.rows }] } });
        expect(html).toMatch(/<th[^>]*>Team<\/th>/);
        expect(html).not.toContain('gt_group_heading');
        expect(html).toContain('<span class="d-sm-none">uga</span>');
        expect(html).toContain('<span class="d-sm-none">ALA</span>');
    });

    test("a team links its page for the season ESPN's table is for, its all-seasons page when the site has none for it", async () => {
        const [sec] = await loadStandings('cfb');
        const render = async (rows: typeof sec.rows) =>
            (await AstroContainer.create()).renderToString(StandingsTable, { props: { league: 'cfb', sections: [{ rows }] } });
        const html = await render(sec.rows);
        expect(html).toContain('href="/year/2026/team/61"');
        expect(html).not.toContain('href="/team/');
        expect(await render(sec.rows.map((r) => ({ ...r, season: 1999 })))).toContain('href="/team/61"');
    });
});
