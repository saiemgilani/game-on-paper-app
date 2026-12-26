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
import { JSDOM } from 'jsdom';
import { describe, expect, test, vi } from 'vitest';
import StandingsTable from '../src/components/StandingsTable.astro';
import StandingsRoute from '../src/components/routes/StandingsRoute.astro';
import { loadStandings } from '../src/utils/standings';
import { initFollows } from '../src/utils/followGroups.client';

const capture = (g: string, league = 'cfb') =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/standings-${league}-${g}-2026.json.gz`, import.meta.url))).toString());
const fbs = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/espn', () => ({
    retrieveConferenceStandings: async (g: string, league: string) => {
        if (league === 'nfl') return capture(g, league);
        if (g === '80') return fbs() ?? null;
        return ['8', '37'].includes(g) ? capture(g) : null;
    },
}));

function eagerLogos(root: Document | Element) {
    const images = [...root.querySelectorAll('table picture > img')];
    return images.filter(img => {
        const loading = img.getAttribute('loading');
        expect([null, 'eager', 'lazy']).toContain(loading);
        return loading === null || loading === 'eager';
    });
}

describe('StandingsRoute', () => {
    const render = async (conferences: unknown[], league = 'cfb', query = '', follow = false) => (await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) })).renderToString(StandingsRoute, {
        props: { league, conferences }, request: new Request('https://gameonpaper.com/standings' + query),
        locals: { league, preview: follow, flagOverrides: { 'cfb-follow-conferences': follow } } as any,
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

    test.each([
        ['cfb', 138, 12, '333', 'ncaa', '333'],
        ['nfl', 32, 4, '2', 'nfl', 'buf'],
    ] as const)('%s loads only one logo per row and defers the rest of the board', async (league, total, eager, id, sport, file) => {
        if (league === 'cfb') fbs.mockReturnValueOnce(capture('80'));
        const html = await render(await loadStandings(league), league);
        const doc = new JSDOM(html).window.document;
        const images = [...doc.querySelectorAll('table picture > img')];
        expect(images).toHaveLength(total);
        expect(eagerLogos(doc)).toHaveLength(eager);
        expect(images.slice(eager).every(img => img.getAttribute('loading') === 'lazy')).toBe(true);
        expect(images.every(img => img.getAttribute('width') === '20' && img.getAttribute('height') === '20')).toBe(true);
        expect(html).not.toContain('img.team-logo-');
        const team = doc.querySelector(`picture.team-logo-${id}`)!;
        const combiner = `https://a.espncdn.com/combiner/i?img=/i/teamlogos/${sport}/500`;
        expect(team.querySelector('img')?.getAttribute('src')).toBe(`${combiner}/${file}.png&w=60&h=60`);
        expect(team.querySelector('source[media="(prefers-color-scheme: dark)"]')?.getAttribute('srcset'))
            .toBe(`${combiner}-dark/${file}.png&w=60&h=60`);
        if (league === 'cfb') {
            expect(doc.querySelector('.team-logo-59 source')?.getAttribute('srcset')).toBe('/assets/img/gt-old-gold-dark.png');
            expect(doc.querySelector('.team-logo-61 img')?.getAttribute('src')).toBe('/assets/img/ennui-uga.png');
        }
    });
    test('filtered Sun Belt loads the first division eagerly in each responsive layout', async () => {
        const html = await render(await loadStandings('cfb'), 'cfb', '?conference=37');
        const doc = new JSDOM(html).window.document;
        const columns = [...doc.querySelectorAll('.d-lg-block, .d-lg-none')].filter(el => el.querySelector('table'));
        expect(columns.map(el => eagerLogos(el).length)).toEqual([7, 0, 7]);
        expect(columns[2].querySelectorAll('table img[loading="lazy"]')).toHaveLength(7);
    });

    test('loaded preferences and subsequent changes move eager logos with the leading conference', async () => {
        fbs.mockReturnValueOnce(capture('80'));
        const html = await render(await loadStandings('cfb'), 'cfb', '', true);
        const doc = new JSDOM(html).window.document;
        function check(id: string, count: number) {
            const first = doc.querySelector('[data-follow-conference]')!;
            expect(first.getAttribute('data-follow-conference')).toBe(id);
            expect(eagerLogos(first)).toHaveLength(count);
            expect(eagerLogos(doc)).toHaveLength(count);
        }
        check('8', 12);
        initFollows(doc, () => ({ getItem: () => '{"c":["37"]}', setItem: () => {} }));
        check('37', 7);
        const bigTen = doc.querySelector<HTMLInputElement>('[data-follow="c:5"]')!;
        bigTen.click();
        check('5', 12);
        bigTen.click();
        check('37', 7);
        doc.querySelector<HTMLInputElement>('[data-follow="c:37"]')!.click();
        check('8', 12);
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
