// Playoff scorers ('bball-playoff-scorers', ACC-2026-0475) on every real NBA playoff series line since 2002, with an answer key worked
// out apart from the site (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/playoff-scorers-nba.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { espnIdInSeason, tricodeByEspnId } from '../src/nba/data/teams';
import { defensesOf, FIRST_POSTSEASON, MIN_GAMES, opponentOf, scorers, windowScorers, type DefenseRow, type SeriesLine } from '../src/utils/playoffScorers';
import { bballOnly } from './helpers/flags';

const zip = (columns: string[], rows: unknown[][]) => rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])));
const LINES = zip(FIX.columns, FIX.lines).map((r) => ({ ...r, athlete_display_name: FIX.names[r.athlete_id as string] })) as unknown as SeriesLine[];
const DEFENSES = zip(FIX.defenseColumns, FIX.defenses) as unknown as DefenseRow[];
const allowed = defensesOf(DEFENSES, espnIdInSeason);
const of = (season: number) => LINES.filter((l) => l.season === season);
const BRUNSON = 3934672, KIDD = 429;

describe('playoffScorers', () => {
    test('one postseason: every listed player and number matches the answer key', () => {
        const key = FIX.expected['2026'], rows = scorers(of(2026), allowed, MIN_GAMES);
        expect(rows).toHaveLength(Object.keys(key).length);
        for (const p of rows) [p.games, p.points, p.adjusted, p.ts, p.edge, p.added].forEach((v, i) => expect(v, `${p.name} ${i}`).toBeCloseTo(key[p.id][i], 4));
        expect(rows.find((p) => p.id === BRUNSON)).toMatchObject({ name: 'Jalen Brunson', team: 18, season: 2026, games: 19 });
    });
    test("2020's teams played from 64 to 75 games, and the league's average counts each of them by its games", () => {
        const key = FIX.expected['2020'], rows = scorers(of(2020), allowed, MIN_GAMES);
        expect(allowed.get(2020)!.points).toBeCloseTo(111.7979, 4);
        expect(rows).toHaveLength(Object.keys(key).length);
        for (const p of rows) [p.games, p.points, p.adjusted, p.ts, p.edge, p.added].forEach((v, i) => expect(v, `${p.name} ${i}`).toBeCloseTo(key[p.id][i], 4));
    });
    test('three postseasons: every number and percentile matches the answer key, among every window since 2002', () => {
        const key = FIX.expected.windows2026, { players, windows } = windowScorers(LINES, allowed, 2026);
        expect(windows).toBe(FIX.expected.windows);
        expect(players).toHaveLength(Object.keys(key).length);
        for (const p of players) [p.games, p.points, p.share, p.edge, p.assists, p.pct.share, p.pct.edge, p.pct.assists].forEach((v, i) => expect(v, `${p.name} ${i}`).toBeCloseTo(key[p.id][i], 3));
    });
    test('a missing postseason leaves out the stretches it belongs to', () => {
        const gap = LINES.filter((l) => l.season !== 2025);
        expect(windowScorers(gap, allowed, 2026).players).toEqual([]);
        expect(windowScorers(gap, allowed, 2024).players.length).toBeGreaterThan(50);
        expect(windowScorers(gap, allowed, 2024).windows).toBeLessThan(FIX.expected.windows);
    });
    test("every series since 2002 finds its opponent's numbers, the 2002 Hornets' included", () => {
        expect(LINES.filter((l) => !allowed.get(l.season)?.teams.has(opponentOf(l)!))).toEqual([]);
        expect(scorers(of(2002), allowed, MIN_GAMES).some((p) => p.id === KIDD || p.name === 'Jason Kidd')).toBe(true);
        expect([espnIdInSeason(1610612766, 2002), espnIdInSeason(1610612740, 2002), espnIdInSeason(1610612740, 2003), espnIdInSeason(1610612766, 2005)]).toEqual([3, undefined, 3, 30]);
        expect([tricodeByEspnId(3, 2002), tricodeByEspnId(3, 2003), tricodeByEspnId(3, 2026), tricodeByEspnId(17, 2002), tricodeByEspnId(30, 2002)]).toEqual(['CHH', 'NOH', 'NOP', 'NJN', undefined]);
    });
    test('a defense that allows the league average changes nothing; a stingy one raises the points and the edge', () => {
        const line: SeriesLine = { season: 2026, series_id: '2026-1-2', team_id: 1, athlete_id: 9, athlete_display_name: 'A', games: 5, min: 180, pts: 100, fga: 80, fta: 25, ast: 20, tov: 10 };
        const league = (points: number, ts: number) => new Map([[2026, { points: 110, teams: new Map([[2, { points, ts }]]) }]]);
        expect(scorers([line], league(110, 0.5), 4)[0]).toMatchObject({ points: 20, adjusted: 20, assists: 4, turnovers: 2 });
        const tough = scorers([line], league(100, 0.5), 4)[0];
        expect(tough.adjusted).toBeCloseTo(22, 10);
        expect(tough.edge).toBeCloseTo(100 / (2 * 91) - 0.5, 10);
        expect(tough.added).toBeCloseTo((100 - 91) / 5, 10);
        expect(scorers([{ ...line, games: 3 }], league(110, 0.5), 4), 'too few games').toEqual([]);
        expect(scorers([{ ...line, fga: 10, fta: 5 }], league(110, 0.5), 4), 'too few attempts').toEqual([]);
        expect(scorers([{ ...line, series_id: '2026-1-3' }], league(110, 0.5), 4), 'no numbers for the opponent').toEqual([]);
        expect(opponentOf({ series_id: '2026-1-2', team_id: 7 })).toBeUndefined();
    });
});

describe("the page, 'bball-playoff-scorers'", () => {
    let container: AstroContainer;
    let down = '', newest = 2026, short = 0, gap = 0;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        down = ''; newest = 2026; short = gap = 0;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sdv.from.mockReset().mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => {
            if (table === down) throw new Error('down');
            const mine = <T extends { season: number }>(rows: T[]) => rows.filter((r) => r.season <= newest && (!q.season || String(r.season) === q.season));
            if (table === 'playoff_series_players') return mine(LINES).filter((l) => l.season !== gap);
            if (table === 'team_season_rates') return mine(DEFENSES).filter((r) => r.season !== 2026 || r.team_id !== short);
            if (table === 'player_crosswalk') return [{ espn_athlete_id: BRUNSON, nba_player_id: 1628973 }];
            if (table === 'playoff_series_games') return [];
            throw new Error(`unexpected read: ${table}`);
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const flags = (...f: string[]) => ({ preview: true, flagOverrides: bballOnly('bball-series', ...f) });
    const get = async (query = '', locals: Record<string, unknown> = flags('bball-playoff-scorers'), file = 'scorers') => {
        const { default: Page } = await import(/* @vite-ignore */ `../src/pages/nba/series/${file}.astro`);
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/nba/series${file === 'index' ? '' : '/scorers'}${query}`), locals: locals as unknown as App.Locals });
        return { status: res.status, html: await res.text(), control: res.headers.get('cache-control') };
    };
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const row = (html: string, id: number) => text(html.split(`data-player="${id}">`)[1].split('</tr>')[0]);
    const order = (html: string) => [...html.matchAll(/data-player="(\d+)"/g)].map((m) => Number(m[1]));

    test('off: the site 404 with no read, and the playoff series page has no link', async () => {
        const { preparePlayoffScorers } = await import('../src/routes/basketball/playoffScorers');
        const astro: any = { locals: { preview: false }, url: new URL('https://gameonpaper.com/nba/series/scorers'), response: { headers: new Headers() }, cache: { set: vi.fn() } };
        expect(await preparePlayoffScorers(astro)).toEqual({ notFound: true });
        await expect(get('?season=2026', flags())).rejects.toThrow('/404'); // the page rewrites; the container can't serve the target
        expect(sdv.from).not.toHaveBeenCalled();
        expect((await get('?season=2026', flags(), 'index')).html).not.toContain('/series/scorers');
        expect((await get('?season=2026', flags('bball-playoff-scorers'), 'index')).html).toContain('href="/nba/series/scorers?season=2026"');
    });
    test('one postseason: sorted by points, each number as the answer key has it, linked where the ids are known', async () => {
        const { html, status } = await get('?season=2026');
        expect(status).toBe(200);
        const [games, points, adjusted, ts, edge, added] = FIX.expected['2026'][BRUNSON];
        const plus = (v: number) => (v > 0 ? '+' : '') + v.toFixed(1);
        expect(row(html, BRUNSON)).toBe(`Jalen Brunson NYK ${games} ${points.toFixed(1)} ${adjusted.toFixed(1)} ${(100 * ts).toFixed(1)}% ${plus(100 * edge)} ${plus(added)}`);
        expect(html).toContain('/nba/players/1628973');
        const key = FIX.expected['2026'];
        for (const [sort, i] of [['points', 1], ['adjusted', 2], ['ts', 3], ['edge', 4], ['added', 5]] as const) {
            const ids = order((await get(`?season=2026&sort=${sort}`)).html);
            expect(ids.length).toBe(100);
            expect(ids[0], sort).toBe(Number(Object.keys(key).sort((a, b) => key[b][i] - key[a][i])[0]));
        }
        expect(html).toContain('The top 100 of 109 players');
        expect(row((await get('?season=2002')).html, LINES.find((l) => l.athlete_display_name === 'Jason Kidd')!.athlete_id)).toMatch(/^Jason Kidd NJN /);
    });
    test('three years: a percentile beside each number, and only seasons with three postseasons behind them', async () => {
        const { html } = await get('?view=windows&season=2026');
        const [games, points, share, edge, assists, ...pct] = FIX.expected.windows2026[BRUNSON];
        expect(row(html, BRUNSON)).toContain(`Jalen Brunson NYK ${games} ${points.toFixed(1)} ${(100 * share).toFixed(1)}% (${Math.round(pct[0])}) ${(edge > 0 ? '+' : '') + (100 * edge).toFixed(1)} (${Math.round(pct[1])}) ${assists.toFixed(1)} (${Math.round(pct[2])})`);
        expect(html).toContain('2,584 three-year stretches');
        expect(html).toContain('>2024 to 2026</option>');
        expect(html).toContain('>2002 to 2004</option>');
        expect(html).not.toContain('to 2003</option>');
        expect(html).toMatch(/href="[^"]*season=2004[^"]*view=windows|href="[^"]*season=2026"[^>]*>One postseason/);
    });
    test("before a season's playoffs the bare page shows the last ones; an asked season stays put", async () => {
        const { listedSeasons } = await import('../src/basketball/config');
        const current = listedSeasons('nba').at(-1)!;
        newest = current - 1;
        for (const l of LINES) expect(l.season).toBeLessThanOrEqual(2026);
        const { html } = await get();
        if (current === 2027) expect(html).toContain('2026 playoff scorers');
        const asked = await get(`?season=${current}`);
        expect(asked.html).toContain('playoff-scorers-empty');
        expect(asked.html).toContain(`${current} playoff scorers`);
    });
    test('a failed read is the 503; failed ids only cost the links', async () => {
        for (const table of ['playoff_series_players', 'team_season_rates']) { down = table; expect((await get('?season=2026')).status, table).toBe(503); }
        down = 'player_crosswalk';
        const { status, html } = await get('?season=2026');
        expect(status).toBe(200);
        expect(html).not.toContain('/nba/players/1628973');
        expect(row(html, BRUNSON)).toContain('Jalen Brunson');
    });
    test("an admin's overrides stay on the links to and from the page", async () => {
        const q = '?season=2026&flags=bball-playoff-scorers:on', on = 'flags=bball-playoff-scorers%3Aon';
        const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1].replaceAll('&#38;', '&').replaceAll('&amp;', '&'));
        expect(hrefs((await get(q, undefined, 'index')).html)).toContain(`/nba/series/scorers?season=2026&${on}`);
        const page = hrefs((await get(q)).html);
        expect(page.filter((h) => h.startsWith('/nba/players/1628973')).every((h) => h.includes(on))).toBe(true);
        expect(page).toContain(`/nba/series?${on}`);
    });
    test('a load caught part way is shown but not kept; the full board is', async () => {
        const { preparePlayoffScorers } = await import('../src/routes/basketball/playoffScorers');
        const kept = async (q: string) => {
            const set = vi.fn();
            const r = await preparePlayoffScorers({ locals: flags('bball-playoff-scorers'), url: new URL(`https://gameonpaper.com/nba/series/scorers${q}`), response: { headers: new Headers() }, cache: { set } } as any);
            return { shown: 'players' in r && r.players.length > 0, last: set.mock.lastCall![0] };
        };
        for (const q of ['?season=2026', '?view=windows&season=2026']) {
            short = 0;
            expect(await kept(q), q).toMatchObject({ shown: true, last: { tags: ['nba'] } });
            // Oklahoma City met playoff teams; Washington did not, but the league's average needs it
            for (short of [1610612760, 1610612764]) expect(await kept(q), `${q} ${short}`).toEqual({ shown: true, last: false });
        }
        [short, gap] = [0, 2025];
        expect(await kept('?view=windows&season=2026')).toEqual({ shown: false, last: false });
        expect(await kept('?view=windows&season=2024')).toMatchObject({ shown: true, last: { tags: ['nba'] } });
    });
    test('the first season is the first the tables have', () => { expect(Math.min(...LINES.map((l) => l.season))).toBe(FIRST_POSTSEASON); });
});
