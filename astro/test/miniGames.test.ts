// The daily mini games ('bball-mini-games', ACC-2026-0542): utils/miniGames.ts, the page's read step and the page, on every player-season
// the games use (test/fixtures/mini-games.json.gz, from the public leaguedash release files).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import { loadRenderers } from 'astro:container';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { BASKETBALL } from '../src/basketball/config';
import MiniGamesRoute from '../src/components/routes/MiniGamesRoute.astro';
import * as resource from '../src/resources/miniGames';
import * as sdv from '../src/resources/sdv';
import { prepareMiniGames } from '../src/routes/basketball/miniGames';
import { addDays, addMove, average, fillable, findNames, finishedSeason, GRID_GUESSES, hints, miniGames, MYSTERY_GUESSES, noMoves, parseDay, pickPoints, readMoves, secondsLeft, shareText, STATS, summaries, today, type BioRow, type MiniGames, type MysteryPlayer, type PlayLeague, type SeasonRow, type TeamOf } from '../src/utils/miniGames';

const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/mini-games.json.gz', import.meta.url))).toString());
const LEAGUES = ['nba', 'wnba'] as const;
const rowsOf = (league: PlayLeague): SeasonRow[] => raw[league].rows.map((r: unknown[]) => Object.fromEntries(raw[league].columns.map((c: string, i: number) => [c, r[i]])));
const ROWS = { nba: rowsOf('nba'), wnba: rowsOf('wnba') };
const biosOf = (league: PlayLeague, season: number): BioRow[] => raw[league].bios.filter((b: unknown[]) => b[0] === season).map(([, player_id, player_height_inches, draft_year]: [number, number, number | null, string]) => ({ player_id, player_height_inches, draft_year }));
const teamOf = (league: PlayLeague): TeamOf => (id, season) => { const t = BASKETBALL[league].teams.inSeason(id, season); return t && { key: t.espn_id, abbr: t.tricode, name: t.name }; };
const deal = (league: PlayLeague, day: string) => miniGames(league, day, ROWS[league], biosOf(league, finishedSeason(league, day)), teamOf(league));
const DAY = '2026-12-24';
const days = Array.from({ length: 60 }, (_, i) => addDays(DAY, -i * 5));
const plain = (name: string) => name.replace(/ \(\d{4} to \d{4}\)$/, '');

afterEach(() => { vi.restoreAllMocks(); });

describe('the day', () => {
    test('is New York\'s, and lasts until its midnight, summer, winter and on the days the clocks change', () => {
        expect(today(new Date('2026-12-25T04:59:59Z'))).toBe('2026-12-24');
        expect(today(new Date('2026-12-25T05:00:00Z'))).toBe('2026-12-25');
        for (const [now, midnight] of [['2026-12-25T04:00:00Z', '2026-12-25T05:00:00Z'], ['2026-07-01T04:00:00Z', '2026-07-02T04:00:00Z'], ['2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'], ['2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z']]) {
            const left = secondsLeft(new Date(now)), real = (Date.parse(midnight) - Date.parse(now)) / 1000;
            expect(left).toBeLessThanOrEqual(real);
            expect(left).toBeGreaterThan(real - 2);
        }
        expect(secondsLeft(new Date('2026-12-25T04:59:59.900Z'))).toBe(1);
    });
    test('one of the last 30 opens, an older link opens today\'s, anything else is no day', () => {
        const now = new Date('2026-12-24T18:00:00Z');
        expect(parseDay(null, now)).toBe(DAY);
        expect(parseDay('2026-11-24', now)).toBe('2026-11-24');
        expect(parseDay('2026-11-23', now)).toBe(DAY);
        for (const bad of ['2026-12-25', '2026-02-30', '2026-13-01', '20261224', '', 'x']) expect(parseDay(bad, now)).toBeNull();
    });
    test('only finished seasons are dealt from', () => {
        expect([finishedSeason('nba', '2026-06-30'), finishedSeason('nba', '2026-07-01'), finishedSeason('wnba', '2026-10-31'), finishedSeason('wnba', '2026-11-01')]).toEqual([2025, 2026, 2025, 2026]);
    });
});

describe.each(LEAGUES)('%s', (league) => {
    const all = days.map((day) => [day, deal(league, day)] as const);
    test('a day deals the same games every time, whatever order the rows come in, and the next day others', () => {
        const a = deal(league, DAY);
        expect(miniGames(league, DAY, [...ROWS[league]].reverse(), biosOf(league, 2026).reverse(), teamOf(league))).toEqual(a);
        const b = deal(league, addDays(DAY, -1));
        for (const key of ['overUnder', 'grid', 'five'] as const) expect(b[key]).not.toEqual(a[key]);
        expect(b.mystery!.answer).not.toBe(a.mystery!.answer);
    });
    test('the mystery player is a regular, and nobody comes back until everyone has been it', () => {
        const { players, season } = deal(league, DAY).mystery!;
        const seen = Array.from({ length: players.length }, (_, i) => miniGames(league, addDays('2026-12-24', i), ROWS[league], [], teamOf(league))).filter((g) => g.mystery!.season === season).map((g) => g.mystery!.answer);
        expect(new Set(seen).size).toBe(seen.length);
        for (const p of players) {
            const r = ROWS[league].find((x) => x.season === season && x.player_id === p.id)!;
            expect(r.min / r.gp).toBeGreaterThanOrEqual(24);
            expect([p.pts, p.height !== null]).toEqual([average(r, 'pts'), true]);
        }
    }, 60_000);
    test('the over or under lines have an answer, over about as often as under', () => {
        const q = all.flatMap(([, g]) => g.overUnder);
        expect(all.every(([, g]) => g.overUnder.length === 10 && new Set(g.overUnder.map((o) => o.name)).size === 10)).toBe(true);
        expect(q.every((o) => o.line % 1 === 0.5 && Math.abs(o.value - o.line) >= 0.3 - 1e-9)).toBe(true);
        const share = q.filter((o) => o.value > o.line).length / q.length;
        expect(share).toBeGreaterThan(0.43);
        expect(share).toBeLessThan(0.57);
    });
    test('every square of every grid holds exactly the players Python found, and nine different ones can fill it', () => {
        const idOf = new Map(BASKETBALL[league].teams.all.map((t) => [t.espn_id, t.team_id]));
        for (const [day, { grid }] of all) {
            expect(new Set(grid!.marks.map((m) => m.stat)).size).toBe(3);
            const last = finishedSeason(league, day);
            // the grid shows a player's latest name
            const nameOf = new Map(ROWS[league].filter((r) => r.season <= last).sort((x, y) => x.season - y.season).map((r) => [r.player_id, r.player_name]));
            const sorted = (list: [string, number][]) => list.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : x[1] - y[1]));
            grid!.cells.forEach((cell, i) => {
                const m = grid!.marks[i % 3], python: [number, number][] = raw[league].expected[`${idOf.get(grid!.teams[Math.floor(i / 3)].key)} ${m.stat} ${m.at}`];
                expect(sorted(cell.map(([who, season]) => [plain(grid!.names[who]), season]))).toEqual(sorted(python.filter(([, season]) => season <= last).map(([id, season]) => [nameOf.get(id)!, season])));
            });
            expect(fillable(grid!.cells)).toBe(true);
            expect(new Set(grid!.names).size).toBe(grid!.names.length);
        }
    });
    test('the best perfect five is the best of all 120 orders', () => {
        const orders = (list: number[]): number[][] => (list.length < 2 ? [list] : list.flatMap((x) => orders(list.filter((y) => y !== x)).map((o) => [x, ...o])));
        for (const [, { five }] of all) {
            const most = Math.max(...orders([0, 1, 2, 3, 4]).map((o) => o.reduce((sum, s, team) => sum + Math.max(...five!.teams[team].players.map((p) => pickPoints(p.stats[STATS[s]], STATS[s], five!.tops))), 0)));
            expect(five!.best).toBe(most);
            expect(five!.teams.map((t) => t.players.length)).toEqual([8, 8, 8, 8, 8]);
        }
    });
});

describe('playing', () => {
    test('a guess says what matches, what is close and which way to go', () => {
        const p = (over: Partial<MysteryPlayer>): MysteryPlayer => ({ id: 1, name: 'A', team: 'BOS', height: 78, draft: 2017, pts: 20, reb: 5, ast: 5, ...over });
        const h = hints(p({}), p({ team: 'NYK', height: 80, draft: null, pts: 22.1, reb: 4, ast: 5 }));
        expect(h.map((x) => [x.label, x.value, x.match, x.go])).toEqual([['Team', 'BOS', 'no', null], ['Height', `6'6"`, 'close', 'higher'], ['Drafted', '2017', 'no', null], ['PTS', '20.0', 'no', 'higher'], ['REB', '5.0', 'close', 'lower'], ['AST', '5.0', 'yes', null]]);
        expect(hints(p({ draft: 'Undrafted' }), p({ draft: 'Undrafted' }))[2]).toEqual({ label: 'Drafted', value: 'Undrafted', match: 'yes', go: null });
        expect(hints(p({ draft: 'Undrafted' }), p({}))[2]).toEqual({ label: 'Drafted', value: 'Undrafted', match: 'no', go: null });
        // two players whose bios are missing are not a match
        expect(hints(p({ draft: null, height: null }), p({ draft: null, height: null })).slice(1, 3)).toEqual(['Height', 'Drafted'].map((label) => ({ label, value: 'Unknown', match: 'no', go: null })));
    });
    test('a player is undrafted only when the bio says so', () => {
        const drafts = deal('nba', DAY).mystery!.players.map((x) => x.draft), none = miniGames('nba', DAY, ROWS.nba, [], teamOf('nba')).mystery!.players;
        expect(drafts).toContain('Undrafted');
        expect(drafts).not.toContain(null);
        expect(new Set(none.map((x) => x.draft))).toEqual(new Set([null]));
    });
    test('names are found by any part, without accents', () => {
        const names = ['Nikola Jokić', 'Nikola Vučević', 'LeBron James', 'James Harden', "De'Aaron Fox"];
        expect(findNames(names, 'jokic')).toEqual([0]);
        expect(findNames(names, 'nik vuc')).toEqual([1]);
        expect(findNames(names, 'james')).toEqual([2, 3]);
        expect(findNames(names, 'j')).toEqual([]);
        expect(findNames(names, 'zz')).toEqual([]);
    });
    const g = deal('nba', DAY);
    const best = (games: MiniGames) => {
        const m = noMoves(), n = games.grid!.names.length, held = new Set<number>();
        m.mystery = [games.mystery!.answer];
        m.overUnder = games.overUnder.map((o) => (o.value > o.line ? 1 : 0));
        games.grid!.cells.forEach((cell, i) => { const free = cell.find(([who]) => !held.has(who)); if (free) { held.add(free[0]); m.grid.push(i * n + free[0]); } });
        m.five = STATS.map((_, i) => i);
        return m;
    };
    test('saved moves come back, and stop at the first the day does not allow', () => {
        const m = best(g);
        expect(readMoves(g, JSON.stringify(m))).toEqual(m);
        expect(readMoves(g, null)).toEqual(noMoves());
        expect(readMoves(g, '{"mystery":"x","grid":[null],"five":[1.5]}')).toEqual(noMoves());
        // no guess after the answer, no stat or square twice, no more moves than the game has
        expect(readMoves(g, JSON.stringify({ mystery: [g.mystery!.answer, 0], five: [0, 5], grid: [m.grid[0], m.grid[0] + 1], overUnder: [1, 2] }))).toEqual({ mystery: [g.mystery!.answer], five: [0], grid: [m.grid[0]], overUnder: [1] });
        const wrong = g.mystery!.players.map((_, i) => i).filter((i) => i !== g.mystery!.answer);
        expect(readMoves(g, JSON.stringify({ mystery: wrong })).mystery).toHaveLength(MYSTERY_GUESSES);
    });
    test('a move adds to what the browser holds by now', () => {
        const none = noMoves(), first = addMove(g, null, none, 'overUnder', 1);
        expect(first).toEqual({ moves: { ...none, overUnder: [1] }, record: JSON.stringify({ ...none, overUnder: [1] }) });
        // another tab has played another game meanwhile: both stay
        const both = addMove(g, first.record, none, 'mystery', g.mystery!.answer);
        expect(both.moves).toEqual({ ...none, overUnder: [1], mystery: [g.mystery!.answer] });
        expect(readMoves(g, both.record)).toEqual(both.moves);
        // or this game: the reader was answering a question already answered
        expect(addMove(g, first.record, none, 'overUnder', 0)).toEqual({ moves: first.moves, record: null });
        // a move the day doesn't allow
        expect(addMove(g, both.record, both.moves, 'mystery', 0)).toEqual({ moves: both.moves, record: null });
        // a game this page couldn't deal keeps its moves
        const without = { ...g, mystery: null }, shown = readMoves(without, both.record);
        expect(shown.mystery).toEqual([]);
        expect(readMoves(g, addMove(without, both.record, shown, 'overUnder', 0).record)).toEqual({ ...both.moves, overUnder: [1, 0] });
    });
    test('results are scores only, once a game is over', () => {
        const m = best(g), done = summaries(g, m);
        expect(done.mystery).toBe('1/8');
        expect(done.overUnder).toBe('10/10');
        expect(done.grid).toBe(m.grid.length === GRID_GUESSES ? '9/9' : null);
        // the score worked out from the rosters: each pick against the best average in its stat on the five teams
        const { teams, best: most } = g.five!, picked = STATS.map((s, i) => Math.round((100 * teams[i].players[0].stats[s]) / Math.max(...teams.flatMap((t) => t.players.map((p) => p.stats[s])))));
        expect(done.five).toBe(`${picked.reduce((a, b) => a + b)} of ${most}`);
        expect(summaries(g, { ...noMoves(), overUnder: [1] })).toEqual({ mystery: null, overUnder: null, grid: null, five: null });
        expect(shareText('NBA', 'December 24, 2026', 'https://x', { ...done, grid: null })).toBe(`Game on Paper NBA mini games, December 24, 2026\nMystery player: 1/8\nOver or under: 10/10\nPerfect five: ${done.five}\nhttps://x`);
    });
});

describe('the page', () => {
    const astro = (search = '', on = true) => {
        const set = vi.fn(), headers = new Headers();
        return { set, headers, Astro: { url: new URL(`https://gameonpaper.com/nba/play${search}`), locals: { preview: true, flagOverrides: { 'bball-mini-games': on } }, response: { headers }, cache: { set } } as any };
    };
    const NOW = new Date('2026-12-25T03:00:00Z'); // 10 PM in New York on the 24th
    const reads = () => { vi.spyOn(resource, 'retrievePlaySeasons').mockImplementation(async (l, s) => ROWS[l].filter((r) => r.season <= s)); vi.spyOn(resource, 'retrievePlayBios').mockImplementation(async (l, s) => biosOf(l, s)); };
    test('no page is kept past midnight in New York', async () => {
        reads();
        const a = astro(), r = await prepareMiniGames(a.Astro, 'nba', NOW) as any;
        expect([r.day, r.live]).toEqual([DAY, true]);
        expect(a.set.mock.calls.at(-1)![0].maxAge).toBeLessThanOrEqual(7200);
        expect(a.set.mock.calls.at(-1)![0]).toMatchObject({ swr: 0, tags: ['nba'] });
        const b = astro('?date=2026-12-20');
        expect(await prepareMiniGames(b.Astro, 'nba', NOW)).toMatchObject({ day: '2026-12-20', live: false });
        expect(b.set.mock.calls.at(-1)![0].maxAge).toBeLessThanOrEqual(7200);
        // morning: the season window is the shorter one
        const c = astro('?date=2026-12-20');
        await prepareMiniGames(c.Astro, 'nba', new Date('2026-12-24T14:00:00Z'));
        expect(c.set.mock.calls.at(-1)![0].maxAge).toBe(6 * 60 * 60);
        // midnight came while the tables were read
        const d = astro();
        vi.spyOn(resource, 'retrievePlayBios').mockImplementation(async (l, s) => { await new Promise((done) => setTimeout(done, 20)); return biosOf(l, s); });
        await prepareMiniGames(d.Astro, 'nba', new Date('2026-12-25T04:59:59.999Z'));
        expect(d.headers.get('Cache-Control')).toBe('no-store');
    });
    test('a table with no rows is asked again within the minute, one with rows is kept a day', async () => {
        const read = vi.spyOn(sdv, 'retrieveRowsFrom').mockResolvedValue([]);
        await resource.retrievePlaySeasons('nba', 2026);
        await resource.retrievePlayBios('nba', 2026);
        const ttls = read.mock.calls.map((x) => x[3] as unknown as (body: { data: unknown[] }) => number);
        expect(ttls.map((ttl) => [ttl({ data: [] }), ttl({ data: [{}] })])).toEqual([[60, 86400], [60, 86400]]);
    });
    test('off, or on a day still to come, it is not found; a failed read or a missing table is not kept', async () => {
        reads();
        expect(await prepareMiniGames(astro('', false).Astro, 'nba', NOW)).toEqual({ notFound: true });
        expect(await prepareMiniGames(astro('?date=2026-12-25').Astro, 'nba', NOW)).toEqual({ notFound: true });
        vi.spyOn(resource, 'retrievePlayBios').mockResolvedValue([]);
        const a = astro(), log = vi.spyOn(console, 'error').mockImplementation(() => {});
        await prepareMiniGames(a.Astro, 'nba', NOW);
        expect(a.headers.get('Cache-Control')).toBe('no-store');
        expect(log.mock.calls.at(-1)![0]).toContain('nothing for player_bio');
        vi.spyOn(resource, 'retrievePlaySeasons').mockRejectedValue(new Error('down'));
        expect(await prepareMiniGames(astro().Astro, 'nba', NOW)).toEqual({ unavailable: true });
    });
    test.each(LEAGUES)('%s renders with the first game unplayed', async (league) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
        const html = await container.renderToString(MiniGamesRoute, { props: { data: { league, day: DAY, live: true, games: deal(league, DAY) } }, locals: { league, preview: true, flagOverrides: {} } as any, request: new Request(`https://gameonpaper.com/${league}/play`) });
        expect(html).toContain('Guess 1 of 8');
        expect(html).toContain('December 24, 2026');
        expect(html).toContain(`/${league}/play?date=2026-12-23`);
    });
});
