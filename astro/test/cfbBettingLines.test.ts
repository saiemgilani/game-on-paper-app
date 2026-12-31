// Our lines beside the market's (/lines, 'cfb-line-board') and records against the spread (/against-the-spread, 'cfb-betting-record') on every game of
// 2024 and 2026 between two FBS teams (test/fixtures/README.md, cfb-betting-lines.json.gz), held to a second calculation in Python (`oracle`) made of
// joins and window functions where the site walks the season.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreePart, tableRows } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Three = [right: number, wrong: number, push: number];
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-betting-lines.json.gz', import.meta.url))).toString()) as Record<string, any>;
interface Kind { picks: Three; miss: number[]; gaps: Three[] }
const oracle = raw.oracle as {
    games: Record<string, [margin: number, total: number]>; records: Record<string, { spread: Kind; total: Kind; winners: Three }>;
    teams: Record<string, Record<string, [number, number, ...Three[]]>>; situations: Record<string, [number, number, Three, Three][]>; sides: number;
};
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, p.rows.map((r: unknown[]) => Object.fromEntries(p.columns.map((c: string, i: number) => [c, r[i]])))]));

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[] };
/** The Data API's filters, on the columns the fixture has. */
const matches = (r: Row, q: Row) => Object.entries(q).every(([k, v]) => {
    const [, name, op] = /^(.*?)(__gte|__lte)?$/.exec(k)!;
    if (name === 'fbs_participant') return r.home_division === 'fbs' || r.away_division === 'fbs';
    if (!(name in r)) return true;
    return op === '__gte' ? Number(r[name]) >= Number(v) : op === '__lte' ? Number(r[name]) <= Number(v) : String(r[name]) === String(v);
});
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        if (feed.fail.includes(table)) throw new Error('down');
        return feed.empty.includes(table) ? [] : (DATA[table] ?? []).filter((r) => matches(r, query));
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { BREAK_EVEN, LINES_HELD_OUT, lineBoard, spreadText, totalText } = await import('../src/utils/lineBoard');
const { gameState } = await import('../src/utils/unitBattles');
const { bowlRows } = await import('../src/utils/bowlLines');
const { BET_SPLITS, betRows, betSides, betSituations, sortBets } = await import('../src/utils/bettingRecord');
const { default: MODEL } = await import('../src/static/game-totals-model.json');
const { prepareBets, prepareLines } = await import('../src/routes/lineBoard');
const { default: Lines } = await import('../src/components/teamtools/LineBoard.astro');
const { default: Bets } = await import('../src/components/teamtools/BettingRecord.astro');

const NOW = Date.parse('2026-12-24T12:00:00Z');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; vi.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string) {
    const cache: Row[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (Page: unknown, props: unknown, path: string) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);
const of = (table: string, season: number) => DATA[table].filter((r) => r.season === season) as any[];
/** matchup_line with the season's other bowls, as the reads put them together. */
const lined = (season: number) => [...of('matchup_line', season), ...bowlRows(of('matchup_line', season), of('schedule', season), of('betting_lines', season))] as any[];
const fbs = (season: number) => of('schedule', season).filter((r) => r.home_division === 'fbs' && r.away_division === 'fbs');
const board = (season: number, now = NOW, games = lined(season)) =>
    lineBoard({ games, ratings: of('ratings_weekly', season), lastRatings: of('ratings_weekly', season - 1), scores: fbs(season), lastScores: fbs(season - 1) }, now)!;
const three = (t: { w: number; l: number; p: number }) => [t.w, t.l, t.p];
const sides = (...seasons: number[]) => betSides(seasons.flatMap(lined), seasons.flatMap((s) => of('schedule', s)).filter((r) => r.completed), DATA.head_coach_stints as any);
const PAGES = [['/lines', Lines, prepareLines], ['/against-the-spread', Bets, prepareBets]] as const;
const show = async (path: string) => {
    const [, Page, prepare] = PAGES.find(([p]) => path.split('?')[0] === p)!, { astro, cache } = request(path), props = await prepare(astro);
    return { props: props as any, astro, cache, page: await html(Page, props, path) };
};

describe('our numbers', () => {
    test.each([2024, 2026])('every margin, total, pick and record of %i agrees with the second calculation', (season) => {
        const b = board(season), games = b.weeks.flatMap((w) => w.games), o = oracle.records[season];
        expect(games).toHaveLength(season === 2024 ? 798 : 783);
        for (const g of games) {
            expect(-g.spread.ours).toBeCloseTo(oracle.games[g.id][0], 3);
            expect(g.total.ours).toBeCloseTo(oracle.games[g.id][1], 3);
        }
        for (const kind of ['spread', 'total'] as const) {
            expect(three(b.record[kind])).toEqual(o[kind].picks);
            expect(b.gaps.map((g) => three(g[kind]))).toEqual(o[kind].gaps);
            const m = b.misses[kind]!;
            [m.games, m.open, m.close, m.ours].forEach((v, i) => expect(v).toBeCloseTo(o[kind].miss[i], 3));
        }
        expect([b.record.winners.ours, b.record.winners.close, b.record.winners.games]).toEqual(o.winners);
        // the weeks add up to the season
        for (const kind of ['spread', 'total'] as const) expect(b.weeks.reduce((n, w) => n + w.record[kind].w, 0)).toBe(b.record[kind].w);
    });
    test('the close beats us, and the page never claims otherwise', () => {
        expect(LINES_HELD_OUT.total.versus.close[0]).toBeGreaterThan(0);
        expect(LINES_HELD_OUT.spread.miss).toBeGreaterThan(LINES_HELD_OUT.spread.close);
        const [w, l] = LINES_HELD_OUT.spread.picks, [tw, tl] = LINES_HELD_OUT.total.picks;
        for (const rate of [w / (w + l), tw / (tw + tl)]) expect(rate).toBeLessThan(BREAK_EVEN);
        // the gates the fit had to pass
        for (const k of ['average', 'matchup_page'] as const) { const [gain, se] = MODEL.record.total.versus[k]; expect(gain + 2 * se).toBeLessThan(0); }
    });
    test('a number uses nothing from its own game or later', () => {
        const before = board(2024).weeks.find((w) => w.key === '8')!.games;
        const cut = Date.parse('2024-10-15T00:00:00Z');
        const later = (r: Row) => Date.parse(r.start_date) > cut;
        const changed = lineBoard({
            games: lined(2024).map((g) => (later(g) ? { ...g, home_points: 99, away_points: 0 } : g)),
            ratings: of('ratings_weekly', 2024).map((r) => (r.through_week >= 8 ? { ...r, adj_net: 9, adj_off_epa: 9, off_pace: 200 } : r)), lastRatings: of('ratings_weekly', 2023),
            scores: fbs(2024).map((g) => (later(g) ? { ...g, home_points: 99, away_points: 0 } : g)), lastScores: fbs(2023),
        }, NOW)!.weeks.find((w) => w.key === '8')!.games;
        expect(before.length).toBeGreaterThan(40);
        const numbers = (games: typeof before) => new Map(games.map((g) => [g.id, [g.spread.ours, g.total.ours, g.chance]]));
        expect(numbers(changed)).toEqual(numbers(before));
    });
    test('grades: the side of the close, a push, and none before the final', () => {
        const [game] = of('matchup_line', 2024).filter((g) => g.week === 8);
        const one = (over: Row) => board(2024, NOW, [{ ...game, ...over }]).weeks[0].games[0];
        const ours = one({}), margin = -ours.spread.ours;
        // the home team's spread is a point kinder than ours, so ours takes the home team; it wins by exactly that number, by more, by less
        const spread = -(Math.floor(margin) - 1), by = -spread;
        const score = (m: number) => ({ spread, home_points: 40 + m, away_points: 40 });
        expect(one(score(by)).spread).toMatchObject({ pick: 'home', grade: 'push' });
        expect(one(score(by + 1)).spread).toMatchObject({ pick: 'home', grade: 'right' });
        expect(one(score(by - 1)).spread).toMatchObject({ pick: 'home', grade: 'wrong' });
        expect(one({ over_under: 10, home_points: 7, away_points: 0 }).total).toMatchObject({ pick: 'over', grade: 'wrong' });
        expect(one({ over_under: 90, home_points: 7, away_points: 0 }).total).toMatchObject({ pick: 'under', grade: 'right' });
        expect(one({ home_points: null, away_points: null }).spread.grade).toBeNull();
        expect(one({ spread: null }).spread).toMatchObject({ close: null, pick: null, grade: null });
        expect(board(2024, NOW, [{ ...game, spread: null, over_under: null }])).toBeNull();
    });
    test('the bowls still to come lead and carry no grade; the canceled game of 2024 is left out', () => {
        const b = board(2026), next = b.weeks.flatMap((w) => w.games).filter((g) => g.state === 'next');
        expect(b.current).toBe(b.weeks.at(-1)!.key);
        expect(next).toHaveLength(4);
        for (const g of next) expect([g.spread.grade, g.total.grade]).toEqual([null, null]);
        expect(b.weeks.at(-1)!.games.slice(0, 4).every((g) => g.state === 'next')).toBe(true);
        expect(board(2024).weeks.flatMap((w) => w.games).some((g) => g.id === 401640992)).toBe(false);
    });
    test('the bowls matchup_line leaves out are priced from the sportsbooks, once each', () => {
        const have = of('matchup_line', 2024), added = bowlRows(have, of('schedule', 2024), of('betting_lines', 2024));
        expect(added).toHaveLength(35);
        expect(new Set([...have, ...added].map((g) => g.game_id)).size).toBe(have.length + added.length);
        // with the table's own row taken away, the books give back the same numbers
        const own = have.filter((g) => g.season_type === 'postseason'), again = bowlRows([], of('schedule', 2024), of('betting_lines', 2024));
        expect(own).toHaveLength(11);
        for (const g of own) for (const k of ['spread', 'spread_open', 'over_under', 'over_under_open'] as const) expect(again.find((r) => r.game_id === g.game_id)![k]).toBeCloseTo(g[k], 6);
        expect(again.find((r) => r.home_team_id === 153 || r.away_team_id === 153)).toMatchObject({ season: 2024, season_type: 'postseason' });
    });
    test('a sportsbook listed under two spellings counts once, as in matchup_line', () => {
        const own = DATA.playoff_2025, books = DATA.playoff_2025_books as any[], priced = bowlRows([], of('schedule', 2025), books);
        expect(own).toHaveLength(11);
        expect(new Set(books.map((r) => r.book))).toEqual(new Set(['Bovada', 'DraftKings', 'Draft Kings']));
        for (const g of own) for (const k of ['spread', 'spread_open', 'over_under', 'over_under_open'] as const) expect(priced.find((r) => r.game_id === g.game_id)![k], `${g.game_id} ${k}`).toBeCloseTo(g[k], 6);
    });
    test('a 0-0 score is a game that was not played', () => {
        const at = (home_points: number | null, away_points: number | null, start_date = '2026-12-01') => gameState({ start_date, home_points, away_points }, NOW);
        expect([at(0, 0), at(3, 0), at(null, null), at(null, null, '2026-12-28'), at(0, 0, '2026-12-28')]).toEqual(['none', 'final', 'none', 'next', 'next']);
    });
    test('how numbers are written', () => {
        expect([-6.5, 3, 0, -0.001, -34.166667].map((v) => spreadText(v))).toEqual(['-6.5', '+3', 'PK', 'PK', '-34.17']);
        expect([spreadText(-6.26, 1), totalText(52.504, 1), totalText(48)]).toEqual(['-6.3', '52.5', '48']);
    });
});

describe('records', () => {
    test.each([['2024', [2024]], ['2026', [2026]], ['all', [2024, 2026]]] as const)('every team and situation of %s agrees with the second calculation', (key, seasons) => {
        const s = sides(...seasons), rows = betRows(s, 'team');
        expect(rows).toHaveLength(Object.keys(oracle.teams[key]).length);
        for (const r of rows) {
            const [games, edge, ats, totals, ...splits] = oracle.teams[key][r.key];
            expect(r.games).toBe(games);
            expect(r.edge).toBeCloseTo(edge, 6);
            expect([r.ats, r.totals, ...Object.keys(BET_SPLITS).map((k) => r.splits[k as keyof typeof BET_SPLITS])].map(three), r.label).toEqual([ats, totals, ...splits]);
        }
        betSituations(s).forEach((r, i) => {
            const [games, edge, ats, totals] = oracle.situations[key][i];
            expect([r.games, three(r.ats), three(r.totals)], r.label).toEqual([games, ats, totals]);
            expect(r.edge).toBeCloseTo(edge, 6);
        });
        expect(betSituations(s)).toHaveLength(oracle.situations[key].filter(([n]) => n).length);
    });
    test("one side's record is the other's reversed", () => {
        const s = sides(2024, 2026), sum = (k: 'w' | 'l') => betRows(s, 'team').reduce((n, r) => n + r.ats[k], 0);
        expect(s).toHaveLength(oracle.sides);
        expect(sum('w')).toBe(sum('l'));
        expect(s.reduce((n, x) => n + x.edge!, 0)).toBeCloseTo(0, 6);
    });
    test('a coach has only the games coached', () => {
        const rows = betRows(sides(2024), 'coach'), by = (name: string) => rows.find((r) => r.label === name)!;
        const unc = betRows(sides(2024), 'team').find((r) => r.key === '153')!;
        expect(by('Freddie Kitchens').games).toBe(1);
        expect(by('Mack Brown').games).toBe(unc.games - 1);
        expect(three(by('Mack Brown').ats).map((v, i) => v + three(by('Freddie Kitchens').ats)[i])).toEqual(three(unc.ats));
        expect(betRows(sides(2024), 'coach', 2).some((r) => r.label === 'Freddie Kitchens')).toBe(false);
    });
    test('sorting puts rows without the column last, both ways', () => {
        const rows = betRows(sides(2026), 'team');
        for (const asc of [true, false]) {
            const rates = sortBets(rows, 'ranked', asc).map((r) => r.splits.ranked).map((t) => (t.w + t.l ? t.w / (t.w + t.l) : null));
            const known = rates.filter((v) => v !== null);
            expect(rates.slice(0, known.length)).toEqual(known);
            expect(known).toEqual([...known].sort((a, b) => (asc ? a - b : b - a)));
        }
    });
});

describe('the pages', () => {
    test.each(['/lines', '/lines?season=2024&week=1', '/lines?season=2024&week=postseason', '/against-the-spread', '/against-the-spread?season=2024&by=coach', '/against-the-spread?season=all&by=situation', '/against-the-spread?season=all&by=coach', '/against-the-spread?conference=SEC&sort=edge&dir=asc'])('%s renders whole and is cached', async (path) => {
        const { page, cache, astro } = await show(path);
        expect(astro.response.status).toBe(200);
        expect(held(cache)).toBe(true);
        expect(shown(page)).not.toMatch(/NaN|undefined|null|Infinity|\[object/);
        expect(page).toContain('data-flag="cfb-');
    });
    test('/lines: two rows a game, our side bold and marked, and the season record', async () => {
        const { props, page } = await show('/lines?season=2024&week=8'), games = props.week.games;
        expect(page.match(/<tbody data-game=/g)).toHaveLength(games.length);
        const [g] = games.filter((x: any) => x.spread.grade === 'right'), own = page.split(`data-game="${g.id}"`)[1].split('</tbody>')[0];
        const row = own.split('</tr>')[g.spread.pick === 'home' ? 1 : 0], ours = spreadText((g.spread.pick === 'home' ? 1 : -1) * g.spread.ours, 1);
        expect(row).toContain(`<strong>${ours}</strong>`);
        expect(row).toContain('✓');
        const text = shown(page), [w, l, p] = oracle.records[2024].spread.picks;
        expect(text).toContain(`2024 season ${w}-${l}-${p} `);
        expect(text).toContain('These are measurements, not betting advice.');
    });
    test('/against-the-spread: sort links flip, the picks stay in the address', async () => {
        const { page } = await show('/against-the-spread?season=2024&conference=SEC');
        expect(page).toMatch(/aria-sort="descending"/);
        expect(page).toContain('/against-the-spread?season=2024&amp;conference=SEC&amp;dir=asc');
        expect(page.match(/<tr data-row=/g)).toHaveLength(16);
    });
    test('coaches are read only for the coach view', async () => {
        await show('/against-the-spread');
        expect(feed.calls.some((c) => c.table === 'head_coach_stints')).toBe(false);
        await show('/against-the-spread?by=coach&season=2024');
        expect(feed.calls.some((c) => c.table === 'head_coach_stints')).toBe(true);
    });
    test.each(['/lines', '/against-the-spread'])('%s: a failed read answers 503 and is never cached', async (path) => {
        for (const table of path === '/lines' ? ['matchup_line', 'betting_lines', 'ratings_weekly', 'schedule'] : ['matchup_line', 'betting_lines', 'schedule']) {
            feed.fail = [table];
            const { astro, cache, page } = await show(path);
            expect(astro.response.status, table).toBe(503);
            expect(held(cache)).toBe(false);
            expect(shown(page)).toContain('temporarily unavailable');
        }
        feed.fail = []; feed.empty = ['schedule'];
        expect((await show(path)).astro.response.status).toBe(503);
    });
    test.each(['/lines', '/against-the-spread'])('%s: a season with no lines says so', async (path) => {
        feed.empty = ['matchup_line'];
        const { page, astro } = await show(path);
        expect(astro.response.status).toBe(200);
        expect(shown(page)).toMatch(/No 2026 (lines|game with a line has finished) ?/);
    });
});

describe('once Plus opened, a reader without it', () => {
    const free = async (path: string) => {
        const [, Page, prepare] = PAGES.find(([p]) => path.split('?')[0] === p)!, r = request(path);
        r.astro.locals = { ...PLUS_OPEN };
        const props = await prepare(r.astro) as any;
        expect(held(r.cache)).toBe(true);
        return { props, page: await html(Page, props, path) };
    };
    test('/lines: a graded week whole, and no game still to come', async () => {
        const past = await free('/lines?season=2024&week=8');
        expect(past.page).toBe((await show('/lines?season=2024&week=8')).page);
        const now = await free('/lines'), whole = await show('/lines');
        expect(whole.props.week.games.some((g: any) => g.state !== 'final')).toBe(true);
        checkFreePart(now.page, whole.page, 'lines-plus');
        for (const w of now.props.board.weeks) for (const g of w.games) expect(g.state, g.id).toBe('final');
    });
    test('/against-the-spread: team records, without situations or coaches', async () => {
        const team = '/against-the-spread?season=2024', one = await free(`${team}&sort=home`), whole = await show(team);
        checkFreePart(one.page, whole.page, 'bets-plus');
        expect(tableRows(one.page, 'bets-table')).toHaveLength(tableRows(whole.page, 'bets-table').length);
        expect(one.props.board.rows.every((r: any) => r.splits === null)).toBe(true);
        for (const by of ['coach', 'situation']) {
            const { props, page } = await free(`${team}&by=${by}`);
            checkFreePart(page, whole.page, 'bets-plus');
            expect([props.board.rows, props.board.situations]).toEqual([[], []]);
            expect(page).not.toMatch(/id="bets-(table|situations)"/);
        }
    });
});
