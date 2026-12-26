// The three basketball boards whose rows ship with the site (routes/basketball/savedBoards.ts), on the shipped files: the public nba_best_stretches,
// nba_college_to_pro and nba_stats_shooting releases as of December 26, 2026 (python/tools/build_bball_static_boards.py).
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { basketball } from '../src/basketball/config';
import { mainPos, nearFirst, preparePros, prepareShotDefense, prepareStretches, savedDefense, savedPros, savedStretches, schoolRows, sortDefense, STRETCH_DECADES, STRETCH_YEARS, topStretches,
    type ProsParams, type ShotDefenseParams, type StretchesParams } from '../src/routes/basketball/savedBoards';
import { teamThen } from '../src/basketball/seasonTeams';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); });
type Flag = Parameters<typeof bballOnly>[0];
const astro = (flag: Flag, search: string): any => ({ locals: { preview: true, flagOverrides: bballOnly(flag) }, url: new URL(`https://gameonpaper.com/x${search}`), response: { headers: new Headers() }, cache: { set: vi.fn() } });

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const render = async (Page: unknown, path: string, league: 'nba' | 'mbb', flag: Flag, on = true) =>
    withoutRoot(await container.renderToString(Page as any, { request: new Request(`https://gameonpaper.com${path}`), locals: { league, preview: true, flagOverrides: bballOnly(on ? flag : 'bball-daily') } as any }));
const table = (html: string, id: string) => html.slice(html.indexOf(`id="${id}"`), html.indexOf('</table>', html.indexOf(`id="${id}"`)));
const canonical = (html: string) => html.match(/<link rel="canonical" href="([^"]*)"/)![1].replace(/&(amp|#38);/g, '&');
const WRONG = /NaN|undefined|null|Infinity/;

describe('best stretches', () => {
    const prepare = async (search = '') => (await prepareStretches(astro('bball-best-stretches', search))) as StretchesParams;
    test('50 players for every length and decade, one row each, best first, ending in that decade', async () => {
        const rows = await savedStretches();
        for (const years of STRETCH_YEARS) for (const decade of [null, ...STRETCH_DECADES]) {
            const top = topStretches(rows, years, decade), what = `${years} ${decade}`;
            // the rows start in 1996-97, so a stretch of four seasons or more ends after the 1990s
            expect(top, what).toHaveLength(decade === 1990 && years > 3 ? 0 : 50);
            expect(new Set(top.map((r) => r.id)).size, what).toBe(top.length);
            expect(top.map((r) => r.rating), what).toEqual(top.map((r) => r.rating).sort((a, b) => b - a));
            for (const r of top) expect(decade === null || Math.floor(r.last / 10) * 10 === decade, `${what} ${r.name} ${r.last}`).toBe(true);
        }
    });
    test('the leaders, worked out apart from the page, and how many are too close to the first', async () => {
        const five = await prepare(), two = await prepare('?seasons=2');
        expect(five).toMatchObject({ years: 5, decade: null });
        expect(five.rows.slice(0, 4).map((r) => [r.name, r.last, Math.round(r.rating * 10) / 10])).toEqual([['LeBron James', 2010, 10.2], ['Nikola Jokić', 2026, 10.2], ['Stephen Curry', 2019, 10.2], ['Kevin Garnett', expect.any(Number), 9.6]]);
        expect(two.rows.slice(0, 2).map((r) => [r.name, r.last])).toEqual([['Kevin Garnett', 2004], ['LeBron James', 2010]]);
        expect(five.near).toBeGreaterThan(2);
        const [first] = five.rows;
        expect(nearFirst([first, { ...first, rating: first.rating - 100 }])).toBe(0);
    });
    test('?seasons and ?decade fall back; the page', async () => {
        expect(await prepare('?seasons=9&decade=1980')).toMatchObject({ years: 5, decade: null });
        expect(await prepare('?seasons=4&decade=1990')).toMatchObject({ years: 4, decade: null, decades: [2020, 2010, 2000] });
        expect(await prepare('?seasons=3&decade=1990')).toMatchObject({ years: 3, decade: 1990, decades: [2020, 2010, 2000, 1990] });
        const { default: Page } = await import('../src/pages/nba/players/stretches.astro');
        const html = await render(Page, '/nba/players/stretches?seasons=2&decade=2000', 'nba', 'bball-best-stretches'), t = table(html, 'best-stretches-table');
        expect(html).toContain('Best Two-Season Stretches, 2000s');
        expect(canonical(html)).toBe('https://gameonpaper.com/nba/players/stretches?seasons=2&decade=2000');
        expect(canonical(await render(Page, '/nba/players/stretches?seasons=5', 'nba', 'bball-best-stretches'))).toBe('https://gameonpaper.com/nba/players/stretches');
        expect(t.match(/<tr data-player=/g)).toHaveLength(50);
        expect(t).toContain('2002-04');
        expect(t).not.toMatch(WRONG);
        await expect(render(Page, '/nba/players/stretches', 'nba', 'bball-best-stretches', false)).rejects.toThrow('/404');
    });
    test('a run over the turn of the century keeps four digits', async () => {
        const { default: Page } = await import('../src/pages/nba/players/stretches.astro');
        const t = table(await render(Page, '/nba/players/stretches?seasons=2&decade=2000', 'nba', 'bball-best-stretches'), 'best-stretches-table');
        expect(t).toContain('1998-2000');
        expect(t).not.toMatch(/\b\d{4}-0\d{3}\b/);
    });
});

describe("college programs' NBA players", () => {
    const prepare = async (search = '') => (await preparePros(astro('bball-college-pros', search))) as ProsParams;
    test('every school is one the site knows, and nobody is listed twice', async () => {
        const { through, rows } = await savedPros(), { teams } = basketball('mbb');
        expect(through).toBe(2026);
        expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
        for (const school of new Set(rows.map((r) => r.school))) expect(teams.byEspnId(school) ?? teams.inSeason(school, teams.seasonsOf(school, through)?.at(-1) ?? through), String(school)).toBeTruthy();
        for (const r of rows) {
            expect(r.first <= r.last && r.last <= through && r.games > 0, r.name).toBe(true);
            expect((r.pick === null) === (r.round === null), r.name).toBe(true);
        }
    });
    test('a player with no college season in the release still goes to the school the league lists', async () => {
        const { rows } = await savedPros(), at = (name: string) => rows.find((r) => r.name === name)?.school;
        // the only "Miami" player with a season finished at Baylor, so that name is set by hand; the other names go by where most of their players finished
        expect(['Robert Hite', 'DeQuan Jones', 'Trey McKinney-Jones', 'Norchad Omier', 'Jameer Nelson', 'Jordan Miller'].map(at)).toEqual([2390, 2390, 2390, 239, 2603, 2390]);
    });
    test("a school's row adds up its players", async () => {
        const { rows } = await savedPros(), all = schoolRows(rows, 'players');
        expect(all[0]).toMatchObject({ school: 96, players: rows.filter((r) => r.school === 96).length });
        expect(all.reduce((n, s) => n + s.players, 0)).toBe(rows.length);
        for (const s of all) { expect(s.firstRound <= s.drafted && s.drafted <= s.players).toBe(true); expect(s.best.school).toBe(s.school); }
        const war = schoolRows(rows, 'war').map((s) => s.war);
        expect(war).toEqual([...war].sort((a, b) => b - a));
    });
    test('?from, ?sort and ?school; a school with nobody in those classes keeps its page', async () => {
        expect(await prepare('?from=1999&sort=x&school=1')).toMatchObject({ from: 2003, sort: 'players', school: null, players: [] });
        const duke = await prepare('?from=2015&school=150');
        expect(duke.players.every((r) => r.school === 150 && r.entered >= 2015)).toBe(true);
        const { rows } = await savedPros(), late = new Set(rows.filter((r) => r.entered >= 2020).map((r) => r.school)), gone = rows.find((r) => !late.has(r.school))!.school;
        const { default: Page } = await import('../src/pages/mbb/pros.astro');
        const html = await render(Page, `/mbb/pros?from=2020&school=${gone}`, 'mbb', 'bball-college-pros');
        expect(html).toContain('id="college-pros-empty"');
        expect(html).toMatch(new RegExp(`school=${gone}[^>]*selected`));
    });
    test('the page: 100 schools, or one with its players', async () => {
        const { default: Page } = await import('../src/pages/mbb/pros.astro');
        const t = table(await render(Page, '/mbb/pros', 'mbb', 'bball-college-pros'), 'college-pros-table');
        expect(t.match(/<tr data-school=/g)).toHaveLength(100);
        expect(t).not.toMatch(WRONG);
        const html = await render(Page, '/mbb/pros?school=96', 'mbb', 'bball-college-pros'), p = table(html, 'college-pros-players');
        expect(html).toContain('Kentucky Wildcats in the NBA');
        expect(p).toContain('Shai Gilgeous-Alexander');
        expect(p).not.toMatch(WRONG);
        await expect(render(Page, '/mbb/pros', 'mbb', 'bball-college-pros', false)).rejects.toThrow('/404');
    });
});

describe('shot defense', () => {
    const prepare = async (search = '') => (await prepareShotDefense(astro('bball-shot-defense', search))) as ShotDefenseParams;
    test('thirteen seasons; every row clears the floor and names a team of its season', async () => {
        const { seasons, floor } = await prepare();
        expect(seasons).toEqual(Array.from({ length: 13 }, (_, i) => 2014 + i));
        for (const season of seasons) {
            const rows = await savedDefense(season);
            expect(rows.length, String(season)).toBeGreaterThan(150);
            expect(new Set(rows.map((r) => r.id)).size, String(season)).toBe(rows.length);
            for (const r of rows) {
                expect(r.rim, `${season} ${r.name}`).toBeGreaterThanOrEqual(floor);
                expect(r.two, `${season} ${r.name}`).toBeGreaterThanOrEqual(r.rim);
                expect(teamThen('nba', r.team, season)?.tricode, `${season} ${r.name}`).toBe(r.tricode);
            }
        }
    });
    test('the best at the rim first; counts sort by the game, most first', async () => {
        const { rows, average } = await prepare('?season=2024');
        expect(rows.find((r) => r.name === 'Rudy Gobert')).toMatchObject({ rim: 591, rimPct: 0.494, rimDiff: -0.134 });
        expect(rows.map((r) => r.rimDiff)).toEqual(rows.map((r) => r.rimDiff).sort((a, b) => a - b));
        expect(average.rimDiff).toBeLessThan(0);
        const most = sortDefense(rows, 'three').map((r) => r.three / r.games);
        expect(most).toEqual([...most].sort((a, b) => b - a));
    });
    test('?season, ?pos and ?sort; positions go by the first one listed', async () => {
        expect(await prepare('?season=2013&pos=x&sort=x')).toMatchObject({ season: 2026, pos: null, sort: 'rimDiff' });
        const { rows, all } = await prepare('?pos=C&sort=rim');
        expect(rows.length).toBeLessThan(all.length);
        expect(rows.every((r) => mainPos(r.pos) === 'C')).toBe(true);
        expect(['G-F', 'F-G', 'C-F', 'F-C', 'G'].map(mainPos)).toEqual(['G', 'F', 'C', 'F', 'G']);
    });
    test('the page: shaded differences, a league row, and no percentage on threes', async () => {
        const { default: Page } = await import('../src/pages/nba/players/shot-defense.astro');
        const html = await render(Page, '/nba/players/shot-defense?season=2024', 'nba', 'bball-shot-defense'), t = table(html, 'shot-defense-table');
        expect(canonical(html)).toBe('https://gameonpaper.com/nba/players/shot-defense?season=2024');
        expect(canonical(await render(Page, '/nba/players/shot-defense?season=2026&pos=C', 'nba', 'bball-shot-defense'))).toBe('https://gameonpaper.com/nba/players/shot-defense');
        expect(t).toContain('>-13.4<');
        expect(t).toContain('hulk-bg-level-');
        expect(t).toMatch(/<tfoot>[\s\S]*League/);
        expect(t).not.toContain('3P%');
        expect(t).not.toMatch(WRONG);
        expect(html).toMatch(/shooters made 1\.7 points less at the rim than usual/);
        await expect(render(Page, '/nba/players/shot-defense', 'nba', 'bball-shot-defense', false)).rejects.toThrow('/404');
    });
});
