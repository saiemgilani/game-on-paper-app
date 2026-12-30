// BB-G9: /nba/coaches and /wnba/coaches. The board helpers, the page-side step (the query, the one read, the cache and
// the outage) and the template, on the Data API's own rows (fixtures/bball-coaches-2025.json.gz: sdv-db #196's
// coach_seasons / coach_careers as served on 2026-11-05). Every Data API read is mocked: vitest.config.ts sets
// SDV_AUTH_TOKEN='test', so an unmocked read would hit the API with a bad key.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { publicationTTL } from '../src/resources/sdv/publication';
import { coachBoardCheck } from '../src/resources/sdv/coachChecks';
import { checkEveryColumn } from './helpers/columnPicker';

const rows = vi.hoisted(() => ({ fn: (_league: string, _table: string, _q: Record<string, string>): unknown[] => [], calls: [] as unknown[][] }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: vi.fn(async (league: string, table: string, q: Record<string, string>) => { rows.calls.push([league, table, q]); return rows.fn(league, table, q); }),
}));

import BasketballCoachesRoute from '../src/components/routes/BasketballCoachesRoute.astro';
import Header from '../src/components/Header.astro';
import NotFound from '../src/pages/404.astro';
import NbaCoachesPage from '../src/pages/nba/coaches.astro';
import MbbCoachesPage from '../src/pages/mbb/coaches.astro';
import WbbCoachesPage from '../src/pages/wbb/coaches.astro';
import { prepareBasketballCoaches, type BasketballCoachesParams } from '../src/routes/basketball/coaches';
import { SDVRequestError } from '../src/resources/sdv';
import type { CoachRow } from '../src/utils/coaches';
import { BBALL_COACH_BOARDS, BBALL_COACH_FIRST_SEASON, bballCoachBoard, bballCoachGames, bballCoachSelect, bballCoachSort, bballShortSeason, splitBballCoachRows } from '../src/utils/bballCoaches';
import { FLAGS } from '../src/utils/features';

type LeagueFixture = { season: number; seasons: CoachRow[]; careers: CoachRow[] };
const fx: { nba: LeagueFixture; wnba: LeagueFixture } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/bball-coaches-2025.json.gz', import.meta.url))).toString());
// NM-0408: the college tables as served on 2026-12-12 (sdv-db #412): the whole 2024-25 season and the first 25 careers.
const college: { mbb: LeagueFixture; wbb: LeagueFixture } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/bball-college-coaches-2025.json.gz', import.meta.url))).toString());

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    container.insertPageRoute('/404', NotFound);
});
beforeEach(() => { rows.calls = []; rows.fn = () => []; });

const astroFor = (url: string) => ({ url: new URL(url), locals: {} as App.Locals, response: { headers: new Headers() } }) as any;

describe('the board helpers', () => {
    test("an unknown or inherited board name is the default board; an unknown sort is the board's default", () => {
        expect(bballCoachBoard('toString').slug).toBe('ratings');
        expect(bballCoachBoard(null).slug).toBe('ratings');
        expect(bballCoachBoard('four-factors').slug).toBe('four-factors');
        expect(bballCoachSort(bballCoachBoard('ratings'), 'efg_pct').key).toBe('net_rtg');
        expect(bballCoachSort(bballCoachBoard('ratings'), 'def_rtg').key).toBe('def_rtg');
    });
    test('the select is every board metric with its producer rank and percentile, and the id columns per table', () => {
        const s = bballCoachSelect(false).split(',');
        for (const m of Object.values(BBALL_COACH_BOARDS).flatMap((b) => b.columns.map((c) => c.key))) expect(s).toEqual(expect.arrayContaining([m, `${m}_rank`, `${m}_pct`]));
        expect(s).toEqual(expect.arrayContaining(['season', 'team_id', 'games', 'wins', 'losses']));
        expect(bballCoachSelect(true).split(',')).toEqual(expect.arrayContaining(['teams', 'first_season', 'last_season']));
        // every column the page selects is one the API served for the fixture (no typo'd column)
        for (const k of s) expect(Object.keys(fx.nba.seasons[0])).toContain(k);
        for (const k of bballCoachSelect(true).split(',')) expect(Object.keys(fx.nba.careers[0])).toContain(k);
    });
    test("2024-25 NBA: the producer's cohort is ranked, the two short stints below the divider", () => {
        const net = bballCoachSort(bballCoachBoard('ratings'), 'net_rtg');
        const { qualified, partial } = splitBballCoachRows(fx.nba.seasons, net);
        expect(qualified).toHaveLength(25);
        expect(partial.map((r) => `${r.team} ${r.coach}`)).toEqual(['MEM Tuomas Iisalo', 'SAC Mike Brown']); // by net rating, as the cohort
        expect(partial.every((r) => r.win_pct_rank === null)).toBe(true);
        // the page's order is the producer's rank order, for a high-is-good and a low-is-good column
        expect(qualified.map((r) => r.net_rtg_rank)).toEqual(qualified.map((_, i) => i + 1));
        const drtg = splitBballCoachRows(fx.nba.seasons, bballCoachSort(bballCoachBoard('ratings'), 'def_rtg')).qualified;
        expect(drtg.map((r) => r.def_rtg_rank)).toEqual(drtg.map((_, i) => i + 1));
        expect(qualified[0]).toMatchObject({ team: 'OKC', coach: 'Mark Daigneault' });
    });
});

describe('games out of the team\'s, and shortened seasons (ACC-2026-0405)', () => {
    test("a season's cell is the games coached of the team's; a career's, with no team games, is the games alone", () => {
        const of = (coach: string) => bballCoachGames(fx.nba.seasons.find((r) => r.coach === coach)!);
        expect(['Mike Brown', 'Mitch Johnson', 'Mark Daigneault'].map(of)).toEqual(['32 of 82', '77 of 82', '82 of 82']);
        expect(bballCoachGames(fx.nba.careers[0])).toBe(String(fx.nba.careers[0].games));
        expect(bballCoachGames({ ...fx.nba.seasons[0], games: null })).toBe('—');
    });
    test('the shortened seasons, by the year each ended; none on a normal season or the careers board', () => {
        const years = (lg: 'nba' | 'wnba' | 'mbb' | 'wbb') => Array.from({ length: 30 }, (_, i) => 1998 + i).filter((y) => bballShortSeason(lg, y));
        expect([years('nba'), years('wnba'), years('mbb'), years('wbb')]).toEqual([[1999, 2012, 2020, 2021], [2020], [2020, 2021], [2020, 2021]]);
        expect(bballShortSeason('nba', null)).toBeNull();
    });
    test('the page: the cell, its heading and the note', async () => {
        const html = await render({ league: 'nba', seasons: seasonsOf('nba'), season: 2025, board: 'ratings', sort: 'net_rtg', rows: fx.nba.seasons });
        expect(html).toContain('<td class="text-center text-nowrap">32 of 82</td>');
        expect(html).toContain(`title="Games credited as head coach, of the team's games"`);
        expect(html).not.toContain('id="coach-short-season"');
        const short = await render({ league: 'nba', seasons: [2020], season: 2020, board: 'ratings', sort: 'net_rtg', rows: fx.nba.seasons });
        expect(short).toMatch(/id="coach-short-season">The 2019-20 season was suspended in March 2020/);
        const careers = await render({ league: 'nba', seasons: seasonsOf('nba'), season: null, board: 'ratings', sort: 'net_rtg', rows: fx.nba.careers });
        expect(careers).toContain('title="Games credited as head coach"');
        expect(careers).not.toMatch(/\d+ of \d+<\/td>/);
        expect(careers).not.toContain('id="coach-short-season"');
    });
});

describe('prepareBasketballCoaches', () => {
    test('no season: the careers board, one careers read with no season and a bounded limit; cached for the season window', async () => {
        rows.fn = () => fx.nba.careers;
        const A = astroFor('https://gameonpaper.com/nba/coaches');
        const r = await prepareBasketballCoaches(A, 'nba');
        expect(r).toMatchObject({ league: 'nba', season: null, board: 'ratings', sort: 'net_rtg' });
        expect(rows.calls).toEqual([['nba', 'coach_careers', { select: bballCoachSelect(true), limit: '1000' }]]);
        expect(A.locals.league).toBe('nba');
        expect(A.response.headers.get('Cache-Control')).toBeNull();
        const p = r as BasketballCoachesParams;
        expect(p.seasons[0]).toBeGreaterThanOrEqual(2027);
        expect(p.seasons[p.seasons.length - 1]).toBe(BBALL_COACH_FIRST_SEASON.nba);
    });
    test('a season: one season-filtered read of coach_seasons with a small limit; the board and sort from the query', async () => {
        rows.fn = () => fx.wnba.seasons;
        const r = await prepareBasketballCoaches(astroFor('https://gameonpaper.com/wnba/coaches?season=2025&board=four-factors&sort=tov_pct'), 'wnba');
        expect(r).toMatchObject({ league: 'wnba', season: 2025, board: 'four-factors', sort: 'tov_pct' });
        expect(rows.calls).toEqual([['wnba', 'coach_seasons', { season: '2025', select: bballCoachSelect(false), limit: '100' }]]);
    });
    test('a season the tables do not hold is the careers board, never an unfiltered season read', async () => {
        rows.fn = () => fx.nba.careers;
        const r = await prepareBasketballCoaches(astroFor('https://gameonpaper.com/nba/coaches?season=1997'), 'nba');
        expect(r).toMatchObject({ season: null });
        expect(rows.calls[0][1]).toBe('coach_careers');
    });
    test('an unpublished season retries before the next scheduled rebuild', () => {
        const ttl = publicationTTL(6 * 60 * 60);
        expect(ttl({ data: [] })).toBe(60);
        for (const sample of [college.mbb, college.wbb]) expect(ttl({ data: sample.seasons })).toBe(21600);
    });
    test('an empty season is uncached; an outage is the unavailable state, uncached', async () => {
        const A = astroFor('https://gameonpaper.com/nba/coaches?season=2027');
        expect(await prepareBasketballCoaches(A, 'nba')).toMatchObject({ season: 2027, rows: [] });
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
        rows.fn = () => { throw new SDVRequestError(503, 'coach_seasons', 'Service Unavailable'); };
        const B = astroFor('https://gameonpaper.com/nba/coaches?season=2025');
        expect(await prepareBasketballCoaches(B, 'nba')).toEqual({ unavailable: true });
        expect(B.response.headers.get('Cache-Control')).toBe('no-store');
    });
});

const render = (data: BasketballCoachesParams) => container.renderToString(BasketballCoachesRoute, { props: { data }, locals: { league: data.league, preview: true } as App.Locals });
const seasonsOf = (league: 'nba' | 'wnba') => (league === 'nba' ? [2027, 2026, 2025] : [2026, 2025]);

describe('the template', () => {
    test('preview links retain the review context without changing the canonical path', async () => {
        const page = await container.renderToString(BasketballCoachesRoute, {
            props: { data: { league: 'nba', seasons: seasonsOf('nba'), season: 2025, board: 'ratings', sort: 'net_rtg', rows: fx.nba.seasons } },
            request: new Request('https://gameonpaper.com/preview/nba/coaches?season=2025&admin_view=preview&other=ignored'),
            locals: { league: 'nba', preview: true } as App.Locals,
        });
        expect(page).toContain('href="/preview/nba/team/1610612760?season=2025&amp;admin_view=preview"');
        expect(page).toMatch(/href="\/preview\/nba\/coaches\?season=2025&amp;sort=[^"]+&amp;admin_view=preview"/);
        expect(page).toContain('rel="canonical" href="https://gameonpaper.com/nba/coaches?season=2025"');
        expect(page).toContain('href="/preview/nba/coaches?admin_view=preview">Head Coaches</a>');
        expect(page).toContain('href="/preview/nba?admin_view=preview">NBA</a>');
        const linkedTeams = [...page.matchAll(/href="\/preview\/nba\/team\/(\d+)\?season=2025&amp;admin_view=preview"/g)]
            .map(match => Number(match[1]));
        expect(linkedTeams.sort()).toEqual(fx.nba.seasons.map(row => Number(row.team_id)).sort());
        expect(page).toContain('"item":"https://gameonpaper.com/nba/coaches"');
    });

    test.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s returns to the reversed Four Factors career board in preview', async league => {
        const { season, seasons } = { ...fx, ...college }[league];
        const sort = 'board=four-factors&sort=orb_pct&dir=asc';
        const context = 'admin_view=preview&flags=coach-sort-dir%3Aon';
        const path = '/preview/' + league + '/coaches';
        const page = await container.renderToString(BasketballCoachesRoute, {
            props: { data: { league, seasons: [season], season, board: 'four-factors', sort: 'orb_pct', dir: 'asc', rows: seasons } },
            request: new Request('https://gameonpaper.com' + path + '?season=' + season + '&' + sort + '&' + context),
            locals: { league, preview: true } as App.Locals,
        });
        const html = page.replaceAll('&amp;', '&');
        expect(html).toContain('href="' + path + '?' + sort + '&' + context + '">Head Coaches</a>');
        expect(html).toContain('value="/' + league + '/coaches?' + sort + '">Career</option>');
        expect(html).toContain('aria-sort="ascending"');
        expect(html).toContain('rel="canonical" href="https://gameonpaper.com/' + league + '/coaches?season=' + season + '&board=four-factors&sort=orb_pct"');
    });

    test('the career breadcrumb keeps the chosen board and sort on a season page', async () => {
        const page = await render({ league: 'nba', seasons: seasonsOf('nba'), season: 2025,
            board: 'ratings', sort: 'off_rtg', rows: fx.nba.seasons });
        expect(page).toContain('href="/nba/coaches?sort=off_rtg">Head Coaches</a>');
    });

    test("a season board: the producer's ranks and percentile shading, pace plain, the partial rows unranked, the notice", async () => {
        const html = await render({ league: 'nba', seasons: seasonsOf('nba'), season: 2025, board: 'ratings', sort: 'net_rtg', rows: fx.nba.seasons });
        expect(html).toContain('2024-25 NBA Head Coaches: Ratings');
        expect(html).toMatch(/id="coach-coverage"[^>]*>Every regular-season game since 1996-97 counts for the head coach that day\. A coaching change this season can take a few days to show\./);
        // a muted one-line note like football's, not a warning box, and no list of the uncredited teams
        expect(html).toMatch(/<p class="[^"]*text-muted[^"]*" id="coach-coverage">[^<]*<\/p>/);
        expect(html).not.toContain('alert-warning');
        expect(html).not.toContain('Not listed');
        const body = html.slice(html.indexOf('<tbody'));
        const trs = body.split('<tr').slice(1);
        expect(trs).toHaveLength(27 + 1); // 27 rows and the divider
        // OKC first: rank 1, net shaded at the top of the ramp (net_rtg_pct 96.2), pace never shaded
        expect(trs[0]).toContain('Mark Daigneault');
        expect(trs[0]).toMatch(/<td class="text-right">1<\/td>/);
        expect(trs[0]).toMatch(/hulk-bg-level-\d">12\.7</);
        expect(trs[0]).not.toMatch(/hulk-bg-level-\d">\d+\.\d<\/td>\s*<\/tr>/); // the last cell (pace) is unshaded
        expect(trs[0]).toContain('href="/nba/team/1610612760?season=2025"');
        expect(trs[25]).toContain('coach-partial-divider');
        expect(trs[26]).toContain('Tuomas Iisalo');
        expect(trs[26]).not.toContain('hulk-bg-level');
        expect(trs[27]).toContain('Mike Brown');
        // the season select's options are canonical URLs: Career is the bare path, a season keeps nothing else at its default
        expect(html).toContain('<option value="/nba/coaches">Career</option>');
        expect(html).toContain('<option value="/nba/coaches?season=2025" selected>2024-25</option>');
        expect(html).toContain('href="/nba/coaches?season=2025&amp;sort=def_rtg"');
    });
    test("'coach-sort-dir': the other way round, the producer's ranks with their coaches; the default way is left out of the address", async () => {
        const data = { league: 'nba' as const, seasons: seasonsOf('nba'), season: 2025, board: 'ratings', sort: 'net_rtg', rows: fx.nba.seasons };
        const trs = (html: string) => html.slice(html.indexOf('<tbody')).split('<tr').slice(1);
        const off = await render(data), down = await render({ ...data, dir: 'desc' }), up = await render({ ...data, dir: 'asc' });
        expect(off).not.toContain('coach-sort-dir');
        expect(off.slice(off.indexOf('<table'), off.indexOf('</table>'))).not.toMatch(/aria-sort|dir=/); // aria-sort is also a word in the page's scripts
        expect(trs(down)).toEqual(trs(off));
        expect(down).toMatch(/aria-sort="descending" data-flag="coach-sort-dir">\s*<a [^>]*href="\/nba\/coaches\?season=2025&amp;dir=asc"/);
        expect(down).toContain('href="/nba/coaches?season=2025&amp;sort=def_rtg"');
        expect(up).toMatch(/aria-sort="ascending" data-flag="coach-sort-dir">\s*<a [^>]*href="\/nba\/coaches\?season=2025"/);
        // another column, or another board, opens its own way
        expect(up).toContain('href="/nba/coaches?season=2025&amp;sort=def_rtg"');
        expect(up).not.toMatch(/sort=\w+&amp;dir=/);
        expect(trs(up)[24]).toContain('Mark Daigneault');
        expect(trs(up)[24]).toMatch(/<td class="text-right">1<\/td>/);
        expect(trs(up).slice(0, 25)).toHaveLength(25);
        expect(trs(up)[25]).toContain('coach-partial-divider');
        expect(up).toMatch(/<link rel="canonical" href="[^"]*\/nba\/coaches\?season=2025"/);

        rows.fn = () => fx.nba.seasons;
        const prep = async (q: string, on: boolean) => {
            const A = astroFor(`https://gameonpaper.com/nba/coaches?season=2025${q}`);
            A.locals.flagOverrides = { 'coach-sort-dir': on };
            return await prepareBasketballCoaches(A, 'nba') as BasketballCoachesParams;
        };
        expect(await prep('&dir=asc', false)).not.toHaveProperty('dir');
        expect((await prep('&dir=asc', true)).dir).toBe('asc');
        expect((await prep('&dir=up', true)).dir).toBe('desc');
        expect((await prep('&sort=def_rtg', true)).dir).toBe('asc');
    });
    test('a tied producer rank prints as a tie (the WNBA 2025 win% cohort)', async () => {
        const html = await render({ league: 'wnba', seasons: seasonsOf('wnba'), season: 2025, board: 'ratings', sort: 'win_pct', rows: fx.wnba.seasons });
        expect(html).toContain('except 14 in 2004 when two Los Angeles Sparks coaches shared the job and three the league\'s game files lack.');
        expect(html).toMatch(/T-2/);
    });
    test('the careers board: teams and season spans, no team logos, careers wording', async () => {
        const html = await render({ league: 'nba', seasons: seasonsOf('nba'), season: null, board: 'four-factors', sort: 'efg_pct', rows: fx.nba.careers });
        expect(html).toContain('NBA Head Coach Careers: Four Factors');
        expect(html).toContain('<abbr title="DET, IND, DAL">3 teams</abbr>');
        expect(html).toContain('2002–2026 (24)');
        expect(html).toContain('since 1996-97 counts for the head coach that day; earlier games are not in these careers.');
        expect(html).not.toMatch(/<img[^>]*team-logo-/);
    });
    test('no rows: the empty state, no table', async () => {
        const html = await render({ league: 'nba', seasons: seasonsOf('nba'), season: 2027, board: 'ratings', sort: 'net_rtg', rows: [] });
        expect(html).toContain('No head coach data for the 2026-27 season yet');
        expect(html).not.toContain('<table');
    });
});

describe("the 'bball-coaches' flag", () => {
    test('is preview', () => expect(FLAGS['bball-coaches']).toBe('preview'));
    test('off: /nba/coaches is the site 404 with no Data API read, and the Header has no Coaches entry', async () => {
        const off = { league: 'nba', preview: true, flagOverrides: { 'bball-coaches': false } } as unknown as App.Locals;
        const r = await container.renderToResponse(NbaCoachesPage, { request: new Request('https://gameonpaper.com/nba/coaches'), locals: off });
        expect(r.status).toBe(404);
        expect(rows.calls).toHaveLength(0);
        expect(await container.renderToString(Header, { locals: off })).not.toContain('/nba/coaches');
    });
    test('on: the page renders from the read', async () => {
        rows.fn = () => fx.nba.seasons;
        const r = await container.renderToResponse(NbaCoachesPage, { request: new Request('https://gameonpaper.com/nba/coaches?season=2025'), locals: { preview: true } as App.Locals });
        expect(r.status).toBe(200);
        expect(await r.text()).toContain('Joe Mazzulla');
    });
});

describe("college (NM-0408, 'bball-college-coaches')", () => {
    test("is preview, apart from the pros' flag", () => {
        expect(FLAGS['bball-college-coaches']).toBe('preview');
        expect(BBALL_COACH_FIRST_SEASON).toMatchObject({ mbb: 2014, wbb: 2014 });
    });
    test('every column the page selects is one the API served for the college tables', () => {
        for (const lg of ['mbb', 'wbb'] as const) {
            for (const k of bballCoachSelect(false).split(',')) expect(Object.keys(college[lg].seasons[0])).toContain(k);
            for (const k of bballCoachSelect(true).split(',')) expect(Object.keys(college[lg].careers[0])).toContain(k);
        }
    });
    test('the reads: careers with the college cap, a season with the college cap, seasons from 2014', async () => {
        rows.fn = () => college.mbb.careers;
        const r = (await prepareBasketballCoaches(astroFor('https://gameonpaper.com/mbb/coaches'), 'mbb')) as BasketballCoachesParams;
        expect(rows.calls).toEqual([['mbb', 'coach_careers', { select: bballCoachSelect(true), limit: '2000' }]]);
        expect(r.seasons[r.seasons.length - 1]).toBe(2014);
        rows.calls = [];
        rows.fn = () => college.wbb.seasons;
        await prepareBasketballCoaches(astroFor('https://gameonpaper.com/wbb/coaches?season=2025'), 'wbb');
        expect(rows.calls).toEqual([['wbb', 'coach_seasons', { season: '2025', select: bballCoachSelect(false), limit: '500' }]]);
        rows.calls = [];
        const pre = await prepareBasketballCoaches(astroFor('https://gameonpaper.com/mbb/coaches?season=2013'), 'mbb');
        expect(rows.calls[0][1]).toBe('coach_careers'); // before the college tables start: the careers board
        if (!('season' in pre)) throw new Error('Expected pre-season result');
        expect(pre.season).toBeNull();
    });
    test("a whole D-I season: every row, the producer's rank 1 first, the college coverage notice", async () => {
        const html = await render({ league: 'mbb', seasons: [2026, 2025], season: 2025, board: 'ratings', sort: 'net_rtg', rows: college.mbb.seasons });
        expect(html).toContain('2024-25 MBB Head Coaches: Ratings');
        expect(html).toContain('<option value="/mbb/coaches?season=2025" selected>2024-25</option>');
        expect(html).toMatch(/id="coach-coverage"[^>]*>[^<]*most seasons that changed coach mid-way have no row: about 1% of MBB team-seasons are left out\./);
        expect(html).toContain('data-flag="bball-college-coaches"');
        expect(html).toContain("Every game, postseason included");
        expect(html).toContain('head coaches per the stats.ncaa.org roster pages');
        expect(html).toContain('<abbr title="Possessions per 40 minutes">Pace</abbr>');
        const trs = html.slice(html.indexOf('<tbody')).split('<tr').slice(1);
        // every 2024-25 row has at least half the most games (a mid-season change mostly has no row), so every row is ranked
        expect(trs).toHaveLength(362);
        expect(html).not.toContain('coach-partial-divider');
        expect(trs[0]).toContain('Jon Scheyer');
        expect(trs[0]).toMatch(/<td class="text-right">1<\/td>/);
        expect(trs[0]).toContain('/mbb/team/150');
        expect(html).toContain('<option value="/mbb/coaches">Career</option>');
    });
    test('the WBB season and the college careers board: labels, teams and spans, careers wording', async () => {
        const w = await render({ league: 'wbb', seasons: [2026, 2025], season: 2025, board: 'four-factors', sort: 'efg_pct', rows: college.wbb.seasons });
        expect(w).toContain('2024-25 WBB Head Coaches: Four Factors');
        expect(w).toContain('Geno Auriemma');
        expect(w).toContain('PBP G counts credited games');
        expect(w).toMatch(/data-phone-fold[\s\S]*id="coach-coverage"[\s\S]*<\/details>/);
        expect(w).toContain('>PBP G</abbr>');
        expect(w).toContain('<td class="text-center numeral">—</td>');
        const c = await render({ league: 'mbb', seasons: [2026, 2025, 2014], season: null, board: 'ratings', sort: 'net_rtg', rows: college.mbb.careers });
        expect(c).toContain('MBB Head Coach Careers: Ratings');
        expect(c).toContain('about 1% of MBB team-seasons are left out, so careers count only the credited games');
        const self = c.slice(c.indexOf('<tbody')).split('<tr').slice(1).find((tr) => tr.includes('Bill Self'))!;
        expect(self).toContain('Kansas');
        const bill = college.mbb.careers.find(r => r.coach === 'Bill Self')!;
        expect(Number(bill.pbp_games)).toBeLessThan(Number(bill.games));
        expect(self).toContain(`<td class="text-center numeral">${bill.pbp_games}</td>`);
        expect(self).toMatch(/2014–2026 \(\d+\)/);
        expect(c).not.toMatch(/<img[^>]*team-logo-/);
    });
    test('a team with no page that season keeps its logo and name, without an empty link; the live season says when it comes', async () => {
        // 2024-25's rows under 2018-19: the programs that joined D-I since resolve to a team but have no 2019 page
        const tbody = (html: string) => html.slice(html.indexOf('<tbody'));
        const linked = (html: string) => (tbody(html).match(/<a href="\/mbb\/team\//g) ?? []).length;
        const logos = (html: string) => (tbody(html).match(/team-logo-/g) ?? []).length;
        const y2019 = await render({ league: 'mbb', seasons: [2026, 2025, 2019], season: 2019, board: 'ratings', sort: 'net_rtg', rows: college.mbb.seasons });
        expect(linked(y2019)).toBeGreaterThan(0);
        expect(linked(y2019)).toBeLessThan(logos(y2019));
        expect(tbody(y2019)).toContain('season=2019');
        expect(tbody(y2019)).not.toMatch(/<a><img/);
        // 2013-14 is before the college team pages (2018-19): logos and names, no link to today's page
        const y2014 = await render({ league: 'mbb', seasons: [2026, 2025, 2014], season: 2014, board: 'ratings', sort: 'net_rtg', rows: college.mbb.seasons });
        expect(linked(y2014)).toBe(0);
        expect(logos(y2014)).toBe(college.mbb.seasons.length);
        const live = await render({ league: 'mbb', seasons: [2027, 2026, 2025], season: 2027, board: 'ratings', sort: 'net_rtg', rows: [] });
        expect(live).toContain('No head coach data for the 2026-27 season yet. College seasons are added once the season ends, after the NCAA tournament.');
    });
    test("off: the college pages are the site 404 with no read and no Header entry; the pros' flag does not gate them", async () => {
        const off = { league: 'mbb', preview: true, flagOverrides: { 'bball-college-coaches': false } } as unknown as App.Locals;
        const r = await container.renderToResponse(MbbCoachesPage, { request: new Request('https://gameonpaper.com/mbb/coaches'), locals: off });
        expect(r.status).toBe(404);
        expect(rows.calls).toHaveLength(0);
        expect(await container.renderToString(Header, { locals: off })).not.toContain('/mbb/coaches');
        rows.fn = () => college.wbb.seasons;
        const on = { league: 'wbb', preview: true, flagOverrides: { 'bball-coaches': false } } as unknown as App.Locals;
        const w = await container.renderToResponse(WbbCoachesPage, { request: new Request('https://gameonpaper.com/wbb/coaches?season=2025'), locals: on });
        expect(w.status).toBe(200);
        expect(await w.text()).toContain('Geno Auriemma');
    });
});

test("ACC-2026-0454: the column menu hides each column by itself ('hide-columns')", async () => {
    for (const { locked, ...data } of [{ season: 2025, sort: 'net_rtg', rows: fx.nba.seasons, locked: 'Net' }, { season: null, sort: 'off_rtg', rows: fx.nba.careers, locked: 'ORtg' }]) {
        const html = await render({ league: 'nba', seasons: seasonsOf('nba'), board: 'ratings', ...data } as BasketballCoachesParams);
        await checkEveryColumn(html, 'https://gameonpaper.com/nba/coaches', { locked: [locked] });
    }
}, 60_000);

test('a midseason coaching change shares one team game count without double credit', () => {
    const rows = fx.nba.seasons;
    const shared = rows.find(r => rows.some(s => s.team_id === r.team_id && r.coach_id !== s.coach_id))!;
    const data = rows.filter(r => r.team_id === shared.team_id);
    const check = coachBoardCheck(fx.nba.season, 500, bballCoachSelect(false));
    expect(data.length).toBeGreaterThan(1);
    expect(check({ data, count: data.length, next: null })).toBe(true);
    const altered = (fields: Record<string, unknown>) => check({ count: data.length, next: null,
        data: [{ ...shared, ...fields }, ...data.slice(1)] });
    expect(altered({ team_games: Number(shared.team_games) + 1 })).toBe(false);
    expect(altered({ games: shared.team_games, wins: Number(shared.team_games) - Number(shared.losses) })).toBe(false);
});

test('coach reads keep partial seasons and reject duplicate, truncated and misdated records', () => {
    for (const sample of [college.mbb, college.wbb, fx.nba, fx.wnba]) {
        for (const season of [sample.season, null]) {
            const data = season === null ? sample.careers : sample.seasons;
            const check = coachBoardCheck(season, 500, bballCoachSelect(season === null));
            const page = { data, count: data.length, next: null };
            expect(check(page)).toBe(true);
            expect(check({ ...page, next: 'more' })).toBe(false);
            expect(check({ ...page, count: data.length + 1 })).toBe(false);
            expect(check({ ...page, data: [...data, data[0]], count: data.length + 1 })).toBe(false);
            expect(coachBoardCheck(season, data.length, bballCoachSelect(season === null))(page)).toBe(false);
            const changed = (fields: Record<string, unknown>) => check({ ...page, count: 1, data: [{ ...data[0], ...fields }] });
            expect(changed({ pbp_games: Number(data[0].games) + 1 })).toBe(false);
            if (season) {
                expect(changed({ season: season - 1 })).toBe(false);
                expect(changed({ team: ' ' })).toBe(false);
            } else {
                expect(changed({ last_season: Number(data[0].first_season) - 1 })).toBe(false);
                expect(changed({ games: 1, wins: 1, losses: 0, pbp_games: 1, seasons: 2 })).toBe(false);
                expect(changed({ seasons: Number(data[0].last_season) - Number(data[0].first_season) + 2 })).toBe(false);
            }
        }
    }
});
