// ACC-2026-0363: the football Best Games boards (/best-games, /nfl/best-games, behind 'football-best-games'). The reads,
// the schedule mapping, the join, the loader's season pick and fallback and the template, on real Data API rows:
// `fixtures/best-games-{cfb,nfl}-2025.json.gz` are each board's own two reads of the 2025 season (see fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { GameExcitementRow } from '../src/resources/bestGames';
import type { FootballScheduleRow } from '../src/resources/footballBestGames';
import { withoutRoot } from './helpers/astroRoot';
import { checkMoreBoard } from './helpers/columnPicker';

type Lg = 'cfb' | 'nfl';
const fixture = (lg: Lg): { game_excitement: GameExcitementRow[]; schedule: FootballScheduleRow[] } =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/best-games-${lg}-2025.json.gz`, import.meta.url))).toString());

const reads = vi.fn();
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => reads(...a) }));

const { asBoardRow, easternDay, retrieveFootballBestGamesSeason } = await import('../src/resources/footballBestGames');
const { prepareFootballBestGames, FOOTBALL_GEI_FIRST_SEASON } = await import('../src/routes/footballBestGames');
const { joinBestGames, sortBestGames, BOARD_SIZE } = await import('../src/utils/bestGames');
const { geiExtrasOf, geiExtrasText, rankSettlesAt } = await import('../src/utils/footballGei');
/** after the 2025 postseason, and during it */
const SETTLED = Date.UTC(2026, 5, 1);
const BOWLS = Date.UTC(2026, 0, 10);
const { default: BestGamesRoute } = await import('../src/components/routes/BestGamesRoute.astro');
const { default: Header } = await import('../src/components/Header.astro');
const { FLAGS } = await import('../src/utils/features');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

/** Serve each league's 2025 fixture for season 2025 and empty tables for any other, recording each read. */
function serve() {
    reads.mockReset();
    reads.mockImplementation(async (src: { schema: Lg }, table: string, q: Record<string, string>) => {
        if (Number(q.season) !== 2025) return [];
        const f = fixture(src.schema);
        return table === 'game_excitement' ? f.game_excitement : f.schedule;
    });
}
function fakeAstro(path: string) {
    const cache: unknown[] = [];
    const headers = new Headers();
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers } } as any, cache, headers };
}
const board = (lg: Lg) => { const f = fixture(lg); return joinBestGames(f.game_excitement, f.schedule.map(asBoardRow)); };

describe('the schedule as the board reads it', () => {
    test("a kickoff's day is the US Eastern day: a night game listed after midnight UTC is the day it was played", () => {
        expect(easternDay('2025-09-05T00:20:00.000Z')).toBe('2025-09-04');
        expect(easternDay('2025-11-29T17:00Z')).toBe('2025-11-29');
        for (const bad of [null, undefined, '', 'TBD']) expect(easternDay(bad)).toBeNull();
    });
    test("a schedule row maps onto the basketball board's row, college keeping its bowl note", () => {
        const cfb = fixture('cfb').schedule.find((r) => r.notes === 'Valero Alamo Bowl')!;
        expect(asBoardRow(cfb)).toMatchObject({ id: cfb.game_id, season_type: 3, notes_headline: 'Valero Alamo Bowl', home_display_name: cfb.home_team, home_score: cfb.home_points, away_score: cfb.away_points });
        const nfl = fixture('nfl').schedule[0];
        expect(asBoardRow(nfl).notes_headline).toBeNull();
    });
});

describe('the join, on each league', () => {
    test("college: every completed game by the producer's GEI, rank 1 first, 45 bowl and playoff games", () => {
        const games = board('cfb');
        expect(games).toHaveLength(955);
        expect(games[0]).toMatchObject({ gameId: '401760426', rank: 1, n: 955, date: '2025-11-28' });
        expect(games[0].gei).toBeCloseTo(8.5967, 3);
        expect(games.filter((g) => g.postseason)).toHaveLength(45);
        expect(games.some((g) => g.postseason && g.note === 'Valero Alamo Bowl')).toBe(true);
        for (const g of games) expect(g.date).toMatch(/^202[56]-\d{2}-\d{2}$/);
    });
    test('the NFL: 272 regular-season and 13 playoff games; the opener on the Thursday it was played', () => {
        const games = board('nfl');
        expect(games).toHaveLength(285);
        expect(games[0]).toMatchObject({ gameId: '401772834', rank: 1, n: 285 });
        expect(games[0].gei).toBeCloseTo(8.7269, 3);
        expect(games.filter((g) => g.postseason)).toHaveLength(13);
        expect(games.find((g) => g.gameId === '401772510')?.date).toBe('2025-09-04');
    });
});

describe('the other orders', () => {
    test('the biggest single swings of 2025: Wake Forest over SMU on a 50-yard field goal as time ran out, first', () => {
        const games = sortBestGames(board('cfb'), 'swing');
        expect(games[0]).toMatchObject({ gameId: '401752942', home: { score: 13 }, away: { score: 12 } });
        expect(games[0].maxSwingPts).toBeCloseTo(89.32, 1);
        for (let i = 1; i < games.length; i++) expect(games[i].maxSwingPts!).toBeLessThanOrEqual(games[i - 1].maxSwingPts!);
    });
    test('a big swing in a game whose scoring lead never changed is real and stays', () => {
        const games = sortBestGames(board('cfb'), 'swing');
        expect(games.find((g) => g.gameId === '401760373')).toMatchObject({ leadChanges: 0 });
        expect(games).toHaveLength(board('cfb').filter((g) => g.maxSwingPts !== null).length);
    });
    test('a big swing in a game won by more than a score, with no lead change, is a bad play, and left out of that order only', () => {
        const [g] = board('cfb');
        const rout = { ...g, home: { ...g.home, score: 45 }, away: { ...g.away, score: 31 }, leadChanges: 0 };
        const bad = { ...rout, gameId: 'x', maxSwingPts: 99.8 }, fine = { ...rout, gameId: 'y', maxSwingPts: 47.7 };
        expect(sortBestGames([bad, fine], 'swing').map((x) => x.gameId)).toEqual(['y']);
        expect(sortBestGames([bad, fine], 'leads')).toHaveLength(2);
        expect(sortBestGames([bad, fine], 'gei')).toHaveLength(2);
    });
    test('the loader reads the order from the link and ignores one it does not know', async () => {
        serve();
        const at = async (q: string) => await prepareFootballBestGames(fakeAstro(`/best-games?season=2025${q}`).astro, 'cfb') as any;
        expect(await at('&sort=swing')).toMatchObject({ sort: 'swing', games: { 0: { gameId: '401752942' } } });
        expect(await at('&sort=leads')).toMatchObject({ sort: 'leads' });
        expect(await at('&sort=constructor')).toMatchObject({ sort: 'gei', games: { 0: { gameId: '401760426' } } });
    });
});

describe('the reads and the loader', () => {
    beforeEach(() => serve());
    test("one season-filtered read of each table, strict, the producer's columns, college's schedule and the NFL's ESPN one", async () => {
        for (const [lg, table] of [['cfb', 'schedule'], ['nfl', 'espn_schedule']] as const) {
            reads.mockClear();
            await retrieveFootballBestGamesSeason(lg, 2025);
            const gei = reads.mock.calls.find((c) => c[1] === 'game_excitement')!;
            const sched = reads.mock.calls.find((c) => c[1] === table)!;
            expect(reads.mock.calls).toHaveLength(2);
            expect(gei[0]).toMatchObject({ schema: lg });
            expect(gei[2]).toMatchObject({ season: '2025', completed: 'true', select: 'game_id,season,gei,lead_changes,max_swing_pts,completed,gei_rank,gei_pct,gei_n', limit: '50000' });
            expect(sched[2]).toMatchObject({ season: '2025', limit: '50000' });
            for (const c of [gei, sched]) {
                expect(c[4]).toBe(true); // strict: an outage is never an empty season
                expect(c[5]).toBe(8000); // timed, as the basketball board's: a stalled API is a 503 page, not a hung one
            }
            expect(sched[2].select.includes(',notes')).toBe(lg === 'cfb'); // the bowl's name; the NFL schedule has none
        }
        reads.mockImplementation(async () => Array.from({ length: 50000 }, () => ({})));
        await expect(retrieveFootballBestGamesSeason('nfl', 2025)).rejects.toThrow('50000-row cap');
    });
    test('the default board falls back to 2025 while 2026 has no ranked games; seasons from the first the producer holds', async () => {
        for (const [lg, path] of [['cfb', '/best-games'], ['nfl', '/nfl/best-games']] as const) {
            const { astro, cache } = fakeAstro(path);
            const r = await prepareFootballBestGames(astro, lg) as any;
            expect(r).toMatchObject({ league: lg, current: 2026, season: 2025, fallback: true });
            expect(r.seasons[0]).toBe(FOOTBALL_GEI_FIRST_SEASON[lg]);
            expect(r.games).toHaveLength(BOARD_SIZE);
            expect(cache).toEqual([{ maxAge: 21600, swr: 21600, tags: [lg] }]);
        }
        expect(FOOTBALL_GEI_FIRST_SEASON).toEqual({ cfb: 2004, nfl: 2002 });
    });
    test('the filters: a day range and a team', async () => {
        const team = board('nfl')[0].home.id;
        const r = await prepareFootballBestGames(fakeAstro(`/nfl/best-games?season=2025&from=2026-01-01&team=${team}`).astro, 'nfl') as any;
        expect(r.filter).toEqual({ from: '2026-01-01', to: null, team });
        expect(r.games.every((g: any) => g.date >= '2026-01-01' && (g.home.id === team || g.away.id === team))).toBe(true);
    });
    test('a failed read: unavailable, uncacheable', async () => {
        reads.mockRejectedValue(new Error('503'));
        const { astro, headers } = fakeAstro('/best-games');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await prepareFootballBestGames(astro, 'cfb')).toEqual({ unavailable: true });
        expect(headers.get('Cache-Control')).toBe('no-store');
    });
});

describe('the template', () => {
    beforeEach(() => serve());
    const page = async (lg: Lg, path: string) => {
        const r = await prepareFootballBestGames(fakeAstro(path).astro, lg);
        return container.renderToString(BestGamesRoute, { props: { data: r as any }, locals: { league: lg, preview: true } as App.Locals, request: new Request(`https://gameonpaper.com${path}`) });
    };
    test("college: one row per game linked to its game page at the root, the season as one year, the flag's root", async () => {
        const html = await page('cfb', '/best-games?season=2025');
        expect(html).toContain('data-flag="football-best-games"');
        expect(html).toContain('<h1 class="fs-3 m-0">College Football Best Games, 2025</h1>');
        expect(html.match(/<tr>/g)).toHaveLength(BOARD_SIZE + 1);
        expect(html).toContain('href="/game/401760426"');
        expect(html).toContain('>8.60</td>');
        expect(html).toContain('The top 50 of 955 ranked games.');
        expect(html).toContain('<option value="2004"');
        expect(html).not.toContain('2024-25');
        expect(html).toContain("the index each game page shows beside its win probability chart");
        expect(withoutRoot(html)).not.toContain('NaN');
        expect(withoutRoot(html)).not.toContain('undefined');
    });
    test('the NFL: game links under /nfl', async () => {
        const html = await page('nfl', '/nfl/best-games?season=2025');
        expect(html).toContain('<h1 class="fs-3 m-0">NFL Best Games, 2025</h1>');
        expect(html).toContain('href="/nfl/game/401772834"');
        expect(html).toContain('The top 50 of 285 ranked games.');
    });
    test("the current season is submitted as itself: the form never falls back to last season on Apply", async () => {
        const html = await page('nfl', '/nfl/best-games?season=2025');
        expect(html).toContain('<option value="2026"');
        expect(html).not.toMatch(/<option value=""[^>]*>2026</);
    });
    test("an admin's flag override rides along on the game links", async () => {
        const html = await page('nfl', '/nfl/best-games?season=2025&flags=football-best-games');
        expect(html).toMatch(/href="\/nfl\/game\/401772834\?[^"]*flags=football-best-games/);
    });
});

describe("the column picker ('hide-columns-more', ACC-2026-0454)", () => {
    beforeEach(() => serve());
    test.each([
        ['cfb', '/best-games?season=2025', 'GEI'],
        ['nfl', '/nfl/best-games?season=2025&sort=swing', 'Biggest Swing'],
        ['nfl', '/nfl/best-games?season=2025&sort=leads', 'Lead Changes'],
    ] as const)('%s %s: the column the board is ordered by stays', async (lg, path, locked) => {
        const data = await prepareFootballBestGames(fakeAstro(path).astro, lg) as any;
        const url = `https://gameonpaper.com${path}`;
        const render = (flagOverrides: Record<string, boolean>) => container.renderToString(BestGamesRoute, { props: { data }, locals: { league: lg, preview: true, flagOverrides } as any, request: new Request(url) });
        await checkMoreBoard(render, url, { names: ['Date', 'GEI', 'Lead Changes', 'Biggest Swing', 'Season Rank'], locked: [locked] });
    }, 60_000);
});

describe('the game page line', () => {
    const row = fixture('nfl').game_excitement.find((r) => r.gei_rank === 1)!;
    test("a completed row of a finished season: lead changes, biggest swing and the rank linked to its season's board", () => {
        const x = geiExtrasOf(row, '/nfl/best-games', SETTLED)!;
        expect(x).toMatchObject({ leadChanges: row.lead_changes, rank: 1, n: 285, boardHref: '/nfl/best-games?season=2025' });
        expect(geiExtrasText(x)).toBe(`Lead changes: ${row.lead_changes} | Biggest WP swing: ${Math.round(row.max_swing_pts!)}% | Season rank: 1 of 285 | `);
    });
    test.each(['cfb', 'nfl'] as const)('%s keeps every verified rank, lead count and swing', league => {
        const rows = fixture(league).game_excitement;
        for (const r of rows) {
            const extras = geiExtrasOf(r, '/best-games', SETTLED)!;
            expect([extras.rank, extras.n, extras.leadChanges, extras.maxSwingPts]).toEqual([r.gei_rank, rows.length, r.lead_changes, r.max_swing_pts]);
        }
    });
    test('invalid rank pairs have no link, but keep the independent game facts', () => {
        for (const change of [{ gei_n: null }, { gei_n: 0 }, { gei_rank: 0 }, { gei_rank: 2.5 }, { gei_rank: 286 }, { season: 2025.5 }]) {
            const extras = geiExtrasOf({ ...row, ...change }, '/best-games', SETTLED);
            expect(extras).toMatchObject({ rank: null, n: null, boardHref: null, leadChanges: row.lead_changes });
            expect(geiExtrasText(extras)).not.toContain('Season rank');
        }
    });
    test('swing and lead counts fail independently and retain real zeroes', () => {
        const shape = (lead_changes: number, max_swing_pts: number) => geiExtrasOf({ ...row, lead_changes, max_swing_pts }, '/best-games', SETTLED);
        for (const invalid of [NaN, -1, 1.5]) expect(shape(invalid, 0)).toMatchObject({ leadChanges: null, maxSwingPts: 0, rank: 1 });
        for (const invalid of [NaN, -1, 101]) expect(shape(0, invalid)).toMatchObject({ leadChanges: 0, maxSwingPts: null, rank: 1 });
        expect(shape(0, 100)).toMatchObject({ leadChanges: 0, maxSwingPts: 100 });
    });
    test('no row, or one the producer left open: nothing; an unranked swing keeps no link', () => {
        expect(geiExtrasOf(null, '/best-games', SETTLED)).toBeNull();
        expect(geiExtrasOf(undefined, '/best-games', SETTLED)).toBeNull();
        expect(geiExtrasOf({ ...row, completed: false }, '/best-games', SETTLED)).toBeNull();
        expect(geiExtrasText(null)).toBe('');
        const x = geiExtrasOf({ ...row, gei_rank: null, max_swing_pts: null }, '/best-games', SETTLED)!;
        expect(x.boardHref).toBeNull();
        expect(geiExtrasText(x)).toBe(`Lead changes: ${row.lead_changes} | Biggest WP swing: — | `);
    });
    test('a season whose postseason is still being played: no rank (it moves with every final); it settles February 20', () => {
        const x = geiExtrasOf(row, '/nfl/best-games', BOWLS)!;
        expect(x).toMatchObject({ leadChanges: row.lead_changes, rank: null, n: null, boardHref: null });
        expect(rankSettlesAt(2025)).toBe(Date.UTC(2026, 1, 20));
        expect(geiExtrasOf(row, '/nfl/best-games', rankSettlesAt(2025))!.rank).toBe(1);
        expect(geiExtrasOf(row, '/nfl/best-games', rankSettlesAt(2025) - 1)!.rank).toBeNull();
    });
});

describe("the boards behind 'football-best-games'", () => {
    test('ships as preview', () => {
        expect(FLAGS['football-best-games']).toBe('preview');
    });
    test('the football menus list the boards only once the flag is public (preview renders keep main\'s bytes)', async () => {
        for (const [lg, href] of [['cfb', '/best-games'], ['nfl', '/nfl/best-games']] as const) {
            const preview = await container.renderToString(Header, { locals: { league: lg, preview: true } as App.Locals });
            expect(preview).not.toContain(`href="${href}"`);
            const pub = await container.renderToString(Header, { locals: { league: lg, flagOverrides: { 'football-best-games': true } } as any });
            expect(pub).toContain(`href="${href}" id="nav-best-games">Best Games</a>`);
        }
    });
});
