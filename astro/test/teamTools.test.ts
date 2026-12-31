// ACC-2026-0545 to 0547, 0550, 0558 and 0559: Roster Make-up, team compare, all-time series, team history, and roster and depth, on
// real rows of the published college tables (test/fixtures/team-tools.json and team-depth.json name the releases).
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import depth from './fixtures/team-depth.json' with { type: 'json' };
import fixture from './fixtures/team-tools.json' with { type: 'json' };
import type { ScheduleRow } from '../src/utils/teamGames';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN } from './helpers/plusLock';

const reads = vi.fn();
const summaries = vi.fn();
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: (...a: unknown[]) => reads(...a),
    retrieveTeamSummaries: (...a: unknown[]) => summaries(...a),
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));

const { cleanNote, finals, longestWins, recordLines, recordOf, seasonLines, seriesSummary, streak, teamGames, topGames } = await import('../src/utils/teamGames');
const { returningNote, rosterColumns, rosterRank, rosterSort, rosterTeams, sortRosterTeams } = await import('../src/utils/rosterBoard');
const { bestOf, comparePath, parsePicks } = await import('../src/utils/teamCompare');
const { prepareRosterBoard, prepareTeamCompare, prepareTeamDepth, prepareTeamHistory, prepareTeamSeries } = await import('../src/routes/teamTools');
const { depthChart, previousTeams, roleOf } = await import('../src/utils/depthChart');
const { TEAM_GAMES_LIMIT } = await import('../src/resources/teamGames');
const { default: RosterBoard } = await import('../src/components/teamtools/RosterBoard.astro');
const { default: TeamCompare } = await import('../src/components/teamtools/TeamCompare.astro');
const { default: TeamSeries } = await import('../src/components/teamtools/TeamSeries.astro');
const { default: TeamDepth } = await import('../src/components/teamtools/TeamDepth.astro');
const { default: TeamHistory } = await import('../src/components/teamtools/TeamHistory.astro');

const SCHEDULE = fixture.schedule as ScheduleRow[];
const between = (a: number, b: number) => SCHEDULE.filter((r) => [r.home_id, r.away_id].every((id) => id === a || id === b));
const UGA = 61, FLA = 57, BAMA = 333, NEB = 158, VANDY = 238, HAWAII = 62;

/** The API's answers from the fixture: equality filters over the table's rows. */
function answer(_source: unknown, table: string, query: Record<string, string>): unknown[] {
    const rows: Record<string, unknown>[] = { schedule: SCHEDULE, team_talent: fixture.talent, returning_production: fixture.returning, team_portal: fixture.portal }[table] as any;
    return rows.filter((r) => ['home_id', 'away_id'].every((k) => !(k in query) || String(r[k]) === query[k]));
}
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => {
    reads.mockReset().mockImplementation(async (...a: Parameters<typeof answer>) => answer(...a));
    summaries.mockReset().mockImplementation(async ({ season, team_id }: any) => [{ season, team_id, net_adj_epa: season === 2025 ? 0.34 : 0.1, net_adj_epa_rank: season === 2025 ? 11 : 40, team_count: 136 }]);
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
function fakeAstro(path: string, params: Record<string, string> = {}) {
    const cache: unknown[] = [];
    return { astro: { params, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (Page: any, props: unknown, astro: any) => withoutRoot(await container.renderToString(Page, { props: props as any, request: new Request(astro.url), locals: { league: astro.locals.league } as any }));

/** The page's words: no script or style, no tags. */
const words = (page: string) => page.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ');

// Super Bowl LIX, as nfl.espn_schedule has it
const LIX: ScheduleRow = { game_id: 401671889, season: 2024, season_type_id: 3, start_date: '2025-02-09T23:30Z', completed: true, neutral_site: true, home_id: 21, home_team: 'Philadelphia Eagles', home_abbreviation: 'PHI', home_points: 40, away_id: 12, away_team: 'Kansas City Chiefs', away_abbreviation: 'KC', away_points: 22 };

describe('the finals', () => {
    test('a game held under two ids is counted once, and the copy kept is the one with play-by-play', () => {
        // the 2012 SEC title game and the January 2014 Gator Bowl are each in the table twice
        expect(between(UGA, BAMA).filter((r) => r.season === 2012)).toHaveLength(2);
        expect(finals(between(UGA, BAMA)).filter((r) => r.season === 2012).map((r) => r.game_id)).toEqual([323360061]);
        expect(finals(between(UGA, NEB)).filter((r) => r.season === 2013).map((r) => r.game_id)).toEqual([340010061]);
    });
    test('a second copy with home and away switched is the same game', () => {
        expect(between(309, 2655)).toHaveLength(finals(between(309, 2655)).length + 1);
    });
    test("a 2004 copy under an id that is not ESPN's gives way to ESPN's", () => {
        expect(finals(between(50, 2226)).filter((r) => r.season === 2004).map((r) => r.game_id)).toEqual([243040050]);
    });
    test('a canceled or unplayed game is not one', () => {
        const canceled = between(UGA, VANDY);
        expect(canceled.length).toBeGreaterThan(0); // called off in 2020
        expect(finals(canceled)).toEqual([]);
        expect(finals([{ ...canceled[0], completed: true, home_points: 0, away_points: 0 }])).toEqual([]);
    });
    test('a preseason game counts toward nothing', () => {
        const [game] = finals(between(UGA, BAMA));
        expect(finals([{ ...game, season_type_id: 1 }])).toEqual([]);
    });
    test('two games between the same teams in one season are both kept', () => {
        expect(finals(between(UGA, BAMA)).filter((r) => r.season === 2025)).toHaveLength(2);
    });
});

describe('one side of a series', () => {
    const games = teamGames(between(UGA, BAMA), UGA);
    test('the record, seen from both sides', () => {
        expect(recordOf(games)).toBe('6-10');
        expect(recordOf(teamGames(between(UGA, BAMA), BAMA))).toBe('10-6');
    });
    test('sites, ranks and the current run', () => {
        const title = games.find((g) => g.gameId === '323360061')!;
        expect(title).toMatchObject({ site: 'neutral', pf: 28, pa: 32, result: 'L', rank: 3, postseason: false });
        expect(streak(games)).toMatchObject({ result: 'W', length: 2 });
        expect(streak([])).toBeNull();
        expect(longestWins(games)?.length).toBe(3);
    });
    test('the summary: counts through nine are words, and one game or a tie reads as one', () => {
        const mean = (key: 'pf' | 'pa', n: number) => (games.slice(0, n).reduce((sum, g) => sum + g[key], 0) / n).toFixed(1);
        const averages = (n: number) => `The average score is Georgia ${mean('pf', n)}, Alabama ${mean('pa', n)}.`;
        const text = (n: number) => seriesSummary(games.slice(0, n), 'Georgia', 'Alabama');
        expect(games.slice(0, 9).map((g) => g.result).join('')).toBe('WWWLLLLLL');
        expect(text(1)).toBe(`One meeting, in 2002. The score was Georgia ${games[0].pf}, Alabama ${games[0].pa}.`);
        expect(text(3)).toBe(`Three meetings since 2002. Georgia won the previous three games. ${averages(3)}`);
        expect(text(4)).toBe(`Four meetings since 2002. Alabama won the previous game. ${averages(4)}`);
        expect(text(9)).toBe(`Nine meetings since 2002. Alabama won the previous six games. ${averages(9)}`);
        expect(text(10)).toMatch(/^10 meetings since 2002\. /);
        const tie = { ...games[1], result: 'T' as const, pa: games[1].pf };
        expect(seriesSummary([games[0], tie], 'Georgia', 'Alabama')).toMatch(/^Two meetings since 2002\. The previous game was a tie\. /);
        expect(seriesSummary([], 'Georgia', 'Alabama')).toBe('');
    });
    test('the situations: sites add up to every game, and ranks start in 2004', () => {
        const by = Object.fromEntries(recordLines(games, 'cfb').map((l) => [l.label, l.games]));
        expect(by.Home.length + by.Away.length + by['Neutral Site'].length).toBe(games.length);
        expect(by['vs. Ranked Teams'].every((g) => g.season >= 2004)).toBe(true);
        expect(recordLines(games, 'nfl').map((l) => l.label)).not.toContain('When Ranked');
    });
    test('one line a season, newest first, and a season knows its postseason', () => {
        const lines = seasonLines(games);
        expect(lines.map((l) => l.season)).toEqual(lines.map((l) => l.season).toSorted((a, b) => b - a));
        expect(lines.find((l) => l.season === 2021)).toMatchObject({ record: '1-1', postseason: [{ gameId: '401331242' }] });
        expect(topGames(games, (g) => g.pa - g.pf, 1)[0].gameId).toBe('400603879');
    });
});

describe('a postseason name', () => {
    test.each([
        ['OUTBACK BOWL', 'Outback Bowl'], ['NEW ERA PINSTRIPE BOWL', 'New Era Pinstripe Bowl'], ["BEEF 'O' BRADY'S BOWL ST. PETERSBURG", "Beef 'O' Brady's Bowl St. Petersburg"],
        ['ROSE BOWL GAME PRESENTED BY NORTHWESTERN MUTUAL - CFP SEMIFINAL', 'Rose Bowl Game - CFP Semifinal'], ['CFP National Championship pres. by AT&T', 'CFP National Championship'],
        ['MILITARY BOWL - PRES. BY NORTHROP GRUMMAN', 'Military Bowl'], ['CFP Semifinal at the Chick-fil-A Peach Bowl', 'CFP Semifinal at the Chick-fil-A Peach Bowl'],
        ['', null], [null, null],
    ])('%s', (note, name) => { expect(cleanNote(note)).toBe(name); });
});

describe('the roster board', () => {
    const teams = rosterTeams(2026, fixture.talent, fixture.returning, fixture.portal);
    test('every FBS team of the season, a missing value null; an FCS row is not a team here', () => {
        expect(teams.length).toBeGreaterThan(130);
        expect(teams.find((t) => t.id === HAWAII)).toMatchObject({ talent: null, transfersIn: 18 });
        expect(teams.some((t) => t.id === 2458)).toBe(teams.length > 0 && rosterTeams(2026, [], [], []).some((t) => t.id === 2458));
    });
    test('ranks count the teams with more; a missing value has none and sorts last either way', () => {
        expect(rosterRank(teams, 'talent', teams.find((t) => t.id === BAMA)!.talent)).toBe(2);
        expect(rosterRank(teams, 'talent', null)).toBeNull();
        expect(sortRosterTeams(teams, 'talent', false).slice(0, 2).map((t) => t.id)).toEqual([UGA, BAMA]);
        for (const asc of [true, false]) expect(sortRosterTeams(teams, 'talent', asc).at(-1)!.talent).toBeNull();
    });
    test('transfer columns start in 2015, and a sort the season lacks falls back', () => {
        expect(rosterColumns(2014).map((c) => c.key)).not.toContain('transfersIn');
        expect([rosterSort('transfersIn', 2014), rosterSort('transfersIn', 2015), rosterSort('nope', 2026)]).toEqual(['talent', 'transfersIn', 'talent']);
    });
    test('the page ranks and shades the good columns only, and never reads the transfer table before 2015', async () => {
        const { astro, cache } = fakeAstro('/rosters?season=2014');
        const props = await prepareRosterBoard(astro);
        expect(props.season).toBe(2014);
        expect(reads.mock.calls.map((c) => c[1])).toEqual(['team_talent', 'returning_production']);
        expect(cache.at(-1)).toMatchObject({ tags: ['season'] });
        const latest = fakeAstro('/rosters');
        const page = await html(RosterBoard, await prepareRosterBoard(latest.astro), latest.astro);
        const row = page.match(/<tr data-team="61"[\s\S]*?<\/tr>/)![0];
        expect(row).toMatch(/hulk-bg-level-8[^>]*>1455<small[^>]*> #1<\/small>/);
        expect(row).toMatch(/<td class="text-center text-nowrap numeral ">10<\/td>/); // transfers in: plain
        expect(page.match(/<tr data-team="62"[\s\S]*?<\/tr>/)![0]).toContain('—');
        expect(words(page)).not.toMatch(/NaN|undefined|\bnull\b/);
    });
    test('an older season says what its returning production leaves out', () => {
        expect([2004, 2014, 2015].map(returningNote)).toEqual([expect.stringContaining('offense only'), expect.stringContaining('not every tackle'), null]);
    });
    test('one table empty beside the others is an outage; all of them empty is a season not loaded yet', async () => {
        reads.mockImplementation(async (s: unknown, t: string, q: Record<string, string>) => (t === 'team_talent' ? [] : answer(s, t, q)));
        const one = fakeAstro('/rosters');
        expect([(await prepareRosterBoard(one.astro)).teams, one.astro.response.status]).toEqual([null, 503]);
        reads.mockResolvedValue([]);
        const all = fakeAstro('/rosters');
        expect([(await prepareRosterBoard(all.astro)).teams, all.astro.response.status, all.cache.at(-1)]).toEqual([[], 200, false]);
    });
    test('a failed read is a 503 the page still renders, never cached', async () => {
        reads.mockRejectedValue(new Error('down'));
        const { astro, cache } = fakeAstro('/rosters');
        const props = await prepareRosterBoard(astro);
        expect([props.teams, astro.response.status, cache.at(-1), astro.response.headers.get('Cache-Control')]).toEqual([null, 503, false, 'no-store']);
        expect(await html(RosterBoard, props, astro)).toContain('id="roster-unavailable"');
    });
});

describe('team compare', () => {
    test('picks pair by position; blanks, repeats, unknown teams and a fifth are left out', () => {
        const parse = (q: string) => parsePicks(new URLSearchParams(q), 'cfb');
        expect(parse('season=2025&season=2026&season=2020&team=61&team=&team=333')).toEqual({ picks: [{ id: '61', season: 2025 }, { id: '333', season: 2020 }], dropped: 0 });
        expect(parse('team=61&season=2025&team=61&season=2025&team=999&season=2025&team=61&season=1950')).toEqual({ picks: [{ id: '61', season: 2025 }], dropped: 2 });
        expect(parse([2026, 2025, 2024, 2023, 2022].map((s) => `team=61&season=${s}`).join('&'))).toMatchObject({ dropped: 1, picks: { length: 4 } });
        expect(comparePath('nfl', [{ id: '12', season: 2024 }])).toBe('/nfl/teams/compare?team=12&season=2024');
    });
    test('the best rank is marked only when there is one to pick', () => {
        expect([bestOf([3, 1, null]), bestOf([2, 2]), bestOf([4, null])]).toEqual([1, null, null]);
    });
    test('the page: records from the schedule, ranks, the roster rows, the best in bold', async () => {
        const { astro } = fakeAstro('/teams/compare?team=61&season=2025&team=333&season=2026');
        const props = await prepareTeamCompare(astro, 'cfb');
        expect(props.teams!.map((t) => [t.id, t.season, t.record])).toEqual([['61', 2025, '2-1'], ['333', 2026, '0-1']]); // the fixture's games only
        const page = await html(TeamCompare, props, astro);
        expect(page).toMatch(/fw-bold">0\.34<small[^>]*> #11/);
        expect(page).toContain('Returning %');
        expect(words(page)).not.toMatch(/NaN|undefined|\bnull\b/);
    });
    test('the NFL has no roster rows and reads none; no picks reads nothing', async () => {
        reads.mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => (table === 'espn_schedule' && q.away_id === '12' ? [LIX] : []));
        const nfl = fakeAstro('/nfl/teams/compare?team=12&season=2024');
        const props = await prepareTeamCompare(nfl.astro, 'nfl');
        expect(props.teams!.map((t) => t.record)).toEqual(['0-1']);
        expect(nfl.cache.at(-1)).toMatchObject({ tags: ['season', 'nfl'] });
        expect(reads.mock.calls.every((c) => c[1] === 'espn_schedule')).toBe(true);
        expect(await html(TeamCompare, props, nfl.astro)).not.toContain('Returning %');
        reads.mockClear(); summaries.mockClear();
        const none = fakeAstro('/teams/compare');
        expect(await html(TeamCompare, await prepareTeamCompare(none.astro, 'cfb'), none.astro)).toContain('id="team-compare-empty"');
        expect([reads, summaries].map((m) => m.mock.calls.length)).toEqual([0, 0]);
    });
    test('a team-season without its numbers is shown and not kept', async () => {
        summaries.mockResolvedValue([]);
        const { astro, cache } = fakeAstro('/teams/compare?team=61&season=2025');
        const props = await prepareTeamCompare(astro, 'cfb');
        expect([props.teams!.length, cache.at(-1), astro.response.status]).toEqual([1, false, 200]);
    });
    test('one failed read fails the comparison', async () => {
        summaries.mockRejectedValue(new Error('down'));
        const { astro, cache } = fakeAstro('/teams/compare?team=61&season=2025');
        const props = await prepareTeamCompare(astro, 'cfb');
        expect([props.teams, astro.response.status, cache.at(-1)]).toEqual([null, 503, false]);
        expect(await html(TeamCompare, props, astro)).toContain('id="team-compare-unavailable"');
    });
});

describe('the series page', () => {
    test('the leader, the run and each team\'s own split', async () => {
        const { astro, cache } = fakeAstro('/series?team=61&vs=333');
        const props = await prepareTeamSeries(astro, 'cfb');
        const page = await html(TeamSeries, props, astro);
        expect(page).toContain('Alabama leads 10-6');
        expect(page).toContain('16 meetings since 2002. georgia won the previous two games. The average score is georgia ');
        const row = (label: string) => page.match(new RegExp(`<td class="text-left">${label}</td><td[^>]*>([^<]*)</td><td[^>]*>([^<]*)</td>`))!.slice(1);
        expect(row('Overall')).toEqual(['6-10', '10-6']);
        // Georgia at home is Alabama away, so the two tables mirror
        const [homeA] = row('Home'), [, awayB] = row('Away');
        expect(homeA.split('-').reverse().join('-')).toBe(awayB);
        expect(page.match(/<tr data-game=/g)).toHaveLength(16);
        // each row names the winner and the host, whichever team was picked first
        const rows = (h: string) => h.match(/<tr data-game=[\s\S]*?<\/tr>/g)!.map((r) => words(r).replace(/\s+/g, ' ').trim());
        const flipped = fakeAstro('/series?team=333&vs=61');
        expect(rows(page)).toEqual(rows(await html(TeamSeries, await prepareTeamSeries(flipped.astro, 'cfb'), flipped.astro)));
        // the newest three: at Alabama, the 2025 title game in Atlanta, at Georgia
        expect(rows(page).slice(0, 3)).toEqual(['Oct 10, 2026 ALA uga 20-17', 'Dec 6, 2025 Neutral uga 28-7', 'Sep 27, 2025 uga ALA 24-21']);
        for (const r of rows(page)) expect(r).toMatch(/^\w+ \d+, \d{4} (ALA|\w*uga|Neutral) (ALA|\w*uga) \d+-\d+( |$)/i);
        expect(rows(page).filter((r) => /(ALA|Neutral|uga) ALA /i.test(r))).toHaveLength(10);
        expect(page).not.toContain('are shown from the');
        expect(cache.at(-1)).toMatchObject({ tags: ['season', 'cfb'] });
        expect(words(page)).not.toMatch(/NaN|undefined|\bnull\b/);
    });
    test('an NFL team is named in full, so it leads in the plural', async () => {
        reads.mockImplementation(async (_s: unknown, _t: string, q: Record<string, string>) => (q.home_id === '21' && q.away_id === '12' ? [LIX] : []));
        const { astro } = fakeAstro('/nfl/series?team=12&vs=21');
        expect(await html(TeamSeries, await prepareTeamSeries(astro, 'nfl'), astro)).toContain('Philadelphia Eagles lead 1-0');
    });
    test('an unknown team, the same team twice or none asks for a pick and reads nothing', async () => {
        for (const q of ['', '?team=61', '?team=61&vs=61', '?team=999&vs=61']) {
            const { astro } = fakeAstro(`/series${q}`);
            expect(await html(TeamSeries, await prepareTeamSeries(astro, 'cfb'), astro), q).toContain('id="team-series-pick"');
        }
        expect(reads).not.toHaveBeenCalled();
    });
    test('two teams that never met say so, on a page that is not kept; half an answer is an outage', async () => {
        const never = fakeAstro('/series?team=61&vs=62');
        expect(await html(TeamSeries, await prepareTeamSeries(never.astro, 'cfb'), never.astro)).toContain('id="team-series-empty"');
        expect(never.cache.at(-1)).toBe(false);
        reads.mockImplementation(async (s: unknown, t: string, q: Record<string, string>) => { if (q.home_id === '333') throw new Error('down'); return answer(s, t, q); });
        const half = fakeAstro('/series?team=61&vs=333');
        expect((await prepareTeamSeries(half.astro, 'cfb')).games).toBeNull();
        expect(half.astro.response.status).toBe(503);
    });
    test('a load that lands between the two reads leaves the page uncached', async () => {
        reads.mockImplementation(async (...a: any[]) => { if (a[2].home_id === '333') a[7].held = false; return answer(a[0], a[1], a[2]); });
        const { astro, cache } = fakeAstro('/series?team=61&vs=333');
        expect((await prepareTeamSeries(astro, 'cfb')).games).toHaveLength(16);
        expect(cache.at(-1)).toBe(false);
    });
    test('a read that fills its limit is truncated, so it fails', async () => {
        reads.mockResolvedValue(Array.from({ length: TEAM_GAMES_LIMIT }, () => SCHEDULE[0]));
        const { astro } = fakeAstro('/series?team=61&vs=57');
        expect((await prepareTeamSeries(astro, 'cfb')).games).toBeNull();
    });
});

describe('the history page', () => {
    test('records by situation and season, bowls named, and no dead opponent links', async () => {
        const { astro } = fakeAstro('/team/61/history', { id: '61' });
        const props = await prepareTeamHistory(astro, 'cfb');
        if ('notFound' in props) throw new Error('not found');
        expect(props.games).toHaveLength(finals(SCHEDULE.filter((r) => r.home_id === UGA || r.away_id === UGA)).length);
        const page = await html(TeamHistory, props, astro);
        expect(page).toContain('Capital One Bowl');
        expect(page).toContain('/year/2012/team/158');
        expect(page).not.toContain('/year/2001/team/57'); // before the site's first season
        expect(words(page)).not.toMatch(/NaN|undefined|\bnull\b/);
    });
    test('an unknown team is a 404; no games at all is an outage', async () => {
        expect(await prepareTeamHistory(fakeAstro('/team/999999/history', { id: '999999' }).astro, 'cfb')).toEqual({ notFound: true });
        reads.mockResolvedValue([]);
        const { astro } = fakeAstro('/team/61/history', { id: '61' });
        const props = await prepareTeamHistory(astro, 'cfb');
        expect([props, astro.response.status]).toMatchObject([{ games: null }, 503]);
        expect(await html(TeamHistory, props, astro)).toContain('id="team-history-unavailable"');
    });
    test('Florida, as a check on a second team', () => {
        expect(recordOf(teamGames(between(UGA, FLA), FLA))).toBe('12-14');
    });
});

describe('roster and depth', () => {
    const chart = depthChart(depth);
    const group = (key: string) => chart.groups.find((g) => g.key === key)!;
    test('starts first, then workload, then name; every player once', () => {
        expect(chart.listedGames).toBe(11);
        expect(chart.players).toBe(depth.roster.length);
        expect(group('QB').players.slice(0, 3).map((p) => [p.name, p.starts, p.stats.dropbacks])).toEqual([['Gunner Stockton', 11, 292], ['Ryan Puglisi', 0, 31], ['Ryan Montgomery', 0, 4]]);
        // Phillips had more touches, Frazier more starts
        expect(group('RB').players.map((p) => p.name)).toEqual(['Nate Frazier', 'Dwight Phillips Jr.', 'Bo Walker', 'Wade Penn']);
        expect(depthChart({ ...depth, roster: [...depth.roster, depth.roster[0]] }).players).toBe(depth.roster.length);
    });
    test('the role rule', () => {
        expect([roleOf(6, 11, true), roleOf(5, 11, true), roleOf(0, 11, true), roleOf(0, 11, false)]).toEqual(['Starter', 'Spot starter', 'Played', 'Reserve']);
        expect(roleOf(0, 0, true)).toBe('Played'); // no starters listed: nobody is called one
        expect(group('OL').players.map((p) => [p.name, p.role])).toEqual([['Dontrell Glover', 'Starter'], ['Zykie Helton', 'Starter'], ['Michael Uini', 'Played'], ['Mason Short', 'Reserve']]);
    });
    test('without starters the order is by workload', () => {
        const none = depthChart({ ...depth, starts: [] });
        expect(none.groups.find((g) => g.key === 'RB')!.players[0].name).toBe('Dwight Phillips Jr.');
        expect(none.groups.flatMap((g) => g.players).some((p) => p.role === 'Starter')).toBe(false);
    });
    test('kicks, size and hometown; only a player with a page is linked', () => {
        expect(group('K').players[0]).toMatchObject({ name: 'Peyton Woodring', stats: { fg: '15-20', long: 49, xp: '65-65' } });
        expect(group('K').players[1]).toMatchObject({ name: 'Harran Zureikat', stats: { fg: null, long: null, xp: '3-3' } });
        expect(group('QB').players[0]).toMatchObject({ size: "6'1\", 215", hometown: 'Tiger, GA', linked: true });
        expect(group('LB').players[0].linked).toBe(false);
    });
    test('make-up: classes and home states add up from the rows, and one player came from another team', () => {
        const { makeUp, groups } = depthChart(depth, '61');
        const tally = (key: 'experience_abbreviation' | 'birth_place_state') => {
            const out: Record<string, number> = {};
            for (const p of depth.roster) if (p[key]) out[p[key]!] = (out[p[key]!] ?? 0) + 1;
            return out;
        };
        expect(Object.fromEntries(makeUp.classes.map((c) => [c.key, c.n]))).toEqual(tally('experience_abbreviation'));
        expect(makeUp.classes.map((c) => c.key)).toEqual(['FR', 'SO', 'JR', 'SR'].filter((k) => tally('experience_abbreviation')[k]));
        const states = tally('birth_place_state');
        expect(makeUp.states.map((s) => s.n)).toEqual(Object.values(states).sort((a, b) => b - a).slice(0, 3));
        for (const s of makeUp.states) expect(s.n).toBe(states[s.state]);
        expect(makeUp.transfers).toEqual({ n: 1, starters: 0 });
        expect(groups.flatMap((g) => g.players).filter((p) => p.previous).map((p) => [p.name, p.previous])).toEqual([['Jake Bobo', { id: '2535', name: 'Samford' }]]);
        // not read: unknown, never "none"
        expect(depthChart({ ...depth, previous: null }, '61').makeUp.transfers).toBeNull();
    });
    test('a player listed on this team too, or on two others, is not called a transfer', () => {
        const row = (athlete_id: number, team_id: number, team_location: string | null) => ({ athlete_id, team_id, team_location });
        const got = previousTeams('61', [row(1, 2, 'Auburn'), row(2, 2, 'Auburn'), row(2, 61, 'Georgia'), row(3, 2, 'Auburn'), row(3, 30, 'USC'),
            row(4, 61, 'Georgia'), row(5, 2, 'Auburn'), row(5, 2, 'Auburn'), row(6, 2, null)]);
        expect([...got]).toEqual([['1', { id: '2', name: 'Auburn' }], ['5', { id: '2', name: 'Auburn' }]]);
    });
    test('games: starts, or games with a stat when that is more', () => {
        for (const p of chart.groups.flatMap((g) => g.players)) expect(p.games).toBeGreaterThanOrEqual(p.starts);
        const [stockton, puglisi] = group('QB').players;
        expect(stockton.games).toBe(Math.max(11, ...depth.passing.filter((r) => String(r.player_id) === stockton.id).map((r) => r.games), ...depth.usage.filter((r) => String(r.player_id) === stockton.id).map((r) => r.games)));
        expect(puglisi.games).toBeGreaterThan(0);
        expect(group('OL').players.at(-1)!.games).toBe(0);
    });
    const tables: Record<string, unknown[]> = { rosters: depth.roster, game_rosters: depth.starts, usage_players: depth.usage, passing: depth.passing, usage_tackles: depth.tackles, usage_st_kickers: depth.kicking, usage_st_punters: depth.punting };
    test('the page says how it orders, and an unknown season falls back to the latest', async () => {
        reads.mockImplementation(async (_s: unknown, table: string) => tables[table]);
        const { astro, cache } = fakeAstro('/team/61/roster?season=1900', { id: '61' });
        const props = await prepareTeamDepth(astro);
        if ('notFound' in props) throw new Error('not found');
        const page = await html(TeamDepth, props, astro);
        expect(props.season).toBe(2026);
        expect(page).toMatch(/data-warn[^>]*>This is not the school(&#39;|')s depth chart\./); // never folded
        expect(page).toContain('Starters are known for 11 games.');
        expect(page).toContain('/players/4685578?season=2026');
        expect(cache.at(-1)).toMatchObject({ tags: ['season', 'cfb'] });
        expect(words(page)).not.toMatch(/NaN|undefined|\bnull\b/);
    });
    test('before 2025 the class, size and number are left off, and so is EPA per opportunity where receivers are named on catches', async () => {
        reads.mockImplementation(async (_s: unknown, table: string) => tables[table]);
        const { astro } = fakeAstro('/team/61/roster', { id: '61' });
        const props = await prepareTeamDepth(astro);
        if ('notFound' in props) throw new Error('not found');
        const heads = async (season: number) => (await html(TeamDepth, { ...props, season }, astro));
        const [y26, y23, y19] = [await heads(2026), await heads(2023), await heads(2019)];
        for (const h of [y23, y19]) {
            expect(h).not.toMatch(/>Class<|>Size<|>#</);
            expect(h).not.toContain("6'1");
            expect(h).toContain('shown from 2025');
        }
        expect(y26).toContain('>Class<');
        expect(y26).not.toContain('shown from 2025');
        expect([y26, y23, y19].map((h) => (h.match(/>EPA\/Opp</g) ?? []).length)).toEqual([3, 0, 3]);
        expect(y23).toContain('>EPA/DB<');
    });
    test('last season is read once for every team; its players show where they came from', async () => {
        reads.mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => (table === 'rosters' && q.season === '2025' ? depth.previous : tables[table]));
        const { astro, cache } = fakeAstro('/team/61/roster', { id: '61' });
        const props = await prepareTeamDepth(astro);
        if ('notFound' in props) throw new Error('not found');
        const page = await html(TeamDepth, props, astro);
        const last = reads.mock.calls.map((c) => [c[1], c[2]] as [string, Record<string, string>]).filter(([t, q]) => t === 'rosters' && q.season === '2025');
        expect(last.at(-1)![1]).not.toHaveProperty('team_id');
        expect(page).toMatch(/data-player="5300518"[^>]*data-transfer="true"/);
        expect(page.match(/data-transfer=/g)).toHaveLength(1);
        expect(words(page)).toContain('Samford');
        expect(page).toContain('>Transfers In</option>');
        expect(page).toContain('id="depth-classes"');
        expect(cache.at(-1)).toMatchObject({ tags: ['season', 'cfb'] });
    });
    test('last season failing or empty leaves the page up without transfers, and uncached', async () => {
        for (const last of [() => { throw new Error('down'); }, () => []]) {
            reads.mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => (table === 'rosters' && q.season === '2025' ? last() : tables[table]));
            const { astro, cache } = fakeAstro('/team/61/roster', { id: '61' });
            const props = await prepareTeamDepth(astro);
            if ('notFound' in props) throw new Error('not found');
            const page = await html(TeamDepth, props, astro);
            expect(astro.response.status ?? 200).toBe(200);
            expect(page).toContain('data-player="4685578"');
            expect(page).not.toMatch(/Transfers In|Previous Team/);
            expect(cache.at(-1)).toBe(false);
        }
    });
    test('before rosters could show it, last season is not read and nothing says transfer', async () => {
        reads.mockClear();
        reads.mockImplementation(async (_s: unknown, table: string) => tables[table]);
        const { astro, cache } = fakeAstro('/team/61/roster?season=2014', { id: '61' });
        const props = await prepareTeamDepth(astro);
        if ('notFound' in props) throw new Error('not found');
        const page = await html(TeamDepth, props, astro);
        expect(reads.mock.calls.filter((c) => c[1] === 'rosters')).toHaveLength(1);
        expect(page).not.toMatch(/Transfers In|Previous Team|depth-classes|All Classes/);
        expect(cache.at(-1)).toMatchObject({ tags: ['season', 'cfb'] });
    });
    test('a season before the rosters have positions opens the first one that does, and is in no menu', async () => {
        reads.mockImplementation(async (_s: unknown, table: string) => tables[table]);
        const { astro } = fakeAstro('/team/61/roster?season=2012', { id: '61' });
        const props = await prepareTeamDepth(astro);
        if ('notFound' in props) throw new Error('not found');
        expect(props.season).toBe(2014);
        const page = await html(TeamDepth, props, astro);
        const years = [...page.matchAll(/<option value="[^"]*roster[^"]*"[^>]*>(\d{4})</g)].map((m) => Number(m[1]));
        expect([years[0], years.at(-1)]).toEqual([2026, 2014]);
        // Florida A&M was an FBS team in 2004 alone
        expect(await prepareTeamDepth(fakeAstro('/team/50/roster', { id: '50' }).astro)).toEqual({ notFound: true });
    });
    test('one table failing fails the page: a chart missing a table would be in the wrong order', async () => {
        reads.mockImplementation(async (_s: unknown, table: string) => { if (table === 'usage_tackles') throw new Error('down'); return tables[table]; });
        const { astro, cache } = fakeAstro('/team/61/roster', { id: '61' });
        const props = await prepareTeamDepth(astro);
        expect([props, astro.response.status, cache.at(-1)]).toMatchObject([{ chart: null }, 503, false]);
        expect(await html(TeamDepth, props, astro)).toContain('id="depth-unavailable"');
        expect(await prepareTeamDepth(fakeAstro('/team/1/roster', { id: '1' }).astro)).toEqual({ notFound: true });
    });
});

describe('historical schedule integrity', () => {
    const game = SCHEDULE.find(r => r.game_id === 323360061)!;
    test('zero and lossy numeric identifiers cannot become game or opponent links', () => {
        for (const key of ['game_id', 'home_id', 'away_id']) {
            for (const value of [0, '9007199254740993']) expect(finals([{ ...game, [key]: value }])).toEqual([]);
        }
    });
    test('a padded ID cannot turn one school into two opponents', () => {
        expect(finals([{ ...game, away_id: '0' + game.home_id }])).toEqual([]);
    });
    test('one game ID cannot credit two different matchups across seasons', () => {
        const other = { ...SCHEDULE[0], game_id: String(game.game_id) };
        expect(finals([game, other])).toEqual([]);
        expect(finals([other, game, game])).toEqual([]);
        expect(finals([game, { ...game, game_id: String(game.game_id) }])).toEqual([game]);
    });
    test('a negative or fractional margin cannot enter one-score history', () => {
        for (const home_points of [-1, 0.5, Number.POSITIVE_INFINITY]) {
            expect(finals([{ ...game, home_points }])).toEqual([]);
        }
    });
    test('a zero poll rank or fractional seed is unknown without losing the game', () => {
        const played = teamGames([{ ...game, away_rank: 0, home_rank: 1.5 }], UGA);
        expect(played).toHaveLength(1);
        expect(recordLines(played, 'cfb').some(line => line.label.includes('Ranked'))).toBe(false);
    });
});

describe('once Plus opened, for a reader without it', () => {
    const both = async (path: string, params: Record<string, string>, prepare: (astro: any) => Promise<any>, Page: any) => {
        const all = fakeAstro(path, params), cut = fakeAstro(path, params);
        cut.astro.locals = { ...PLUS_OPEN };
        const [whole, free] = [await prepare(all.astro), await prepare(cut.astro)];
        return { whole, free, wholeHtml: await html(Page, whole, all.astro), freeHtml: await html(Page, free, cut.astro) };
    };
    test('team compare: two teams, nothing of the portal', async () => {
        const path = '/teams/compare?team=61&season=2025&team=333&season=2026&team=61&season=2026';
        const { whole, free, wholeHtml, freeHtml } = await both(path, {}, (a) => prepareTeamCompare(a, 'cfb'), TeamCompare);
        expect(whole.teams).toHaveLength(3);
        expect(free.teams.map((t: any) => [t.id, t.season])).toEqual([['61', 2025], ['333', 2026]]);
        expect(wholeHtml).toMatch(/transfer/i);
        expect(wholeHtml).not.toContain('id="compare-plus"');
        expect(freeHtml).toContain('id="compare-plus"');
        const table = freeHtml.split('id="team-compare-table"')[1].split('</table>')[0];
        expect(table).toContain('Returning %');
        expect(table).not.toMatch(/transfer/i);
        expect(JSON.stringify(free.rosters)).not.toMatch(/"transfers(In|Out)":\d/);
    });
    test('team history: the record by season alone', async () => {
        const { wholeHtml, freeHtml } = await both('/team/61/history', { id: '61' }, (a) => prepareTeamHistory(a, 'cfb'), TeamHistory);
        expect(wholeHtml).toContain('id="history-situation-table"');
        expect(wholeHtml).not.toContain('id="team-history-plus"');
        expect(freeHtml).toContain('id="history-season-table"');
        expect(freeHtml).toContain('id="team-history-plus"');
        expect(freeHtml).not.toContain('id="history-situation-table"');
        expect(freeHtml.split('id="history-season-table"')[1].split('</table>')[0]).not.toContain('Postseason');
    });
});

test('the roster board once Plus opened, without it: ten teams by talent, and two of the columns', async () => {
    const at = async (query: string, locals: object) => { const { astro } = fakeAstro(`/rosters${query}`); Object.assign(astro.locals, locals); const props = await prepareRosterBoard(astro); return { props, page: await html(RosterBoard, props, astro) }; };
    const free = await at('?sort=transfersIn&dir=asc', PLUS_OPEN), whole = await at('', {});
    expect([free.props.sort, free.props.ascending, free.props.locked]).toEqual(['talent', false, true]);
    expect(free.page).toContain('id="roster-plus"');
    expect(words(free.page)).not.toMatch(/Blue-Chip|Transfers In|Off Returning/);
    expect((free.page.match(/<tr data-team=/g) ?? []).length).toBe(Math.min(10, (whole.page.match(/<tr data-team=/g) ?? []).length));
    expect(free.page.split('id="roster-table"')[1].split('</table>')[0]).not.toMatch(/[?&;]sort=/);
});
