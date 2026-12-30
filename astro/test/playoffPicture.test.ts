// BB-G23: /nba/standings and /wnba/standings. The pure steps (the season, the snapshot pick, the seed groups and the
// play-in, the first round, the divisions, the lottery grid) and the page's template, on real sdv-py producer output:
// sdv-db #186's season_products fixtures (nba_season_sim as of 2026-02-13, the 2026 WNBA final day 2026-09-25), with
// nba_season_standings run on the same schedules to the same day and nba_draft_lottery_odds' NBA table. The Data API
// routes serve these frames with season and as_of_date added (sdv-db season_products.write_snapshot).
import './helpers/basketballPreview';
import { SELECT_NAV } from '../src/utils/adminView';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
const rows = vi.hoisted(() => ({ fn: (_table: string, _q: Record<string, string>): unknown[] => [] }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: vi.fn(async (_league: string, table: string, q: Record<string, string>) => rows.fn(table, q)),
    retrieveRowsFrom: vi.fn(async (_source: unknown, table: string, q: Record<string, string>, _ttl: unknown, _strict: unknown, timeoutMs?: number) => {
        // every read carries a timeout: a stalled fetch must reject so the page can answer its 503
        expect(timeoutMs).toBeGreaterThan(0);
        return rows.fn(table, q);
    }),
}));
import PlayoffPictureRoute from '../src/features/playoffPicture/basketball/PlayoffPictureRoute.astro';
import Header from '../src/components/Header.astro';
import type { PlayoffPictureParams } from '../src/features/playoffPicture/basketball/route';
import { preparePlayoffPicture, viewsFor } from '../src/features/playoffPicture/basketball/route';
import { SDVRequestError } from '../src/resources/sdv';
import type { ProSnapshot } from '../src/features/playoffPicture/basketball/data';
import { pickSnapshot, type Snapshot } from '../src/utils/bracketology';
import {
    conferenceTables, divisionTables, joinTeams, lotteryGrid, lotteryTeams, proSeasonOf, projectedBracket, seedGroups, weekChanges, weekStart, type ProLeague,
} from '../src/features/playoffPicture/basketball/standings';
import type { ProSimRow } from '../src/features/playoffPicture/basketball/data';
import { FLAGS } from '../src/utils/features';
import { withoutRoot } from './helpers/astroRoot';

const fixture = (league: ProLeague): ProSnapshot & { snapshot: Snapshot } =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/playoff-picture-${league}-2026.json.gz`, import.meta.url))).toString());
// two real snapshot days of one producer commit (fixtures/README.md): a Monday and the day the page shows
const weekFixture: Record<ProLeague, { ref: ProSimRow[]; now: ProSimRow[] }> =
    JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/playoff-picture-week-2026.json.gz', import.meta.url))).toString());
const teamsOf = (league: ProLeague) => { const f = fixture(league); return joinTeams(f.sims, f.standings); };

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

describe('proSeasonOf', () => {
    test('NBA: August on is next season (END year)', () => {
        expect(proSeasonOf('nba', new Date('2026-06-20T00:00:00Z'))).toBe(2026);
        expect(proSeasonOf('nba', new Date('2026-08-01T00:00:00Z'))).toBe(2027);
        expect(proSeasonOf('nba', new Date('2026-11-03T00:00:00Z'))).toBe(2027);
    });
    test('WNBA: the calendar year through the Finals, next season from November', () => {
        expect(proSeasonOf('wnba', new Date('2026-09-25T00:00:00Z'))).toBe(2026);
        expect(proSeasonOf('wnba', new Date('2026-10-31T23:00:00Z'))).toBe(2026);
        expect(proSeasonOf('wnba', new Date('2026-11-03T00:00:00Z'))).toBe(2027);
        expect(proSeasonOf('wnba', new Date('2027-03-01T00:00:00Z'))).toBe(2027);
    });
});

describe('the snapshot pick on the pro tables', () => {
    // pickSnapshot is the college page's rule; this pins the case the WNBA page lives in today
    const latest = async (season?: number) => (season == null || season === 2026 ? { season: 2026, as_of_date: '2026-09-25' } : null);
    test("the WNBA in November: 2027 has no snapshot, so the 2026 final day, flagged as a fallback", async () => {
        expect(await pickSnapshot(null, proSeasonOf('wnba', new Date('2026-11-03T00:00:00Z')), latest))
            .toEqual({ snapshot: { season: 2026, as_of_date: '2026-09-25' }, season: 2026, fallback: true });
    });
    test('an explicit season never falls back', async () => {
        expect(await pickSnapshot(2026, 2027, latest)).toEqual({ snapshot: { season: 2026, as_of_date: '2026-09-25' }, season: 2026, fallback: false });
    });
});

describe('seedGroups (the play-in grouping)', () => {
    test('NBA: each conference cut 1-6, 7-10 (the play-in) and 11-15 by official seed', () => {
        for (const c of conferenceTables(teamsOf('nba'))) {
            expect(c.rows.map((r) => r.standing!.seed)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
            const g = seedGroups('nba', c.rows);
            expect(g.map((x) => [x.key, x.rows.map((r) => r.standing!.seed)])).toEqual([
                ['direct', [1, 2, 3, 4, 5, 6]], ['play_in', [7, 8, 9, 10]], ['out', [11, 12, 13, 14, 15]],
            ]);
        }
    });
    test('WNBA: one league table, top 8 in, no play-in group', () => {
        const [table, ...rest] = conferenceTables(teamsOf('wnba'));
        expect(rest).toHaveLength(0);
        expect(table.name).toBe('WNBA');
        const g = seedGroups('wnba', table.rows);
        expect(g.map((x) => x.key)).toEqual(['direct', 'out']);
        expect(g[0].rows).toHaveLength(8);
        expect(g[0].rows.every((r) => r.sim.p_playoffs === 1)).toBe(true); // the final day: the field is set
    });
    test('a day without standings is one unlabelled group in mean-seed order', () => {
        const f = fixture('nba');
        const [east] = conferenceTables(joinTeams(f.sims, []));
        const g = seedGroups('nba', east.rows);
        expect(g).toHaveLength(1);
        expect(g[0].label).toBeNull();
        const means = g[0].rows.map((r) => r.sim.mean_seed!);
        expect(means).toEqual([...means].sort((a, b) => a - b));
    });
    test('a day with standings for only some teams is one mean-seed group too', () => {
        const f = fixture('nba');
        const [east] = conferenceTables(joinTeams(f.sims, f.standings.filter((s) => s.team_id !== 1610612765)));
        const g = seedGroups('nba', east.rows);
        expect(g).toHaveLength(1);
        const means = g[0].rows.map((r) => r.sim.mean_seed!);
        expect(means).toEqual([...means].sort((a, b) => a - b));
        expect(g[0].rows[0].sim.team_id).toBe(1610612765); // the unseeded leader is not pushed to the bottom
    });
});

describe('projectedBracket', () => {
    test('NBA: the play-in (7-8, 9-10), then 1 v the 8 slot, 4-5, 3-6, 2 v the 7 slot', () => {
        const [east] = conferenceTables(teamsOf('nba'));
        const rounds = projectedBracket('nba', east.rows)!;
        expect(rounds.map((r) => r.name)).toEqual(['Play-In', 'First Round']);
        const seeds = rounds.map((r) => r.games.map((g) => g.map((u) => ('team' in u ? u.seed : `${u.seed}*`))));
        expect(seeds).toEqual([[[7, 8], [9, 10]], [[1, '8*'], [4, 5], [3, 6], [2, '7*']]]);
    });
    test('WNBA: the first round only, 1-8, 4-5, 3-6, 2-7', () => {
        const [table] = conferenceTables(teamsOf('wnba'));
        const rounds = projectedBracket('wnba', table.rows)!;
        expect(rounds.map((r) => r.games.map((g) => g.map((u) => u.seed)))).toEqual([[[1, 8], [4, 5], [3, 6], [2, 7]]]);
    });
    test('null when a needed seed is missing or doubled', () => {
        const [east] = conferenceTables(teamsOf('nba'));
        expect(projectedBracket('nba', east.rows.filter((r) => r.standing!.seed !== 9))).toBeNull();
        expect(projectedBracket('nba', east.rows.map((r) => (r.standing!.seed === 3 ? { ...r, standing: { ...r.standing!, seed: 2 } } : r)))).toBeNull();
    });
});

describe('divisions and the lottery', () => {
    test('NBA: six divisions of five, each by official division rank; the WNBA has none', () => {
        const d = divisionTables('nba', teamsOf('nba'));
        expect(d.map((x) => x.name)).toEqual(['Atlantic', 'Central', 'Southeast', 'Northwest', 'Pacific', 'Southwest']);
        for (const x of d) expect(x.rows.map((r) => r.standing!.division_rank)).toEqual([1, 2, 3, 4, 5]);
        expect(divisionTables('wnba', teamsOf('wnba'))).toEqual([]);
    });
    test("the lottery teams by average pick, and the NBA's 14 x 14 slot grid", () => {
        const lot = lotteryTeams(teamsOf('nba'));
        const picks = lot.map((t) => t.sim.mean_pick ?? Infinity);
        expect(picks).toEqual([...picks].sort((a, b) => a - b));
        const g = lotteryGrid(fixture('nba').lottery);
        expect(g.picks).toEqual(Array.from({ length: 14 }, (_, i) => i + 1));
        expect(g.slots.map((s) => s.chances)).toEqual([140, 140, 140, 125, 105, 90, 75, 60, 45, 30, 20, 15, 10, 5]);
        expect(g.slots[0].byPick[0]).toBeCloseTo(0.14, 6);
        expect(lotteryGrid([])).toEqual({ picks: [], slots: [] });
    });
    test('WNBA: the null pick columns order by lottery chance', () => {
        const lot = lotteryTeams(teamsOf('wnba'));
        expect(lot).toHaveLength(7);
        expect(lot.every((t) => t.sim.p_pick_1 == null)).toBe(true);
        // the final day: all seven are in at 100%, so the worst record leads (Seattle, 8-36)
        const wins = lot.map((t) => t.sim.proj_wins);
        expect(wins).toEqual([...wins].sort((a, b) => a - b));
        expect(wins[0]).toBe(8);
    });
});

const params = (league: ProLeague, over: Partial<PlayoffPictureParams> = {}): PlayoffPictureParams => {
    const f = fixture(league);
    return {
        league, seasons: [2026, 2027], current: 2027, view: 'standings', week: null,
        pick: { snapshot: f.snapshot, season: 2026, fallback: false },
        data: { sims: f.sims, standings: f.standings, lottery: f.lottery },
        ...over,
    };
};
const render = (p: PlayoffPictureParams) =>
    container.renderToString(PlayoffPictureRoute, { props: { data: p }, locals: { league: p.league, preview: true } as App.Locals });
const cellsOf = (row: string) => [...row.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));

describe('the weekly change (seed odds view)', () => {
    test('weekStart: the latest Monday strictly before the day; a Monday goes back a full week', () => {
        expect(weekStart('2026-02-13')).toBe('2026-02-09'); // Friday
        expect(weekStart('2026-02-10')).toBe('2026-02-09'); // Tuesday
        expect(weekStart('2026-02-15')).toBe('2026-02-09'); // Sunday
        expect(weekStart('2026-02-09')).toBe('2026-02-02'); // Monday
        expect(weekStart('2026-03-02')).toBe('2026-02-23'); // across a month end
        expect(weekStart('2027-01-01')).toBe('2026-12-28'); // across a year end
    });
    test('NBA: every team matched; a conference has six top-6 and eight playoff spots, so its changes sum to zero', () => {
        const { ref, now } = weekFixture.nba;
        const ch = weekChanges(now, ref);
        expect(ch.size).toBe(30);
        for (const conf of ['East', 'West']) {
            const ids = now.filter((r) => r.conference === conf).map((r) => r.team_id);
            expect(ids).toHaveLength(15);
            expect(Math.abs(ids.reduce((a, id) => a + ch.get(id)!.top6!, 0))).toBeLessThan(1e-9);
            expect(Math.abs(ids.reduce((a, id) => a + ch.get(id)!.playoffs!, 0))).toBeLessThan(1e-9);
        }
        // Philadelphia (stats 1610612755) went 0-2 that week (30-22 to 30-24): the largest drop
        const phi = ch.get(1610612755)!;
        expect(phi.playoffs).toBeCloseTo(now.find((r) => r.team_id === 1610612755)!.p_playoffs! - ref.find((r) => r.team_id === 1610612755)!.p_playoffs!, 12);
        expect(Math.min(...[...ch.values()].map((c) => c.playoffs!))).toBe(phi.playoffs);
    });
    test('WNBA: no top-6 line (null stays null); the settled final week changes nothing', () => {
        const { ref, now } = weekFixture.wnba;
        const ch = weekChanges(now, ref);
        expect(ch.size).toBe(15);
        for (const c of ch.values()) { expect(c.top6).toBeNull(); expect(c.playoffs).toBe(0); }
    });
    test('a team the reference day lacks is left out; a team only the reference day holds is dropped', () => {
        const { ref, now } = weekFixture.nba;
        const ch = weekChanges(now, ref.slice(1));
        expect(ch.has(ref[0].team_id)).toBe(false);
        expect(ch.size).toBe(29);
        expect(weekChanges(now.slice(1), ref).size).toBe(29);
    });
});

describe('preparePlayoffPicture: the weekly reference read', () => {
    const { ref, now } = weekFixture.nba;
    // a cache provider, so the tests see the cache decision itself (setCache is a no-op without one)
    const astroFor = (url: string) => ({ url: new URL(url), locals: {} as App.Locals, response: { headers: new Headers() }, cache: { set: vi.fn() } }) as any;
    const cached = (A: any) => A.cache.set.mock.calls.at(-1)?.[0];
    const today = new Date('2026-02-14T12:00:00Z');
    let asked: Record<string, string>[];
    let standingsToday: boolean;
    beforeEach(() => { asked = []; standingsToday = true; });
    const live = (refDay: string | null, fail: 'day' | 'rows' | 'empty' | null = null) => (table: string, q: Record<string, string>) => {
        // no expect() in here: a throw from the weekly read is swallowed by design, so the queries are checked on `asked`
        asked.push(q);
        if (q.as_of_date__lte) {
            if (fail === 'day') throw new SDVRequestError(503, table, 'unavailable');
            return refDay ? [{ season: 2026, as_of_date: refDay }] : [];
        }
        if (q.limit === '1') return [{ season: 2026, as_of_date: '2026-02-13' }];
        if (refDay && q.as_of_date === refDay) {
            if (fail === 'rows') throw new SDVRequestError(503, table, 'unavailable');
            return fail === 'empty' ? [] : ref;
        }
        if (table === 'lottery_odds') return [];
        const shown = q.season === '2026' && q.as_of_date === '2026-02-13';
        if (table === 'season_standings') return shown && standingsToday ? fixture('nba').standings : [];
        return table === 'season_sims' && shown ? now : [];
    };
    const weekQueries = () => asked.filter((q) => q.as_of_date__lte || q.as_of_date === '2026-02-09');
    test('a shown day whose standings step failed is shown but never cached', async () => {
        standingsToday = false;
        rows.fn = live('2026-02-09');
        const A = astroFor('https://gameonpaper.com/nba/standings');
        const r = await preparePlayoffPicture(A, 'nba', today);
        expect('data' in r && r.data!.sims).toHaveLength(30);
        expect(cached(A)).toBe(false);
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
    });
    test("the seed-odds view reads the latest day on or before the Monday before the shown day; cached", async () => {
        rows.fn = live('2026-02-09');
        const A = astroFor('https://gameonpaper.com/nba/standings?view=seeds');
        const r = await preparePlayoffPicture(A, 'nba', today);
        expect('week' in r && r.week).toMatchObject({ as_of_date: '2026-02-09' });
        expect('week' in r && r.week!.rows).toHaveLength(30);
        expect(weekQueries()).toEqual([
            { season: '2026', as_of_date__lte: '2026-02-09', order: '-as_of_date', limit: '1', select: 'season,as_of_date' },
            { season: '2026', as_of_date: '2026-02-09', select: 'season,as_of_date,team_id,p_top6,p_playoffs', limit: '500' },
        ]);
        expect(cached(A)).toMatchObject({ maxAge: 21600, tags: ['nba'] });
        expect(A.response.headers.get('Cache-Control')).toBeNull();
    });
    test('the other views make no weekly read', async () => {
        rows.fn = live('2026-02-09');
        const r = await preparePlayoffPicture(astroFor('https://gameonpaper.com/nba/standings'), 'nba', today);
        expect('week' in r && r.week).toBeNull();
        expect(asked.some((q) => q.as_of_date__lte)).toBe(false);
    });
    test('no earlier day this season (opening week): no columns, still cached', async () => {
        rows.fn = live(null);
        const A = astroFor('https://gameonpaper.com/nba/standings?view=seeds');
        const r = await preparePlayoffPicture(A, 'nba', today);
        expect('week' in r && r.week).toBeNull();
        expect('data' in r && r.data!.sims).toHaveLength(30);
        expect(cached(A)).toMatchObject({ maxAge: 21600, tags: ['nba'] });
        expect(A.response.headers.get('Cache-Control')).toBeNull();
    });
    test.each(['day', 'rows'] as const)('a failed weekly read (%s) hides the columns, keeps the page, and is not cached', async (fail) => {
        rows.fn = live('2026-02-09', fail);
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const A = astroFor('https://gameonpaper.com/nba/standings?view=seeds');
        const r = await preparePlayoffPicture(A, 'nba', today);
        expect('week' in r && r.week).toBeNull();
        expect('data' in r && r.data!.sims).toHaveLength(30);
        expect(cached(A)).toBe(false);
        expect(A.response.headers.get('Cache-Control')).toBe('no-store');
        expect(err.mock.calls.map((c) => String(c[0]))).toEqual([expect.stringContaining('seed-odds weekly reference: SDVRequestError')]);
        err.mockRestore();
    });
    test('a reference day with no rows is no reference (no columns of dashes), still cached', async () => {
        rows.fn = live('2026-02-09', 'empty');
        const A = astroFor('https://gameonpaper.com/nba/standings?view=seeds');
        const r = await preparePlayoffPicture(A, 'nba', today);
        expect('week' in r && r.week).toBeNull();
        expect(cached(A)).toMatchObject({ maxAge: 21600, tags: ['nba'] });
        expect(A.response.headers.get('Cache-Control')).toBeNull();
    });
});

describe('PlayoffPictureRoute', () => {
    test('NBA standings: two conferences, the play-in group, ESPN logos and team links, one number per cell, green-only odds', async () => {
        const html = await render(params('nba'));
        expect(html).toContain('NBA Standings and Playoff Picture, 2025-26');
        expect(html).toContain('As of February 13, 2026: games before that day count. 10,000 simulated seasons.');
        for (const t of ['Eastern Conference', 'Western Conference', 'Playoff spots (1-6)', 'Play-in (7-10)', 'Outside the field', 'Play-In', 'Top 6']) expect(html).toContain(t);
        // Detroit (stats 1610612765) is ESPN 8: its logo and its stats-id team page for the season shown
        expect(html).toContain('src="https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/500/det.png&amp;w=100&amp;h=100"');
        expect(html).toContain('href="/nba/team/1610612765?season=2026"');
        expect(html).toContain('>Detroit Pistons<');
        // its dark logo by ESPN's abbreviation: nba/500-dark/<id>.png is a 404 for every team
        expect(html).toContain("img.team-logo-8 {\n        content: url('https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/500-dark/det.png&h=120&w=120')");
        expect(html).not.toMatch(/nba\/500-dark\/\d+\.png/);
        expect(html).not.toMatch(/hulk-bg-level-[0-5]\b/); // probabilities are green only
        const firstRow = html.split('<tbody>')[1].split('</tr>')[1];
        const cells = cellsOf(firstRow);
        expect(cells[0]).toMatch(/^1DETDetroit Pistons$/);
        expect(cells.slice(1).filter((c) => !/^(\d+-\d+|\d+\.\d-\d+\.\d|[+-]\d+\.\d|—|(&[gl]t;)?\d+%)$/.test(c))).toEqual([]);
        expect(withoutRoot(html)).not.toContain('NaN');
    });
    test("WNBA: last season's labelled fallback, one table without play-in columns", async () => {
        const html = await render(params('wnba', { pick: { snapshot: fixture('wnba').snapshot, season: 2026, fallback: true } }));
        expect(html).toMatch(/id="standings-fallback">The 2027 season has no projections yet\. This is the 2026 season's last snapshot, from September 25, 2026\./);
        expect(html).toContain('Playoff spots (1-8)');
        expect(html).not.toContain('Play-in (7-10)');
        expect(html).not.toContain('Top 6');
        expect(html).not.toContain('Eastern Conference');
        // Minnesota (stats 1611661324): 2026 is the last listed season, so its canonical team page
        expect(html).toContain('href="/wnba/team/1611661324"');
    });
    test('the view select: Divisions for the NBA only; every select stays on the /preview surface', async () => {
        expect(viewsFor('nba').map((v) => v.key)).toEqual(['standings', 'seeds', 'divisions', 'bracket', 'lottery']);
        expect(viewsFor('wnba').map((v) => v.key)).toEqual(['standings', 'seeds', 'bracket', 'lottery']);
        const html = await render(params('nba'));
        expect(html).toContain('<option value="/nba/standings?season=2026&amp;view=divisions">Divisions</option>');
        const handlers = [...html.matchAll(/<select id="standings-[a-z]+"[^>]*onchange="([^"]+)"/g)].map((m) => m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
        expect(handlers).toHaveLength(2);
        for (const h of handlers) expect(h).toBe(SELECT_NAV);
    });
    test('the bracket view: per conference, the play-in and the first round on the bracket component, no champion', async () => {
        const html = await render(params('nba', { view: 'bracket' }));
        // the graphics (md and up); each conference's mobile table follows its graphic and has no round-name headings
        const graphic = html.split('playoff-bracket d-none').slice(1).map((s) => s.split('bracket-table')[0]).join('');
        expect([...graphic.matchAll(/bracket-round-name[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['Play-In', 'First Round', 'Play-In', 'First Round']);
        expect(graphic.match(/table-bordered/g)).toHaveLength(2 * (2 + 4));
        expect(graphic).toContain('--bracket-rounds: 2');
        expect(graphic).not.toContain('Champion');
        expect(graphic.match(/Play-in winner/g)).toHaveLength(4);
        const wnba = await render(params('wnba', { view: 'bracket' }));
        expect([...wnba.split('bracket-table')[0].matchAll(/bracket-round-name[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['First Round']);
    });
    test('the seed odds and divisions views', async () => {
        const seeds = await render(params('nba', { view: 'seeds' }));
        expect(seeds).toContain('Avg Seed');
        expect(seeds).toContain('<th class="text-center">15</th>');
        const div = await render(params('nba', { view: 'divisions' }));
        for (const d of ['Atlantic', 'Central', 'Southeast', 'Northwest', 'Pacific', 'Southwest']) expect(div).toContain(`>${d}</caption>`);
    });
    test('the seed odds view: the weekly columns against the Monday snapshot, a team missing from it, and none without a reference', async () => {
        const { ref, now } = weekFixture.nba;
        const base = params('nba', { view: 'seeds' });
        const week = { as_of_date: '2026-02-09', rows: ref.slice(1) };
        const html = await render({ ...base, data: { ...base.data!, sims: now }, week });
        expect(html).toContain('id="seed-week-note">The "since" columns: the change in the top-6 and playoff chances, in percentage points, since the February 9, 2026 snapshot.');
        const heads = [...html.matchAll(/<th[^>]*seed-week[^>]*>(.*?)<\/th>/g)];
        expect(heads.map((m) => m[1].replace(/<[^>]+>/g, '|'))).toEqual(Array(2).fill(['Top 6|since Feb 9|', 'Playoffs|since Feb 9|']).flat());
        expect(heads.every((m) => m[0].includes('aria-describedby="seed-week-note"'))).toBe(true);
        const cells = [...html.matchAll(/<td[^>]*seed-week[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
        expect(cells).toHaveLength(60);
        const missing = '— not in the February 9, 2026 snapshot';
        expect(cells.filter((c) => c === missing)).toHaveLength(2); // the team left out of the reference, both columns
        expect(cells.filter((c) => c !== missing && !/^([+-]\d+\.\d|0\.0)$/.test(c))).toEqual([]);
        // Philadelphia's row: -9.5 playoff points
        const phiRow = html.split('href="/nba/team/1610612755?season=2026"')[1].split('</tr>')[0];
        expect(cellsOf(`<td>${phiRow}`).slice(-15 - 2, -15)).toEqual([expect.stringMatching(/^-\d+\.\d$/), '-9.5']);
        expect(withoutRoot(html)).not.toContain('NaN');
        const none = await render({ ...base, data: { ...base.data!, sims: now } });
        expect(none).not.toContain('seed-week'); // neither the columns nor the note
        const wnbaBase = params('wnba', { view: 'seeds' });
        const wnba = await render({ ...wnbaBase, data: { ...wnbaBase.data!, sims: weekFixture.wnba.now }, week: { as_of_date: '2026-09-21', rows: weekFixture.wnba.ref } });
        expect(wnba).toContain('id="seed-week-note">The "since" columns: the change in the playoff chance, in percentage points, since the September 21, 2026 snapshot.');
        expect(wnba).not.toMatch(/seed-week[^>]*>Top 6/);
        expect([...wnba.matchAll(/<td[^>]*seed-week[^>]*>([^<]*)<\/td>/g)].map((m) => m[1])).toEqual(Array(15).fill('0.0'));
    });
    test('the lottery view: NBA pick odds and the slot grid; the WNBA says not published yet', async () => {
        const html = await render(params('nba', { view: 'lottery' }));
        expect(html).toContain('No. 1 Pick');
        expect(html).toContain('Top 4');
        expect(html).toContain('Lottery odds by slot');
        expect(html).not.toContain('not published yet');
        const wnba = await render(params('wnba', { view: 'lottery' }));
        expect(wnba).toContain('id="lottery-picks-unpublished">Pick odds: not published yet.');
        expect(wnba).toContain('id="lottery-odds-unpublished">Not published yet');
        expect(wnba).not.toContain('No. 1 Pick');
    });
    test("the current season's label links last season's final snapshot", async () => {
        const html = await render(params('nba', { pick: { snapshot: { season: 2027, as_of_date: '2026-11-03' }, season: 2027, fallback: false } }));
        expect(html).toContain('Last season: <a href="/nba/standings?season=2026">2025-26\'s final snapshot</a>.');
    });
    test('no snapshot: the empty state names the season, with no tables', async () => {
        const html = await render(params('nba', { pick: { snapshot: null, season: 2026, fallback: false }, data: null }));
        expect(html).toContain('id="standings-empty">There are no projections for 2025-26.');
        expect(html).not.toContain('<table');
    });
});

describe("the 'bball-playoff-picture' flag", () => {
    test('ships as preview', () => {
        expect(FLAGS['bball-playoff-picture']).toBe('preview');
    });
    test('the pro Header lists Standings only with the flag', async () => {
        for (const league of ['nba', 'wnba'] as const) {
            const on = await container.renderToString(Header, { locals: { league, preview: true } as App.Locals });
            expect(on).toContain(`<a class="dropdown-item" href="/${league}/standings">Standings</a>`);
            const off = await container.renderToString(Header, { locals: { league, preview: true, flagOverrides: { 'bball-playoff-picture': false } } as any });
            expect(off).not.toContain(`/${league}/standings"`);
        }
        const mbb = await container.renderToString(Header, { locals: { league: 'mbb', preview: true } as App.Locals });
        expect(mbb).not.toContain('/standings"');
    });
});
