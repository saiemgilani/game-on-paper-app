// ACC-2026-0549: miles, time zones, rest and body-clock kickoffs. Hawai'i's and Sam Houston's 2025 games (test/fixtures/README.md, cfb-travel-2025.json),
// held to a second calculation in Python: rest from the schedule's own dates, kickoffs through zoneinfo.
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreePart } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Packed = { columns: string[]; rows: unknown[][] };
const raw = JSON.parse(readFileSync(new URL('./fixtures/cfb-travel-2025.json', import.meta.url), 'utf8')) as Record<string, any>;
const unpack = (p: Packed): Row[] => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])));
const TABLES: Record<string, Row[]> = { game_locations: unpack(raw.locations), schedule: unpack(raw.schedule), team_info: unpack(raw.zones) };
/** game, team, miles, days since the last game, the opponent's, kickoff in minutes on the team's clock */
const expected = raw.expected as [number, number, number, number | null, number | null, number][];

const feed = { fail: [] as string[], empty: [] as string[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2025 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_: Row, table: string) => { if (feed.fail.includes(table)) throw new Error('down'); return feed.empty.includes(table) ? [] : TABLES[table]; },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { clockMinutes, clockText, travelBoard, travelGames, travelRow } = await import('../src/utils/travel');
const { prepareTravel } = await import('../src/routes/travel');
const { default: Travel } = await import('../src/components/teamtools/Travel.astro');

const [HAWAII, SAM_HOUSTON] = [62, 2534];
const games = travelGames(TABLES.game_locations as any, TABLES.schedule as any, TABLES.team_info as any), of = (team: number) => games.filter((g) => g.team === team);

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; });
afterEach(() => { vi.restoreAllMocks(); });
async function open(path: string, locals: Row = {}) {
    const cache: Row[] = [], astro = { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any;
    const props = await prepareTravel(astro);
    const page = withoutRoot(await container.renderToString(Travel as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
    expect(shown(page)).not.toMatch(/NaN|undefined|Infinity|\bnull\b|\[object/);
    return { props, page, astro, held: cache.some((c) => c && c.maxAge > 0) };
}
const shown = (h: string) => h.replaceAll('&#39;', "'").replaceAll('&amp;', '&').replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const rowsOf = (h: string, id: string) => (h.slice(h.indexOf(`id="${id}"`)).split('</table>')[0].split('<tbody')[1].match(/<tr[\s\S]*?<\/tr>/g) ?? []).map(shown);

describe('travel games', () => {
    test('miles, rest and kickoffs match the second calculation', () => {
        expect(expected).toHaveLength(25);
        for (const [id, team, miles, days, opponentDays, clock] of expected) {
            const g = games.find((x) => x.id === id && x.team === team)!;
            expect(g.miles, `${id}`).toBeCloseTo(miles, 1);
            // ESPN writes a midnight Eastern kickoff as 11:59 PM
            expect([g.days, g.opponentDays, g.bodyClock], `${id} ${team}`).toEqual([days, opponentDays, clock % 60 === 59 ? clock + 1 : clock]);
        }
    });
    test("Hawai'i's season", () => {
        const r = travelRow(of(HAWAII));
        expect(r).toMatchObject({ games: 13, trips: 5, zones: 16, restEdge: 5, shortWeeks: 0, backToBack: 1, early: 1, unknown: 0 });
        expect(Math.round(r.miles)).toBe(14812);
        expect([r.longest!.opponentName, Math.round(r.longest!.miles!), clockText(r.longest!.bodyClock!)]).toEqual(['Air Force', 3341, '10:00 AM']);
    });
    test('home games moved to another city are trips', () => {
        const own = of(SAM_HOUSTON), moved = own.filter((g) => g.site === 'home');
        expect([own.length, own.every((g) => g.trip)]).toEqual([12, true]);
        expect(moved.map((g) => Math.round(g.miles!))).toEqual(moved.map(() => 67));
        expect(travelRow(own)).toMatchObject({ zones: 8, restEdge: 16, shortWeeks: 2, backToBack: 11, early: 0 });
    });
    test('which way the clock moves', () => {
        const at = (team: number, opponent: number) => of(team).find((g) => g.opponent === opponent)!;
        expect([at(HAWAII, 2005).zones, at(HAWAII, 2005).direction]).toEqual([4, 1]);
        expect([at(SAM_HOUSTON, HAWAII).zones, at(SAM_HOUSTON, HAWAII).direction]).toEqual([5, -1]);
        // across the date line, 19 hours ahead is five zones west
        const far = travelGames([{ ...TABLES.game_locations.find((l) => l.team_id === HAWAII && l.game_id === 401760378), tz_shift_from_home: 19 } as any], TABLES.schedule as any, TABLES.team_info as any);
        expect(far.map((g) => [g.zones, g.direction])).toEqual([[5, -1]]);
    });
    test('an unknown place adds no miles and is counted', () => {
        const unknown = travelGames(TABLES.game_locations.map((l) => (l.game_id === 401760378 ? { ...l, dist_from_home_km: null, tz_shift_from_home: null } : l)) as any, TABLES.schedule as any, TABLES.team_info as any);
        const r = travelRow(unknown.filter((g) => g.team === HAWAII));
        expect([r.trips, r.unknown, r.longest!.opponentName, Math.round(r.miles)]).toEqual([5, 1, 'Colorado State', 14812 - 3341]);
    });
    test('a kickoff to be decided has no body clock', () => {
        expect(travelGames(TABLES.game_locations as any, TABLES.schedule.map((g) => ({ ...g, start_time_tbd: true })) as any, TABLES.team_info as any).every((g) => g.bodyClock === null && !g.early)).toBe(true);
        expect([clockMinutes('soon', 'America/New_York'), clockMinutes('2025-09-27T20:00:00.000Z', 'Nowhere/Else')]).toEqual([null, null]);
        expect([clockText(0), clockText(570), clockText(720), clockText(1435)]).toEqual(['12:00 AM', '9:30 AM', '12:00 PM', '11:55 PM']);
    });
    test('each order puts the most first', () => {
        const value = { miles: (r: Row) => r.miles, zones: (r: Row) => r.zones, rest: (r: Row) => -r.restEdge, short: (r: Row) => r.shortWeeks, trips: (r: Row) => r.backToBack, early: (r: Row) => r.early };
        for (const [sort, of_] of Object.entries(value)) { const v = travelBoard(games, sort as any).map(of_); expect(v, sort).toEqual([...v].sort((a, b) => b - a)); }
    });
});

describe('the page', () => {
    test('the board, and one team', async () => {
        const board = await open('/travel?season=1900&sort=toString');
        expect([board.props.season, board.props.sort, board.held]).toEqual([2025, 'miles', true]);
        expect(rowsOf(board.page, 'travel-table')[0]).toContain("Hawai'i 14,812 16 +5 0 1 1 5 of 13 at Air Force 3,341");
        const team = await open(`/preview/travel?season=2025&team=${HAWAII}`), rows = rowsOf(team.page, 'travel-games');
        expect(rows).toHaveLength(13);
        expect(rows.find((r) => r.includes('Air Force'))).toBe('Sep 27 at Air Force W 44-35 3,341 4 east 7 7 10:00 AM Early kickoff');
        expect(team.page).toContain('href="/preview/game/401760378"');
        expect((await open('/travel?team=1')).props.team).toBeNull();
    });
    test('a season without a schedule is empty; places missing from one with games is a failure', async () => {
        feed.empty = ['schedule', 'game_locations'];
        const none = await open('/travel');
        expect([none.astro.response.status, none.page.includes('id="travel-empty"')]).toEqual([200, true]);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const broken of [{ fail: [], empty: ['game_locations'] }, { fail: ['schedule'], empty: [] }, { fail: [], empty: ['team_info'] }]) {
            Object.assign(feed, broken);
            const down = await open('/travel');
            expect([down.astro.response.status, down.astro.response.headers.get('Retry-After'), down.held, down.page.includes('id="travel-unavailable"')]).toEqual([503, '60', false, true]);
        }
    });
    test('a partial or conflicting location feed cannot publish a cached leaderboard', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const locations = TABLES.game_locations;
        const target = locations.find(r => r.game_id === 401760378 && r.team_id === HAWAII)!;
        const rest = locations.filter(row => row !== target);
        try {
            for (const bad of [rest, [...locations, target], [...rest, { ...target, opponent_id: SAM_HOUSTON }],
                [...rest, { ...target, dist_from_home_km: -1 }]]) {
                TABLES.game_locations = bad;
                const down = await open('/travel');
                expect([down.astro.response.status, down.held]).toEqual([503, false]);
            }
        } finally {
            TABLES.game_locations = locations;
        }
    });
    test('neither duplicate games nor missing upcoming trips can enter season totals', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { schedule, game_locations: locations } = TABLES;
        const [first, ...rest] = schedule;
        try {
            TABLES.schedule = [...schedule, { ...first, game_id: String(first.game_id) }];
            const duplicate = await open('/travel');
            expect([duplicate.astro.response.status, duplicate.held]).toEqual([503, false]);
            TABLES.schedule = [{ ...first, completed: false, home_points: null, away_points: null }, ...rest];
            expect((await open('/travel')).held).toBe(true);
            TABLES.game_locations = locations.filter(row => row.game_id !== first.game_id);
            const partial = await open('/travel');
            expect([partial.astro.response.status, partial.held]).toEqual([503, false]);
        } finally {
            TABLES.schedule = schedule;
            TABLES.game_locations = locations;
        }
    });
});

test('once Plus opened, a reader without it gets five teams, whatever the address asks', async () => {
    const whole = await open('/travel?season=2025'), free = await open(`/travel?season=2025&team=${HAWAII}&sort=zones`, { ...PLUS_OPEN });
    checkFreePart(free.page, whole.page, 'travel-plus', 'travel-table');
    expect([free.held, free.props.team, free.props.sort]).toEqual([true, null, 'miles']);
    expect(free.page).not.toContain('id="travel-games"');
});
