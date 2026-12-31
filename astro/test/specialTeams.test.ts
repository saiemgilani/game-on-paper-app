import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { setupLeaderTable } from '../src/utils/sortableLeaders';
import { checkEveryColumn } from './helpers/columnPicker';
import { specialTeamsQuery } from '../src/resources/specialTeams';
import { loadCoachAllSeasons } from '../src/routes/leaderboards';
import { loadSpecialTeams, loadTeamLeaders } from '../src/routes/teamLeaders';
import { formatSpecial, isPlayer, listedSpecial, parseSpecial, SPECIAL_BOARDS, specialGaps, specialPath, type SpecialRow } from '../src/utils/specialTeams';

// 'special-teams-leaders' and 'coach-all-time' (ACC-2026-0450). Rows are the live Data API's (fixtures/leaders-more.json, 2026-12-22).
const fx = JSON.parse(readFileSync(new URL('./fixtures/leaders-more.json', import.meta.url)).toString());
const params = (s: string) => new URLSearchParams(s);
const kicking = (key: string) => SPECIAL_BOARDS.kicking.stats.find((s) => s.key === key)!;
// when `stamp` is set, the Data API answers one row under that ingest, which `held` says is still the live one after the read
const sdv = vi.hoisted(() => ({ stamp: undefined as string | undefined, held: true }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), sdvIngestStamp: async () => sdv.stamp }));
vi.mock('../src/resources/sdv/transport', async (orig) => {
    const real = await orig<typeof import('../src/resources/sdv/transport')>();
    return { ...real, requestTable: async (table: string, opts: any) => {
        if (sdv.stamp === undefined) return real.requestTable(table, opts);
        opts.pin.held = sdv.held;
        return { data: [{ season: 2025, player_id: '1', player_name: 'A B', pos_team: 'X', fg_made: 9, fg_attempts: 9 }] };
    } };
});
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const body = (html: string) => html.split(/<tbody[^>]*>/)[1].split('</tbody>')[0].split('<tr').slice(1);
const cellsMatchHead = (html: string, row: string) => expect(row.match(/<td/g)!.length).toBe(html.match(/<thead[^>]*>[\s\S]*?<\/thead>/)![0].match(/<th[ >]/g)!.length);

describe('special teams controls and read', () => {
    test('a URL round-trips, and anything the menus do not list falls back', () => {
        for (const url of ['/leaders/special-teams', '/leaders/special-teams?view=punting&season=2025&sort=punt_epa', '/leaders/special-teams?view=kick-returns']) {
            expect(specialPath('cfb', parseSpecial(new URL(url, 'https://x.y').searchParams, 'cfb'))).toBe(url);
        }
        expect(parseSpecial(params('view=constructor&sort=player_id&season=2003'), 'cfb')).toEqual({ board: 'kicking', sort: 'fg_made', season: null });
        // a stat of another board is not this one's
        expect(parseSpecial(params('view=punting&sort=fg_made'), 'nfl').sort).toBe('punt_net_avg');
        expect(parseSpecial(params('season=2003'), 'nfl').season).toBe(2003);
    });

    test('a rate needs its count; a total needs one try', () => {
        const q = (s: string) => specialTeamsQuery('cfb', parseSpecial(params(s), 'cfb'));
        expect(q('sort=fg_pct').get('fg_attempts__gte')).toBe('10');
        expect(q('').get('fg_attempts__gte')).toBe('1');
        expect(q('').get('season__gte')).toBe('2004');
        expect(q('view=punt-returns&sort=punt_return_avg').get('punt_returns__gte')).toBe('10');
        expect(q('season=2025').get('season')).toBe('2025');
        expect(q('season=2025').has('season__gte')).toBe(false);
    });

    test('the 109-yard field goal is neither ranked nor shown', () => {
        expect(specialTeamsQuery('cfb', parseSpecial(params('sort=fg_long'), 'cfb')).get('fg_long__lte')).toBe('70');
        const [bad] = fx.cfb_long_error as SpecialRow[];
        expect(bad.fg_long).toBe(109);
        expect(formatSpecial('cfb', bad, kicking('fg_long'))).toBe('-');
        expect(formatSpecial('cfb', bad, kicking('fg_made'))).toBe('7');
        expect(formatSpecial('cfb', fx.cfb_kicking[0], kicking('fg_long'))).toBe('59');
    });

    test("the NFL's unrecorded extra points are a dash, not zero", () => {
        const [row] = fx.nfl_2004 as SpecialRow[];
        expect(row.xp_made).toBe(0);
        expect(formatSpecial('nfl', row, kicking('xp_made'))).toBe('-');
        expect(formatSpecial('nfl', { ...row, season: 2005 }, kicking('xp_made'))).toBe('0');
    });

    test('a team credited with its own returns is not a player, and ties go to the most tries', () => {
        const row = (player_id: string | null, player_name: string, punt_returns: number, pos_team = 'Missouri Tigers'): SpecialRow => ({ season: 2004, player_id, player_name, pos_team, pos_team_id: 142, games: 9, punt_returns, punt_return_yards: 50 });
        const rows = [row(null, 'Tigers.', 55), row('1', 'A', 3), row(null, 'Real Player', 9), row('2', 'B Jr.', 5)];
        expect(listedSpecial(rows, { board: 'punt-returns', sort: 'punt_return_yards', season: null }).map((r) => r.player_name)).toEqual(['Real Player', 'B Jr.', 'A']);
        const many = Array.from({ length: 300 }, (_, i) => ({ ...row(String(i), 'P', i), xp_pct: 1, xp_attempts: i }));
        const top = listedSpecial(many, { board: 'kicking', sort: 'xp_pct', season: null });
        expect(top).toHaveLength(100);
        expect(top[0].xp_attempts).toBe(299);
        expect(specialTeamsQuery('cfb', parseSpecial(params('sort=xp_pct'), 'cfb')).get('select')).toContain('xp_attempts');
    });

    test('the feed credits teams and fragments, and none of them is a player', () => {
        const is = (player_name: string, pos_team: string, player_id: string | null = null) => isPlayer({ player_name, pos_team, player_id } as SpecialRow);
        for (const [name, team] of [['Tar Heels', 'North Carolina Tar Heels'], ['Golden Bears.', 'California Golden Bears'], ['Orangemen.', 'Syracuse Orange'], ['Panthers', 'Carolina Panthers'], ['no', 'X'], ['(Punt', 'X'], ['Team', 'X']]) expect(is(name, team), name).toBe(false);
        expect(is('TEAM', 'X', '123')).toBe(false);
        for (const name of ['G.Gano', 'Willie Reid', 'AJ Trapasso', 'Johnnie Lee Higgins (UTEP']) expect(is(name, 'UTEP Miners'), name).toBe(true);
        expect(is('Taylor', 'X', '9')).toBe(true);
    });

    test('the read goes past the cut, so a tie at it can be broken', () => {
        const q = specialTeamsQuery('cfb', parseSpecial(params('sort=xp_pct'), 'cfb'));
        expect(Number(q.get('limit'))).toBeGreaterThan(1139);
        expect(q.get('order')).toBe('-xp_pct');
    });

    test('punting starts in 2005, when the NFL has distances and the college names are whole', () => {
        for (const league of ['cfb', 'nfl'] as const) {
            expect(parseSpecial(params('view=punting&season=2004'), league).season).toBeNull();
            expect(specialTeamsQuery(league, parseSpecial(params('view=punting'), league)).get('season__gte')).toBe('2005');
            expect(parseSpecial(params('season=2004'), league).season).toBe(2004);
        }
    });

    test('a failed read of either board is null and never cached', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const load of [loadSpecialTeams, loadTeamLeaders]) {
            const headers = new Headers(); const set = vi.fn();
            const r = await load({ url: new URL('https://gameonpaper.com/leaders/x'), locals: {}, response: { headers }, cache: { set } } as any, 'cfb');
            expect(r.rows).toBeNull();
            expect(headers.get('Cache-Control')).toBe('no-store');
            expect(set).toHaveBeenCalledWith(false);
        }
        vi.unstubAllGlobals();
    });

    test('rows an ingest overtook are shown without a stamp and not cached', async () => {
        const load = async (after: string) => {
            sdv.stamp = '2026-12-22T10:00:00Z'; sdv.held = after === sdv.stamp;
            const headers = new Headers(); const set = vi.fn();
            const r = await loadSpecialTeams({ url: new URL('https://gameonpaper.com/leaders/special-teams'), locals: {}, response: { headers }, cache: { set } } as any, 'cfb');
            sdv.stamp = undefined;
            return { rows: r.rows?.length, stamped: r.stamp !== null, noStore: headers.get('Cache-Control'), cached: set.mock.calls[0][0] !== false };
        };
        expect(await load('2026-12-22T10:00:00Z')).toEqual({ rows: 1, stamped: true, noStore: null, cached: true });
        expect(await load('2026-12-22T10:05:00Z')).toEqual({ rows: 1, stamped: false, noStore: 'no-store', cached: false });
    });

    test('each board says what its seasons miss', () => {
        const gaps = (s: string, lg: 'cfb' | 'nfl' = 'cfb') => specialGaps(lg, parseSpecial(params(s), lg));
        expect(gaps('view=kick-returns&season=2023')).toBe('About half of the 2023 returns are missing.');
        expect(gaps('view=punting&season=2023')).toBeNull();
        expect(gaps('season=2025')).toBeNull();
        expect(gaps('view=kick-returns&season=2010')).toMatch(/run short in 2009 to 2013/);
        expect(gaps('view=kick-returns&season=2015')).toBeNull();
        expect(gaps('view=punt-returns&season=2004')).toMatch(/2004 punt returns name no player/);
        expect(gaps('view=punt-returns')).toMatch(/before 2008.*through 2011.*2023/);
        expect(gaps('', 'nfl')).toBe('Extra points start in 2005.');
        expect(gaps('season=2010', 'nfl')).toBeNull();
    });
});

describe('special teams render', () => {
    async function render(props: Record<string, unknown>, league: 'cfb' | 'nfl' = 'cfb', locals: Record<string, unknown> = {}) {
        const { default: Page } = await import('../src/components/leaderboards/SpecialTeamsPage.astro');
        return container.renderToString(Page, {
            props: { view: { board: 'kicking', sort: 'fg_made', season: null }, stamp: null, ...props },
            request: new Request('https://gameonpaper.com/leaders/special-teams'), locals: { league, preview: true, ...locals } as App.Locals,
        });
    }

    test('ties share a rank, teams go by school, and the head matches the cells', async () => {
        const html = await render({ rows: fx.cfb_kicking });
        const rows = body(html);
        expect(rows.map((r) => r.match(/numeral text-nowrap"[^>]*>\s*([T\d-]+)/)?.[1])).toEqual(['T-1', 'T-1', 'T-3', 'T-3', 'T-3']);
        expect(rows[0]).toContain('Nolan Hauser');
        expect(rows[0]).toMatch(/>Clemson<\/span>/);
        expect(rows[0]).toContain('aria-label="Clemson"');
        expect(rows[0]).not.toContain('Clemson Tigers');
        expect(rows[0]).toContain('/year/2026/team/228');
        cellsMatchHead(html, rows[0]);
        expect(html).toContain('data-flag="special-teams-leaders"');
    }, 60_000);

    test('a reader without Plus gets five rows of the all-time board and the Plus card', async () => {
        const rows = Array.from({ length: 20 }, (_, i) => ({ ...fx.cfb_kicking[0], player_name: `Kicker ${i}`, pos_team_id: 9000 + i, fg_made: 30 - i }));
        const html = await render({ rows }, 'cfb', { plusTeaser: true, flagOverrides: { 'gop-plus': true, 'special-teams-leaders': true } });
        expect(body(html)).toHaveLength(5);
        expect(html).not.toContain('Kicker 5');
        // the logo rules of the rows shown, and of no other
        expect(html).toContain('9004');
        expect(html).not.toContain('9005');
        expect(html).toContain('id="plus-teaser"');
        expect(html).toContain('"isAccessibleForFree":false');
        // under the free seasons, where it leads them before Plus opens
        expect(html).toMatch(/>\d{4}<\/option>\s*<option[^>]*>All-Time \(Plus\)<\/option>\s*<\/select>/);
        expect(await render({ rows })).toMatch(/<select data-leader-view="season"[^>]*>\s*<option[^>]*>All-Time</);
        expect(body(await render({ rows }))).toHaveLength(20);
    }, 60_000);

    test('a reader can combine a team and player in either order, even after a pasted or shared search', async () => {
        const url = 'https://gameonpaper.com/leaders/special-teams?q=Clemson+Hauser';
        const { window } = new JSDOM(await render({ rows: fx.cfb_kicking }), { url });
        const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
        setupLeaderTable(root);
        const input = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        const shown = () => Array.from(root.querySelectorAll('tbody tr:not([hidden]) [data-player]'), cell => cell.textContent.trim());
        expect(shown()).toEqual(['Nolan Hauser']);
        for (const [query, matches] of [['Josh    Lambert', ['Josh Lambert']], ['Hauser Nolan', ['Nolan Hauser']],
            ['Virginia Josh', ['Josh Lambert']], ['Clemson Lambert', []], ['...', []]] as const) {
            input.value = query;
            input.dispatchEvent(new window.Event('input'));
            expect(shown()).toEqual(matches);
            expect(new URL(window.location.href).searchParams.get('q')).toBe(query);
        }
        window.close();
    });

    test('initials remain searchable when a user omits or spaces the period', async () => {
        for (const q of ['A Vinatieri', 'AVinatieri', 'A. Vinatieri']) {
            const url = 'https://gameonpaper.com/nfl/leaders/special-teams?q=' + encodeURIComponent(q);
            const { window } = new JSDOM(await render({ rows: fx.nfl_2004 }, 'nfl'), { url });
            const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
            setupLeaderTable(root);
            expect(root.querySelectorAll('tbody tr:not([hidden])')).toHaveLength(1);
            window.close();
        }
    });

    test('a blocked browser history write does not break table controls or focus', async () => {
        const url = 'https://gameonpaper.com/leaders/special-teams?lsort=unknown&q=Hauser';
        const { window } = new JSDOM(await render({ rows: fx.cfb_kicking }), { url });
        const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
        window.history.replaceState = () => { throw new window.DOMException('throttled', 'SecurityError'); };
        setupLeaderTable(root);
        expect(root.querySelector('[data-leader-status]')?.textContent).toContain('Address bar');
        root.querySelector<HTMLButtonElement>('[data-clear-leaders]')!.click();
        expect(root.querySelectorAll('tbody tr:not([hidden])')).toHaveLength(fx.cfb_kicking.length);
        expect(window.document.activeElement).toBe(root.querySelector('[data-leader-search]'));
        window.close();
    });

    test('local sorting preserves the qualifying players, the rank metric, and ties', async () => {
        const url = 'https://gameonpaper.com/leaders/special-teams?sort=fg_made';
        const { window } = new JSDOM(await render({ rows: fx.cfb_kicking }), { url });
        const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
        setupLeaderTable(root);
        const sort = (key: string) => root.querySelector<HTMLButtonElement>('[data-order="' + key + '"] button')!.click();
        const column = (index: number) => Array.from(root.querySelectorAll('tbody tr'), row => row.children[index].textContent.trim());
        const players = column(2);
        sort('player');
        expect(column(2)).toEqual(players.toSorted());
        sort('rank');
        expect(column(2)).toEqual(players);
        expect(column(0)).toEqual(['T-1', 'T-1', 'T-3', 'T-3', 'T-3']);
        sort('rank');
        expect(column(0)).toEqual(['T-3', 'T-3', 'T-3', 'T-1', 'T-1']);
        sort('fg_pct');
        expect(column(2)).toEqual((fx.cfb_kicking as SpecialRow[]).toSorted((a, b) => Number(b.fg_pct) - Number(a.fg_pct)).map(r => r.player_name));
        expect(root.querySelectorAll('[aria-sort]')).toHaveLength(1);
        const params = new URL(window.location.href).searchParams;
        expect(params.get('sort')).toBe('fg_made');
        expect(params.get('lsort')).toBe('fg_pct');
        expect(window.document.querySelector('[aria-label="Rank by"] option[value="/leaders/special-teams?sort=fg_pct"]')).not.toBeNull();
        const input = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        for (const q of ['hauser', 'clemson']) {
            input.value = q;
            input.dispatchEvent(new window.Event('input'));
            expect(root.querySelectorAll('tbody tr:not([hidden])')).toHaveLength(1);
        }
        window.close();
    });

    test('suppressed historical stats never sort as recorded zero or an outlier', async () => {
        for (const league of ['cfb', 'nfl'] as const) {
            const rows = league === 'cfb' ? fx.cfb_long_error : fx.nfl_2004;
            const { window } = new JSDOM(await render({ rows }, league));
            const table = window.document.querySelector<HTMLTableElement>('#special-teams-leaders')!;
            const key = league === 'cfb' ? 'fg_long' : 'xp_made';
            const index = table.querySelector<HTMLTableCellElement>('[data-order="' + key + '"]')!.cellIndex;
            const cell = table.tBodies[0].rows[0].cells[index];
            expect(cell.textContent).toBe('-');
            expect(cell.dataset.value).toBeUndefined();
            window.close();
        }
    });

    test('a kicker without an id is listed without a link', async () => {
        const [row] = body(await render({ rows: fx.cfb_no_id }));
        expect(row).toContain('Chris Nendick');
        expect(row).not.toContain('/players/');
    }, 60_000);

    test('a failed read says so, and an empty one is not a failure', async () => {
        expect(await render({ rows: null })).toContain('id="special-teams-unavailable"');
        const empty = await render({ rows: [] }, 'nfl');
        expect(empty).toContain('id="special-teams-empty"');
        expect(empty).not.toContain('special-teams-unavailable');
    }, 60_000);

    test('off, both pages ask for the 404 (the container has none, so the rewrite throws)', async () => {
        for (const { default: page } of [await import('../src/pages/leaders/special-teams.astro'), await import('../src/pages/nfl/leaders/special-teams.astro')]) {
            await expect(container.renderToString(page, { locals: { league: 'cfb' } as App.Locals, request: new Request('https://gameonpaper.com/leaders/special-teams') })).rejects.toThrow(/route \/404/);
        }
    }, 60_000);
});

describe('all-time coach seasons', () => {
    afterEach(() => vi.unstubAllGlobals());
    const table = async (props: Record<string, unknown>) => {
        const { default: Table } = await import('../src/components/leaderboards/CoachLeaderboardTable.astro');
        return container.renderToString(Table, { props: { board: 'splits', metric: 'epa_per_pass', rows: fx.cfb_coach_seasons, ...props }, locals: { league: 'cfb', preview: true } as App.Locals });
    };
    // the fixture's select has no counts, so give each row its real order of magnitude: Army and Air Force threw under 200 passes
    const withCounts = fx.cfb_coach_seasons.map((r: { coach: string; plays: number }) => ({ ...r, rushes: 400, passes: /Monken|Calhoun|Lewis|Lester/.test(r.coach) ? 120 : 420 }));

    test('one row per coach-season with its season, the option offenses and partial seasons left out', async () => {
        const html = await table({ rows: withCounts, allTime: true });
        const rows = body(html);
        expect(rows.map((r) => r.match(/<strong>([^<]+)</)![1])).toEqual(['Lincoln Riley', 'Lincoln Riley']);
        expect(rows[0]).toMatch(/>2018</);
        expect(rows[0]).toContain('/year/2018/team/201');
        cellsMatchHead(html, rows[0]);
        expect(html).toContain('?view=seasons&amp;sort=epa_per_rush');
        expect(html).not.toContain('coach-partial');
    }, 60_000);

    test('ties at the cut go to the most plays, and Total WP Left has no all-time ranking', async () => {
        const rows = Array.from({ length: 150 }, (_, i) => ({ season: 2020, coach: `C${i}`, pos_team: 'X', pos_team_id: 5, games: 10, plays: 400 + i, epa_per_pass: 0.1, passes: 300, rushes: 300, fourth_wp_left: 1, fourth_decisions: 20 }));
        const html = await table({ rows, allTime: true });
        expect(body(html)).toHaveLength(100);
        expect(body(html)[0]).toContain('C149');
        const fourth = await table({ rows, allTime: true, board: 'fourth-downs', metric: 'fourth_wp_left' });
        expect(fourth).not.toContain('Total WP Left');
        expect(await table({ rows, season: 2020, board: 'fourth-downs', metric: 'fourth_wp_left' })).toContain('Total WP Left');
    }, 60_000);

    test('the page: canonical and copy of the view, the failed read, and no trace of it with the flag off', async () => {
        const { default: Page } = await import('../src/components/leaderboards/CoachLeaderboardPage.astro');
        const page = (props: Record<string, unknown>, locals: Record<string, unknown> = { preview: true }) => container.renderToString(Page, {
            props: { board: 'splits', metric: 'epa_per_pass', ...props }, request: new Request('https://gameonpaper.com/coaches/splits'), locals: { league: 'cfb', ...locals } as App.Locals });
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [], count: 0, next: null })));
        const html = await page({ allSeasons: withCounts });
        expect(html).toMatch(/<link rel="canonical" href="[^"]*\/coaches\/splits\?view=seasons"/);
        expect(html).toContain('A season needs at least 300 plays and 200 passes.');
        expect(html).toContain('value="/coaches/situations"'); // it has no all-time view to go to
        expect(html).toContain('value="/coaches/pace?view=seasons"');
        const failed = await page({ allSeasons: null });
        expect(failed).toContain('id="coach-seasons-unavailable"');
        expect(failed).not.toContain('coach-empty');
        expect(await page({ board: 'pace', metric: '' })).toContain('data-flag="coach-all-time"');
        expect(await page({ board: 'situations', metric: '' })).not.toContain('view=seasons');
        expect(await page({ board: 'pace', metric: '' }, {})).not.toContain('view=seasons');
    }, 60_000);

    test("'coach-sort-dir' on the All-Time view: turned round it lists the other end, and says so", async () => {
        const { default: Page } = await import('../src/components/leaderboards/CoachLeaderboardPage.astro');
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [], count: 0, next: null })));
        const rows = Array.from({ length: 150 }, (_, i) => ({ season: 2020, coach: `Coach ${i}.`, pos_team: 'X', pos_team_id: 5, games: 10, plays: 400, epa_per_pass: 1 - i / 100, passes: 300, rushes: 300 }));
        const page = (dir?: string) => container.renderToString(Page, { props: { board: 'splits', metric: 'epa_per_pass', allSeasons: rows, dir }, request: new Request('https://gameonpaper.com/coaches/splits?view=seasons'), locals: { league: 'cfb', preview: true } as App.Locals });
        const top = await page(), low = await page('asc');
        expect(top).toMatch(/season since \d{4}, best first/);
        expect(top).toContain('Coach 0.'); expect(top).not.toContain('Coach 149.');
        expect(top).toContain('href="?view=seasons&amp;sort=epa_per_pass&amp;dir=asc"');
        expect(low).toMatch(/season since \d{4}, lowest first/);
        expect(low).toContain('Coach 149.'); expect(low).not.toContain('Coach 0.');
        expect(body(low)[0]).toMatch(/>150</);
        expect(low).toMatch(/<link rel="canonical" href="[^"]*\/coaches\/splits\?view=seasons"/);
    }, 60_000);

    test('the list goes on past its first hundred: pages keep the order, a new sort starts over', async () => {
        const { default: Page } = await import('../src/components/leaderboards/CoachLeaderboardPage.astro');
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [], count: 0, next: null })));
        const rows = Array.from({ length: 250 }, (_, i) => ({ season: 2020, coach: `Coach ${i}.`, pos_team: 'X', pos_team_id: 5, games: 10, plays: 400, epa_per_pass: 1 - i / 100, passes: 300, rushes: 300 }));
        const page = (props: Record<string, unknown>) => container.renderToString(Page, { props: { board: 'splits', metric: 'epa_per_pass', allSeasons: rows, ...props }, request: new Request('https://gameonpaper.com/coaches/splits?view=seasons'), locals: { league: 'cfb', preview: true } as App.Locals });
        const first = await page({}), second = await page({ page: '2', dir: 'asc' }), last = await page({ page: '99' });
        expect(first).toContain('1 to 100 of 250');
        expect(first).not.toContain('id="coach-previous"');
        expect(first).toMatch(/id="coach-next" href="\?view=seasons&amp;sort=epa_per_pass&amp;dir=desc&amp;page=2"/);
        expect(body(second)).toHaveLength(100);
        expect(body(second)[0]).toMatch(/>150</); // worst first, so the second page starts at the 150th best
        expect(second).toMatch(/id="coach-previous" href="\?view=seasons&amp;sort=epa_per_pass&amp;dir=asc"/);
        // the board's own order has pages of its own; another order points back at the board
        expect(await page({ page: '2' })).toMatch(/<link rel="canonical" href="[^"]*\/coaches\/splits\?view=seasons&(amp;)?page=2"/);
        expect(second).toMatch(/<link rel="canonical" href="[^"]*\/coaches\/splits\?view=seasons"/);
        expect(second).not.toMatch(/sort=epa_per_rush[^"]*page=/);
        // past the end is the last page
        expect(last).toContain('201 to 250 of 250');
        expect(body(last)).toHaveLength(50);
        expect(last).not.toContain('id="coach-next"');
        for (const bad of ['0', '-1', 'x', '1.5', '']) expect(await page({ page: bad }), bad).toContain('1 to 100 of 250');
        expect(await page({ page: '2', allSeasons: rows.slice(0, 100) })).not.toContain('Pages of seasons');
    }, 60_000);

    test('a reader without Plus gets five seasons and the Plus card; the careers are the card alone', async () => {
        const { default: Page } = await import('../src/components/leaderboards/CoachLeaderboardPage.astro');
        vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [], count: 0, next: null })));
        const rows = Array.from({ length: 20 }, (_, i) => ({ season: 2020, coach: `Coach ${i}`, pos_team: 'X', pos_team_id: 5, games: 10, plays: 400, epa_per_pass: 1 - i / 100, passes: 300, rushes: 300 }));
        const page = (props: Record<string, unknown>) => container.renderToString(Page, { props: { board: 'splits', metric: 'epa_per_pass', ...props }, request: new Request('https://gameonpaper.com/coaches/splits?view=seasons'),
            locals: { league: 'cfb', plusTeaser: true, flagOverrides: { 'gop-plus': true, 'coach-all-time': true } } as unknown as App.Locals });
        const html = await page({ allSeasons: rows });
        expect(body(html)).toHaveLength(5);
        expect(html).not.toContain('Coach 5');
        expect(html).toContain('See the other 15 seasons');
        expect(html).toContain('id="plus-teaser"');
        expect(html).toContain('"isAccessibleForFree":false');
        expect(html).toMatch(/>All-Time \(Plus\)</);
        // five seasons with a value are the whole board, however many others qualify without one
        const five = await page({ allSeasons: rows.map((r, i) => ({ ...r, epa_per_pass: i < 5 ? r.epa_per_pass : null })) });
        expect(body(five)).toHaveLength(5);
        expect(five).not.toContain('id="plus-teaser"');
        const careers = await page({});
        expect(careers).toContain('id="plus-teaser"');
        expect(careers).not.toContain('<thead');
    }, 60_000);

    test('without the view the board keeps its divider and has no Season column', async () => {
        const html = await table({ rows: withCounts, season: 2018 });
        expect(html).toContain('coach-partial-divider');
        expect(html).not.toMatch(/<th[^>]*>Season<\/th>/);
    }, 60_000);

    const astro = (url: string, locals: Record<string, unknown>) => {
        const headers = new Headers();
        return { url: new URL(url, 'https://gameonpaper.com'), locals, response: { headers }, headers } as any;
    };
    test('the view needs the flag and the parameter; neither reads a thing without the other', async () => {
        const read = vi.fn(async () => { throw new Error('down'); });
        vi.stubGlobal('fetch', read);
        expect(await loadCoachAllSeasons(astro('/coaches/pace?view=seasons', {}), 'cfb', 'pace')).toBeUndefined();
        expect(await loadCoachAllSeasons(astro('/coaches/pace', { preview: true }), 'cfb', 'pace')).toBeUndefined();
        expect(await loadCoachAllSeasons(astro('/coaches/situations?view=seasons', { preview: true }), 'cfb', 'situations')).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
    });

    test('a failed read is null and is not cached', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const a = astro('/coaches/pace?view=seasons', { preview: true });
        expect(await loadCoachAllSeasons(a, 'cfb', 'pace')).toBeNull();
        expect(a.headers.get('Cache-Control')).toBe('no-store');
    });
});

test("ACC-2026-0454: the column menu hides each column by itself ('hide-columns')", async () => {
    const { default: Page } = await import('../src/components/leaderboards/SpecialTeamsPage.astro');
    const url = 'https://gameonpaper.com/leaders/special-teams';
    const html = await container.renderToString(Page, {
        props: { view: { board: 'kicking', sort: 'fg_made', season: null }, stamp: null, rows: fx.cfb_kicking },
        request: new Request(url), locals: { league: 'cfb', preview: true } as App.Locals,
    });
    await checkEveryColumn(html, url, { locked: ['FG'] });
}, 60_000);
