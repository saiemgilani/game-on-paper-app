// Timeout habits ('bball-timeout-habits', ACC-2026-0538) on the shipped files: the public nba_timeout_habits release of December 26, 2026
// (python/tools/build_nba_timeout_habits.py).
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { teamThen } from '../src/basketball/seasonTeams';
import { FEW_GAMES, prepareTimeoutHabits, sortHabits, timeoutHabits, type TimeoutHabitsParams } from '../src/routes/basketball/timeoutHabits';
import coachFile from '../src/static/nba-timeout-habits-coaches.json';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); });
const on = () => ({ preview: true, flagOverrides: bballOnly('bball-timeout-habits') });
const astro = (search = ''): any => ({ locals: on(), url: new URL(`https://gameonpaper.com/nba/teams/timeouts${search}`), response: { headers: new Headers() }, cache: { set: vi.fn() } });
const prepare = async (search = '') => (await prepareTimeoutHabits(astro(search))) as TimeoutHabitsParams;

describe('the saved rows', () => {
    test('every team of every season since 1996-97 is one the site knows under that abbreviation', async () => {
        const teams = await timeoutHabits('teams');
        expect([...teams.keys()]).toEqual(Array.from({ length: 30 }, (_, i) => 1997 + i));
        for (const [season, rows] of teams) {
            expect(rows, String(season)).toHaveLength(season < 2005 ? 29 : 30);
            for (const r of rows) expect(teamThen('nba', r.team, season)?.tricode, `${season} ${r.tricode}`).toBe(r.tricode);
        }
    });
    test("a season's coaches add up to its teams' games, and the timeouts left start in 2017-18", async () => {
        const teams = await timeoutHabits('teams'), coaches = await timeoutHabits('coaches');
        for (const [season, rows] of teams) {
            const games = new Map<number, number>();
            for (const c of coaches.get(season)!) games.set(c.team, (games.get(c.team) ?? 0) + c.games);
            for (const r of rows) expect(games.get(r.team), `${season} ${r.tricode}`).toBe(r.games);
            for (const r of [...rows, ...coaches.get(season)!]) {
                for (const h of ['perGame', 'first', 'early', 'down5', 'run'] as const) expect(r[h], `${season} ${r.tricode} ${h}`).toBeTypeOf('number');
                expect([r.left === null, r.short === null], `${season} ${r.tricode}`).toEqual([season < 2018, season < 2018]);
            }
        }
        expect(coachFile.license).toContain('CC BY-SA 4.0');
    });
    test('a coach of a few games is listed under the rest, whatever the sort; the first timeout sorts earliest first', async () => {
        const rows = (await timeoutHabits('coaches')).get(2026)!;
        for (const sort of ['perGame', 'first', 'short'] as const) expect(sortHabits(rows, sort).slice(-2).map((r) => r.games).sort((a, b) => a - b), sort).toEqual([1, 12]);
        const first = sortHabits(rows, 'first').filter((r) => r.games >= FEW_GAMES).map((r) => r.first!);
        expect(first).toEqual([...first].sort((a, b) => a - b));
    });
});

describe('the page', () => {
    test('?season, ?view and ?sort, each falling back to its default', async () => {
        expect(await prepare()).toMatchObject({ view: 'teams', season: 2026, sort: 'perGame' });
        expect(await prepare('?season=1996&view=x&sort=x')).toMatchObject({ view: 'teams', season: 2026, sort: 'perGame' });
        const old = await prepare('?season=2002&view=coaches&sort=left');
        expect(old).toMatchObject({ view: 'coaches', season: 2002, sort: 'perGame', habits: ['perGame', 'first', 'early', 'down5', 'run'] });
        // 2025-26, worked out apart from the page
        const { average } = await prepare('?view=coaches');
        expect([average.perGame, average.first, average.early, average.run, average.left].map((v) => Number(v!.toFixed(2)))).toEqual([5.32, 7.57, 0.25, 2.28, 2.28]);
    });
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const page = async (query = '', flags: Record<string, boolean> = bballOnly('bball-timeout-habits')) => {
        const { default: Page } = await import('../src/pages/nba/teams/timeouts.astro');
        return withoutRoot(await container.renderToString(Page as any, { request: new Request(`https://gameonpaper.com/nba/teams/timeouts${query}`), locals: { league: 'nba', preview: true, flagOverrides: flags } as any }));
    };
    const table = (html: string) => html.slice(html.indexOf('id="timeout-habits-table"'), html.indexOf('</table>'));
    test('teams: 30 rows with links, no rank and no shading', async () => {
        const html = await page('?season=2026'), t = table(html);
        expect(t.match(/<tr data-team=/g)).toHaveLength(30);
        expect(t).toContain('/nba/team/1610612737');
        expect(t).toContain('Atlanta Hawks');
        expect(t).not.toMatch(/NaN|undefined|null|n\/a|ramp|bg-/);
        expect(html).not.toContain('Wikipedia');
    });
    test('coaches: interim marks, the credit and its license', async () => {
        const html = await page('?season=2026&view=coaches'), t = table(html);
        expect(t).toContain('James Borrego*');
        expect(t).toContain('Willie Green<');
        expect(html).toContain('* Interim coach.');
        expect(html).toContain('https://creativecommons.org/licenses/by-sa/4.0/');
        expect(t).not.toMatch(/NaN|undefined|null|n\/a/);
    });
    test('1996-97 comes before the team pages, so its names are plain; it has no timeouts-left columns', async () => {
        const html = await page('?season=1997'), t = table(html);
        expect(t).toContain('Seattle SuperSonics');
        expect(t).not.toContain('/nba/team/');
        expect(t).not.toContain('Left at 3:00');
        expect(html).toContain('Timeouts left are known from 2017-18 on.');
    });
    test('off: the 404', async () => {
        await expect(page('', bballOnly('bball-daily'))).rejects.toThrow('/404');
    });
});
