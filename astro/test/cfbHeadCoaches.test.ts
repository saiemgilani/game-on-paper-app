// ACC-2026-0573 to 0576: head coaches by wins above expected, records and careers, side by side, and the last three seasons. Real rows of four teams'
// 2024 and 2025 seasons (test/fixtures/README.md, cfb-head-coaches.json). Each game's chance is held to the fitting script's own, in Python.
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { NFL_COACHES, NFL_COACH_FIRST_SEASON, nflCareer, nflRecord, nflTotal, type NflStintRow } from '../src/utils/coachNfl';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreePart } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type LeaderSort = import('../src/utils/headCoaches').LeaderSort;
type Packed = { columns: string[]; rows: unknown[][] };
const raw = JSON.parse(readFileSync(new URL('./fixtures/cfb-head-coaches.json', import.meta.url), 'utf8')) as Record<string, any>;
const unpack = (p: Packed): Row[] => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])));
const TABLES: Record<string, Row[]> = { head_coach_stints: unpack(raw.stints), schedule: unpack(raw.games), team_talent: unpack(raw.talent), team_summaries: unpack(raw.net), coach_careers: unpack(raw.careers) };
/** game, team, the script's chance, won */
const expected = raw.expected as [number, number, number, number][];

const NFL = unpack(JSON.parse(readFileSync(new URL('./fixtures/nfl-head-coach-stints.json', import.meta.url), 'utf8')) as Packed) as unknown as NflStintRow[];
const feed = { nfl: false, fail: [] as string[], empty: [] as string[] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (source: Row, table: string, query: Row = {}) => {
        if (source.schema === 'nfl') { if (feed.nfl) throw new Error('down'); return NFL; }
        if (feed.fail.includes(table)) throw new Error('down');
        if (feed.empty.includes(table)) return [];
        const rows = TABLES[table].filter((r) => !query.season__gte || (r.season >= Number(query.season__gte) && r.season <= Number(query.season__lte)));
        // the schedule is read in spans of seasons and an empty span is a failure; the fixture holds two seasons, so an older span repeats a game, which counts once
        return rows.length ? rows : TABLES[table].slice(0, 1);
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const styles = { fail: false };
vi.mock('../src/resources/sdv/tendencies', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv/tendencies')>()),
    retrieveCoachCareers: async () => { if (styles.fail) throw new Error('down'); return TABLES.coach_careers; },
}));

const { aboveBoard, beforeThem, career, coachGames, coachNames, LEADER_SORTS, compareLines, comparePicks, leaderSort, leaders, measure, rateFloor, recentBoard, record, signed, winChance } = await import('../src/utils/headCoaches');
const { prepareCoachCareer, prepareCoachCompare, prepareCoachRecent, prepareCoachRecords, prepareCoachWins } = await import('../src/routes/headCoaches');
const { default: Wins } = await import('../src/components/teamtools/CoachWins.astro');
const { default: Records } = await import('../src/components/teamtools/CoachRecords.astro');
const { default: Career } = await import('../src/components/teamtools/CoachCareer.astro');
const { default: Compare } = await import('../src/components/teamtools/CoachCompare.astro');
const { default: Recent } = await import('../src/components/teamtools/CoachRecent.astro');

const tables = { stints: TABLES.head_coach_stints, games: TABLES.schedule, talent: TABLES.team_talent, net: TABLES.team_summaries } as any;
const all = coachGames(tables);
const [INDIANA, OLE_MISS, NORTH_CAROLINA, PENN_STATE] = [84, 145, 153, 213];

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.nfl = false; feed.fail = []; feed.empty = []; styles.fail = false; });
afterEach(() => { vi.restoreAllMocks(); });

function request(path: string, params: Row = {}) {
    const cache: Row[] = [];
    return { astro: { params, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (Page: any, props: unknown, path = '/', locals: Row = {}) =>
    withoutRoot(await container.renderToString(Page, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb', ...locals } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replaceAll('&amp;', '&').replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const part = (h: string, id: string) => { const at = h.indexOf(`id="${id}"`); expect(at, id).toBeGreaterThan(0); const tag = /<(\w+)[^<]*$/.exec(h.slice(0, at))![1]; return h.slice(at, h.indexOf(`</${tag}>`, at)); };
const rowsOf = (h: string, id: string) => (part(h, id).replace(/<thead[\s\S]*?<\/thead>/, '').match(/<tr[\s\S]*?<\/tr>/g) ?? []).map(shown);
const clean = (h: string) => expect(shown(h)).not.toMatch(/NaN|undefined|Infinity|\bnull\b|\[object/);
const held = (cache: Row[]) => cache.some((c) => c && c.maxAge > 0);

describe('games, coaches and chances', () => {
    test("every game's chance is the fitting script's", () => {
        expect(expected).toHaveLength(all.length);
        for (const [id, team, chance, won] of expected) {
            const g = all.find((x) => x.id === id && x.team === team)!;
            expect(g.chance, `${id} ${team}`).toBeCloseTo(chance, 5);
            expect(g.won).toBe(won === 1);
        }
    });
    test('records are the ones on the field, split where the coach changed', () => {
        const of = (team: number, season: number) => [...new Set(all.filter((g) => g.team === team && g.season === season).map((g) => g.coach))]
            .map((coach) => `${coach} ${record({ wins: all.filter((g) => g.team === team && g.season === season && g.coach === coach && g.won).length, losses: all.filter((g) => g.team === team && g.season === season && g.coach === coach && !g.won).length })}`);
        expect(of(INDIANA, 2024)).toEqual(['Curt Cignetti 11-2']);
        expect(of(INDIANA, 2025)).toEqual(['Curt Cignetti 16-0']);
        expect(of(OLE_MISS, 2025)).toEqual(['Lane Kiffin 11-1', 'Pete Golding 2-1']);
        expect(of(PENN_STATE, 2025)).toEqual(['James Franklin 3-3', 'Terry Smith 4-3']);
        expect(of(NORTH_CAROLINA, 2025)).toEqual(['Bill Belichick 4-8']);
        expect(all.filter((g) => g.interim).every((g) => ['Terry Smith', 'Freddie Kitchens'].includes(g.coach))).toBe(true);
    });
    test('a game listed twice counts once, and a stint may name either copy', () => {
        const last = tables.stints.find((s: Row) => s.team_id === INDIANA && s.season === 2024), game = tables.games.find((g: Row) => g.game_id === last.last_game_id);
        const twice = coachGames({ ...tables, games: [...tables.games, { ...game, game_id: 999999999 }], stints: tables.stints.map((s: Row) => (s === last ? { ...s, last_game_id: 999999999 } : s)) });
        expect(twice).toEqual(all);
    });
    test('a stint whose games are not in the schedule names no game', () => {
        expect(coachGames({ ...tables, stints: tables.stints.map((s: Row) => ({ ...s, first_game_id: 1 })) })).toEqual([]);
    });
    test('no talent number, no chance: the game still counts in the record', () => {
        const without = coachGames({ ...tables, talent: tables.talent.map((r: Row) => (r.team_id === INDIANA ? { ...r, talent_composite: 0 } : r)) }).filter((g) => g.team === INDIANA);
        expect(without).toHaveLength(29);
        expect(without.every((g) => g.chance === null && g.favored === null)).toBe(true);
        expect(measure(without)).toBeNull();
    });
    test('more talent, a weaker opponent and home each raise the chance', () => {
        const even = winChance(0, 0, 0, false);
        expect(winChance(1, 0, 0, false)).toBeGreaterThan(even);
        expect(winChance(0, 1, 0, false)).toBeLessThan(even);
        expect(winChance(0, 0, 1, false)).toBeGreaterThan(even);
        expect(winChance(0, 5, 0, true)).toBe(winChance(0, 0, 0, true));
    });
});

describe('boards', () => {
    test('wins above expected are the wins less the chances, against the script', () => {
        for (const r of aboveBoard(all, 2025)) {
            const own = expected.filter(([id, team]) => all.some((g) => g.id === id && g.team === team && g.coach === r.coach && g.season === 2025));
            expect(r.measure.games).toBe(own.length);
            expect(r.measure.above).toBeCloseTo(own.reduce((a, [, , p, won]) => a + won - p, 0), 4);
        }
        // Franklin, Smith and Golding are short of eight games at a school in 2025
        expect(aboveBoard(all, 2025).map((r) => r.coach)).toEqual(['Curt Cignetti', 'Lane Kiffin', 'Bill Belichick']);
        // a career needs 24
        expect(aboveBoard(all, null).map((r) => r.coach)).toEqual(['Curt Cignetti', 'Lane Kiffin']);
        const rates = aboveBoard(all, 2025, 'rate').map((r) => r.measure.per12);
        expect(rates).toEqual([...rates].sort((a, b) => b - a));
    });
    test('the coach before is the last one with eight games, never an interim', () => {
        const before = beforeThem(all);
        expect([...before.keys()]).toEqual(['Bill Belichick']);
        const [b] = before.get('Bill Belichick')!, rate = (coach: string) => measure(all.filter((g) => g.coach === coach))!.per12;
        expect(b).toMatchObject({ team: NORTH_CAROLINA, from: 2025, coach: 'Mack Brown' });
        expect(b.gap).toBeCloseTo(rate('Bill Belichick') - rate('Mack Brown'), 10);
    });
    test('leaders: order, span, coaching now and the floor for a win rate', () => {
        const both = { from: 2024, to: 2025, active: false, sort: 'wins' } as const;
        expect(leaders(all, both).slice(0, 3).map((r) => [r.coach, record(r.all)])).toEqual([['Curt Cignetti', '27-2'], ['Lane Kiffin', '21-4'], ['James Franklin', '16-6']]);
        expect(leaders(all, { ...both, active: true }).map((r) => r.coach).sort()).toEqual(['Bill Belichick', 'Curt Cignetti', 'Pete Golding', 'Terry Smith']);
        expect(rateFloor({ from: 2025, to: 2025 })).toBe(8);
        expect(rateFloor({ from: 2004, to: 2025 })).toBe(36);
        expect(leaders(all, { from: 2025, to: 2025, active: false, sort: 'rate' }).map((r) => r.coach)).toEqual(['Curt Cignetti', 'Lane Kiffin', 'Bill Belichick']);
    });
    test('leaders: every number column orders, most first, and only the win rate has a floor of games', () => {
        const by = (sort: LeaderSort) => leaders(all, { from: 2024, to: 2025, active: false, sort });
        const value: Record<LeaderSort, (r: ReturnType<typeof leaders>[number]) => number> = {
            wins: (r) => r.all.wins, losses: (r) => r.all.losses, rate: (r) => r.all.wins / (r.all.wins + r.all.losses), seasons: (r) => r.seasons, ranked: (r) => r.ranked.wins, bowls: (r) => r.bowls.wins,
        };
        for (const sort of Object.keys(LEADER_SORTS) as LeaderSort[]) {
            const values = by(sort).map(value[sort]);
            expect(values, sort).toEqual([...values].sort((a, b) => b - a));
            if (sort !== 'rate') expect(by(sort), sort).toHaveLength(by('wins').length);
        }
        // James Franklin and Pete Golding are both 2-1 in bowls: the better record in all goes first
        expect(by('bowls').map((r) => [r.coach, record(r.bowls), record(r.all)]).slice(0, 3)).toEqual([['Curt Cignetti', '3-1', '27-2'], ['James Franklin', '2-1', '16-6'], ['Pete Golding', '2-1', '2-1']]);
        expect(['ranked', 'nope', 'toString', null].map(leaderSort)).toEqual(['ranked', 'wins', 'wins', 'wins']);
    });
    test('NFL seasons: every named coach has some, on a team the site knows, and Jim Mora is the son', () => {
        for (const coach of NFL_COACHES.keys()) {
            const teams = nflCareer(NFL, coach);
            expect(teams.length, coach).toBeGreaterThan(0);
            expect(Math.min(...teams.map((t) => t.from)), coach).toBeGreaterThanOrEqual(NFL_COACH_FIRST_SEASON);
        }
        // one name on both sides but for two, so no coach can point at another's record
        expect([...NFL_COACHES].filter(([college, nfl]) => college !== nfl)).toEqual([['Herm Edwards', 'Herman Edwards'], ['Jim Mora', 'Jim Mora, Jr.']]);
        const text = (coach: string) => nflCareer(NFL, coach).map((t) => `${t.name} ${t.from}-${t.to} ${nflRecord(t)}`);
        expect(text('Jim Mora')).toEqual(['Seattle Seahawks 2009-2009 5-11', 'Atlanta Falcons 2004-2006 27-23']);
        expect(text('Nick Saban')).toEqual(['Miami Dolphins 2005-2006 15-17']);
        expect(text('Mike Riley')).toEqual(['San Diego Chargers 1999-2001 14-34']);
        expect(nflRecord(nflTotal(nflCareer(NFL, 'Bill Belichick')))).toBe('333-178');
        expect(nflRecord(nflTotal(nflCareer(NFL, 'Jim Harbaugh')))).toMatch(/^\d+-\d+-1$/);
        expect(nflCareer(NFL, 'Curt Cignetti')).toEqual([]);
        // a season before the site's first has no page to link
        expect(nflCareer(NFL, 'Bill Belichick').flatMap((t) => t.seasons.map((s) => [s.season, s.linked])).filter(([s]) => s === 1995 || s === 2023)).toEqual([[2023, true], [1995, false]]);
    });
    test('a career by school and season adds up', () => {
        const c = career(all, 'curt-cignetti')!;
        expect([record(c.all), record(c.bowls), c.current, c.from, c.to]).toEqual(['27-2', '3-1', true, 2024, 2025]);
        expect(c.schools[0].seasons.map((s) => [s.season, record(s.all)])).toEqual([[2025, '16-0'], [2024, '11-2']]);
        expect(c.home.wins + c.away.wins).toBeLessThanOrEqual(c.all.wins);
        expect(career(all, 'terry-smith')!.schools[0].seasons[0].interim).toBe(true);
        expect(career(all, 'nobody')).toBeNull();
    });
    test('the last three seasons are of the coach on the job now', () => {
        const { seasons, rows } = recentBoard(all);
        expect(seasons).toEqual([2025, 2024]);
        expect(rows.map((r) => [r.coach, r.since, record(r.all)])).toEqual(expect.arrayContaining([['Curt Cignetti', 2024, '27-2'], ['Pete Golding', 2025, '2-1'], ['Terry Smith', 2025, '4-3'], ['Bill Belichick', 2025, '4-8']]));
        expect(rows).toHaveLength(4);
    });
    test('compare: at most four known coaches, by season or by year on the job', () => {
        expect(comparePicks(['Curt Cignetti', 'curt-cignetti', 'nobody', ''], all)).toEqual({ picks: [{ coach: 'Curt Cignetti', slug: 'curt-cignetti' }], dropped: 1 });
        expect(comparePicks(coachNames(all).map((n) => n.coach), all).picks).toHaveLength(4);
        const by = (kind: 'season' | 'year') => compareLines(all, ['Curt Cignetti', 'Bill Belichick', 'Terry Smith'], kind).map((l) => [l.key, ...l.cells.map((c) => c && record(c.all))]);
        expect(by('season')).toEqual([[2025, '16-0', '4-8', '4-3'], [2024, '11-2', null, null]]);
        // an interim spell is no year on the job
        expect(by('year')).toEqual([[1, '11-2', '4-8', null], [2, '16-0', null, null]]);
    });
    test('a number that rounds to zero has no sign', () => { expect([signed(0.04), signed(-0.04), signed(1.25), signed(-2)]).toEqual(['0.0', '0.0', '+1.3', '-2.0']); });
});

describe('the pages', () => {
    test('wins above expected, over careers and in a season', async () => {
        const r = request('/head-coaches?season=2025'), page = await html(Wins, await prepareCoachWins(r.astro), '/head-coaches?season=2025');
        expect(rowsOf(page, 'coach-wins-table').map((x) => x.split(' ').slice(0, 3).join(' '))).toEqual(['1 Curt Cignetti', '2 Lane Kiffin', '3 Bill Belichick']);
        expect(held(r.cache)).toBe(true);
        clean(page);
        const careers = await html(Wins, await prepareCoachWins(request('/head-coaches?season=1999').astro), '/head-coaches');
        expect(shown(part(careers, 'coach-wins-note'))).toContain('2 coaches with at least 24 games');
        clean(careers);
    });
    test('records, a career and its 404', async () => {
        const records = await html(Records, await prepareCoachRecords(request('/head-coaches/records?from=2025&to=2024&active=1').astro), '/preview/head-coaches/records?from=2025&to=2024&active=1');
        expect(rowsOf(records, 'coach-records-table')[0]).toContain('Curt Cignetti 27 2 93.1%');
        expect(records).toMatch(/<form[^>]*action="\/preview\/head-coaches\/records"[^>]*id="coach-records-form"/);
        clean(records);
        const props = await prepareCoachCareer(request('/head-coaches/lane-kiffin', { coach: 'lane-kiffin' }).astro), page = await html(Career, props, '/head-coaches/lane-kiffin');
        expect(rowsOf(page, 'coach-career-table')[1]).toMatch(/^2025 11-1 /);
        clean(page);
        expect(await prepareCoachCareer(request('/head-coaches/nobody', { coach: 'nobody' }).astro)).toBeUndefined();
        for (const [sort, column] of [['losses', 2], ['seasons', 4], ['ranked', 5], ['bowls', 6]] as const) {
            const by = await html(Records, await prepareCoachRecords(request(`/head-coaches/records?sort=${sort}`).astro), `/head-coaches/records?sort=${sort}`);
            expect(by, sort).toMatch(new RegExp(`<option value="${sort}" selected`));
            // the ordered column is the shaded one: green on top, or purple for the most losses
            const cells = part(by, 'coach-records-table').match(/<tbody>[\s\S]*?<\/tr>/)![0].match(/<td[^>]*>/g)!;
            expect(cells.map((c, i) => (/hulk-bg/.test(c) ? i : -1)).filter((i) => i >= 0), sort).toEqual([column]);
            expect(cells[column]).toMatch(sort === 'losses' ? /hulk-bg-level-[0-3]/ : /hulk-bg-level-[6-9]/);
        }
    });
    test('NFL seasons have a table of their own, and a failed read says so without keeping the page', async () => {
        const visit = async (coach: string) => { const r = request(`/head-coaches/${coach}`, { coach }), props = await prepareCoachCareer(r.astro); return { r, page: await html(Career, props, `/head-coaches/${coach}`) }; };
        const kiffin = await visit('lane-kiffin');
        expect(rowsOf(kiffin.page, 'coach-nfl-table')).toEqual(['Oakland Raiders 2007-08 5-15', '2008 1-3', '2007 4-12']);
        expect(shown(part(kiffin.page, 'coach-nfl-note'))).toContain('Playoffs included. These games are not in the numbers above.');
        // the college record above is the same with or without them
        expect(shown(part(kiffin.page, 'coach-career-facts'))).toMatch(/^[^>]*>? ?Record 21-4 /);
        expect(kiffin.page).toContain('href="/nfl/year/2008/team/13"');
        expect(held(kiffin.r.cache)).toBe(true);
        clean(kiffin.page);
        expect((await visit('curt-cignetti')).page).not.toContain('coach-nfl');
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.nfl = true;
        const down = await visit('lane-kiffin');
        expect(down.page).toContain('id="coach-nfl-unavailable"');
        expect(down.page).toContain('id="coach-career-table"');
        expect([down.r.astro.response.status, down.r.cache.at(-1)]).toEqual([200, false]);
    });
    test('compare, with and without the style numbers', async () => {
        const path = '/head-coaches/compare?coach=Curt+Cignetti&coach=Lane+Kiffin&by=year', r = request(path), page = await html(Compare, await prepareCoachCompare(r.astro), path);
        expect(page).toContain('aria-label="Remove Curt Cignetti from comparison"');
        expect(page).toContain('href="/head-coaches/compare?coach=lane-kiffin&amp;by=year"');
        expect(page).toContain('href="/head-coaches/compare?by=year">Clear coaches');
        expect(page).toMatch(/class="visually-hidden">\s*Best</);
        const single = '/head-coaches/compare?coach=lane-kiffin&by=year';
        const remaining = await html(Compare, await prepareCoachCompare(request(single).astro), single);
        expect(remaining).toContain('Add another coach');
        expect(remaining).toContain('value="Lane Kiffin"');
        expect(remaining).not.toContain('aria-label="Remove Lane Kiffin');
        expect(rowsOf(page, 'coach-compare-seasons').slice(1).map((x) => x.split(' ').slice(0, 3).join(' '))).toEqual(['Year 1 11-2', 'Year 2 16-0']);
        clean(page);
        expect(held(r.cache)).toBe(true);
        styles.fail = true;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const down = request(path), props = await prepareCoachCompare(down.astro);
        expect([props.styles, props.coaches!.length, down.astro.response.status]).toEqual([false, 2, 200]);
        // the last word on the cache is not to keep it
        expect(down.cache.at(-1)).not.toMatchObject({ maxAge: expect.any(Number) });
        clean(await html(Compare, props, path));
        clean(await html(Compare, await prepareCoachCompare(request('/head-coaches/compare').astro), '/head-coaches/compare'));
    });
    test('the last three seasons say nothing about anyone\'s job', async () => {
        const page = await html(Recent, await prepareCoachRecent(request('/head-coaches/recent').astro), '/head-coaches/recent');
        expect(rowsOf(page, 'coach-recent-table')).toHaveLength(4);
        expect(shown(page)).not.toMatch(/hot seat|fired|pressure/i);
        clean(page);
    });
    test.each([
        ['a failed read', { fail: ['schedule'] }], ['a table without rows', { empty: ['team_talent'] }],
    ])('%s answers 503, uncached, on every page', async (_, broken) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const [prepare, Page, id] of [[prepareCoachWins, Wins, 'coach-wins'], [prepareCoachRecords, Records, 'coach-records'], [prepareCoachCareer, Career, 'coach-career'], [prepareCoachCompare, Compare, 'coach-compare'], [prepareCoachRecent, Recent, 'coach-recent']] as const) {
            Object.assign(feed, { fail: [], empty: [] }, broken);
            const r = request('/head-coaches', { coach: 'lane-kiffin' }), props = await prepare(r.astro);
            expect([r.astro.response.status, r.astro.response.headers.get('Retry-After'), held(r.cache)], id).toEqual([503, '60', false]);
            const page = await html(Page, props);
            expect(shown(part(page, `${id}-unavailable`))).toContain('temporarily unavailable');
            clean(page);
        }
    });
});

describe('college coaching record integrity', () => {
    const opener = TABLES.schedule.find(game => game.game_id === 401628325)!;
    const stint = TABLES.head_coach_stints.find(row => row.first_game_id === opener.game_id)!;
    const without = all.filter(game => game.id !== opener.game_id);
    const replace = (patch: Row) => coachGames({ ...tables,
        games: TABLES.schedule.map(row => row === opener ? { ...row, ...patch } : row),
    });
    test('missing scores at the start of a stint do not create shutouts or erase later wins', () => {
        expect(opener.away_points).toBe(0);
        expect(replace({ away_points: null })).toEqual(without);
    });
    test('a tied or invalid score is neither a win nor a loss', () => {
        for (const away_points of [opener.home_points, -1, 0.5]) expect(replace({ away_points })).toEqual(without);
    });
    test('schedule twins with conflicting scores cannot credit the lower ID by default', () => {
        const conflict = { ...opener, away_points: opener.home_points + 1 };
        for (const games of [[...tables.games, conflict], [conflict, ...tables.games]]) {
            expect(coachGames({ ...tables, games })).toEqual(without);
        }
    });
    test('duplicate stints count once, including padded team IDs', () => {
        const same = { ...stint, team_id: '0' + stint.team_id };
        expect(coachGames({ ...tables, stints: [...tables.stints, same] })).toEqual(all);
    });
    test('a conflicting one-game stint removes only the disputed team-game', () => {
        const other = { ...stint, coach_name: TABLES.head_coach_stints[0].coach_name, last_game_id: opener.game_id };
        for (const stints of [[...tables.stints, other], [other, ...tables.stints]]) {
            expect(coachGames({ ...tables, stints })).toEqual(without);
        }
    });
});

describe('once Plus opened, a reader without it', () => {
    // The fixture has two seasons of four teams, and a list this short is never cut. So the boards also get four copies of its games, each a
    // league of its own with its own teams and coaches.
    const whole = { ...TABLES }, COPIES = [1, 2, 3, 4];
    const copied = (table: string, ids: string[], copy: (r: Row, n: number) => Row = () => ({})) =>
        whole[table].concat(COPIES.flatMap((n) => whole[table].map((r) => ({ ...r, ...Object.fromEntries(ids.map((k) => [k, Number(r[k]) + n * 1_000_000_000])), ...copy(r, n) }))));
    beforeAll(() => void Object.assign(TABLES, {
        head_coach_stints: copied('head_coach_stints', ['team_id', 'first_game_id', 'last_game_id'], (r, n) => ({ coach_name: `${r.coach_name} ${'ABCD'[n - 1]}` })),
        schedule: copied('schedule', ['game_id', 'home_id', 'away_id']),
        team_talent: copied('team_talent', ['team_id']), team_summaries: copied('team_summaries', ['team_id']),
    }));
    afterAll(() => void Object.assign(TABLES, whole));
    const ON = { flagOverrides: { 'cfb-coach-wins': true, 'cfb-coach-compare': true } };
    const both = async (Page: unknown, prepare: (astro: any) => Promise<any>, path: string, asked = path, params: Row = {}) => {
        const free = request(asked, params);
        free.astro.locals = { ...PLUS_OPEN };
        const props = await prepare(free.astro);
        expect(held(free.cache)).toBe(true);
        return { props, whole: await html(Page, await prepare(request(path, params).astro), path, ON), free: await html(Page, props, asked, ON) };
    };
    test('wins above expected: the first five careers, whatever was picked', async () => {
        const { whole, free } = await both(Wins, prepareCoachWins, '/head-coaches?season=1999', '/head-coaches?season=2025&sort=above');
        checkFreePart(free, whole, 'coach-wins-plus', 'coach-wins-table');
    });
    test('the last three seasons: the first five teams', async () => {
        const { whole, free } = await both(Recent, prepareCoachRecent, '/head-coaches/recent');
        checkFreePart(free, whole, 'coach-recent-plus', 'coach-recent-table');
    });
    test('compare: two coaches\' records, without season lines', async () => {
        const { props, whole, free } = await both(Compare, prepareCoachCompare, '/head-coaches/compare?coach=Curt+Cignetti&coach=Lane+Kiffin&by=year');
        checkFreePart(free, whole, 'coach-compare-plus');
        expect([props.by, props.coaches.length, props.lines, props.styles]).toEqual(['season', 2, [], false]);
        expect(whole).toContain('id="coach-compare-seasons"');
        expect(free).not.toContain('id="coach-compare-seasons"');
        const third = request('/head-coaches/compare?coach=Curt+Cignetti&coach=Lane+Kiffin&coach=Kirby+Smart');
        third.astro.locals = { ...PLUS_OPEN };
        expect((await prepareCoachCompare(third.astro)).coaches).toHaveLength(2);
    });
    test('a career: every record, and no wins above expected', async () => {
        const { props, whole, free } = await both(Career, prepareCoachCareer, '/head-coaches/lane-kiffin', '/head-coaches/lane-kiffin', { coach: 'lane-kiffin' });
        checkFreePart(free, whole, 'coach-career-plus');
        expect(rowsOf(free, 'coach-career-table')).toHaveLength(rowsOf(whole, 'coach-career-table').length);
        expect(JSON.stringify(props.career)).not.toMatch(/"(above|expected)":-?\d/);
    });
});
