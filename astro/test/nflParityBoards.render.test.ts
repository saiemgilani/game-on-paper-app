/**
 * The college Plus boards' NFL twins (owner 2026-12-10, parity Q2): Position Defense, Deserved Wins and Drive Efficiency
 * on /nfl/year/<y>/teams/<slug>, and the NFL week page's "Where the numbers disagreed", from real 2025 rows
 * (fixtures/README.md, nfl-parity-boards-2025). The reads are mocked at the fetch, so each board's own read, join and
 * ranks run.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { FLAGS } from '../src/utils/features';
import { NFL_FLAGGED_TEAM_CATEGORIES, teamBoardColumns, teamCategoryFirstSeason } from '../src/utils/constants';
import { modifyMetricForCategory } from '../src/utils/misc';
import { plusTeamBoard, teamBoardLive } from '../src/utils/plus';
import { paperIndexSpanNote } from '../src/utils/paperIndexSpan';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/nfl-parity-boards-2025.json.gz', import.meta.url))).toString());

const reads: URL[] = [];
/** tables whose read answers a 503, as an outage does */
const failing = new Set<string>();
/** tables whose read never answers (#644): a bounded read times out, the way AbortSignal.timeout ends it; an unbounded one is
 *  recorded and fails too, so the test can say which reads carried no bound rather than hang */
const stalling = new Set<string>();
const unbounded: string[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => {
        const u = new URL(String(url));
        reads.push(u);
        const table = u.pathname.split('/').pop();
        if (table && stalling.has(table)) {
            if (!init?.signal) unbounded.push(table);
            throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        }
        if (table && failing.has(table)) return new Response('{"detail":"down"}', { status: 503 });
        const select = u.searchParams.get('select') ?? '';
        const data = table === 'defense_vs_position' ? fx.dvp
            : table === 'team_tendencies' ? fx.tendencies
            : table === 'paper_index_games' ? fx.paper_index_2025_t2_w10
            : table === 'team_summaries' ? (select.includes('deserved_wins') ? fx.deserved : fx.drive_summaries)
            : [];
        return new Response(JSON.stringify({ data, count: data.length }), { status: 200 });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { reads.length = 0; failing.clear(); stalling.clear(); unbounded.length = 0; });

const ON = { 'nfl-defense-vs-position': true, 'nfl-deserved-wins': true, 'nfl-drive-efficiency': true, 'nfl-disagreed-results': true };

async function board(category: string, metric?: string, flags: Record<string, boolean> = {}) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category, metric: metric ?? modifyMetricForCategory(category, 'net_adj_epa', 'nfl') },
        request: new Request(`https://gameonpaper.com/nfl/year/2025/teams/${category}`),
        locals: { league: 'nfl', flagOverrides: { ...ON, ...flags } } as any,
    });
}
/** The team ids in board order (each row links /nfl/year/2025/team/<id>), first occurrence only. */
const order = (html: string) => [...new Set([...html.matchAll(/href="\/nfl\/year\/2025\/team\/(\d+)"/g)].map((m) => m[1]))];
const best = (rows: any[], key: string, low = false) => rows.filter((r) => r[key] != null).reduce((a, b) => ((low ? b[key] < a[key] : b[key] > a[key]) ? b : a));

describe('the NFL boards behind their own flags', () => {
    test('four preview flags, the three boards in the NFL flagged list and in Plus', () => {
        for (const f of Object.keys(ON)) expect(FLAGS[f]).toBe('preview');
        const listed = NFL_FLAGGED_TEAM_CATEGORIES.map(([c]) => c);
        for (const c of ['position-defense', 'deserved-wins', 'drive-efficiency']) {
            expect(listed).toContain(c);
            expect(plusTeamBoard(`/nfl/year/2025/teams/${c}`)).toEqual({ league: 'nfl', slug: c, year: 2025 });
        }
    });

    test('first seasons: NFL deserved wins from 2008, NFL position defense from the site\'s first; college unchanged', () => {
        expect(teamCategoryFirstSeason('deserved-wins', 'nfl')).toBe(2008);
        expect(teamCategoryFirstSeason('position-defense', 'nfl')).toBeUndefined();
        expect(teamCategoryFirstSeason('position-defense')).toBe(2014);
        expect(teamCategoryFirstSeason('deserved-wins')).toBeUndefined();
        const on = (f: string) => f === 'nfl' || f === 'nfl-deserved-wins';
        expect(teamBoardLive('deserved-wins', 2007, on, 'nfl')).toBe(false);
        expect(teamBoardLive('deserved-wins', 2008, on, 'nfl')).toBe(true);
    });

    test('the NFL drive board has no fei_* column and sorts by net points per drive; the college board keeps them', () => {
        expect(Object.keys(teamBoardColumns('drive-efficiency', 'nfl')!)).not.toContain('fei_net');
        expect(Object.keys(teamBoardColumns('drive-efficiency')!)).toContain('fei_net');
        expect(modifyMetricForCategory('drive-efficiency', 'net_adj_epa', 'nfl')).toBe('pts_per_drive_margin');
        expect(modifyMetricForCategory('drive-efficiency', 'net_adj_epa')).toBe('fei_net');
    });

    test('the route: each board a 404 with its flag off or before its floor; ?sort=fei_net falls back on the NFL only', async () => {
        const { prepareTeamCategory } = await import('../src/routes/leaderboards');
        const astro = (category: string, flagOverrides: Record<string, boolean>, year = '2025', sort = '') =>
            ({ params: { year, category }, url: new URL(`https://gameonpaper.com/nfl/year/${year}/teams/${category}${sort}`), locals: { flagOverrides } }) as any;
        for (const [c, flag] of [['position-defense', 'nfl-defense-vs-position'], ['deserved-wins', 'nfl-deserved-wins'], ['drive-efficiency', 'nfl-drive-efficiency']]) {
            // the public visitor (no preview, no override) and an explicit off both get the 404; only the board's own flag opens it
            expect(prepareTeamCategory(astro(c, {}), 'nfl')).toEqual({ notFound: true });
            expect(prepareTeamCategory(astro(c, { ...ON, [flag]: false }), 'nfl')).toEqual({ notFound: true });
            expect(prepareTeamCategory(astro(c, { [flag]: true }), 'nfl')).toMatchObject({ season: 2025, category: c });
        }
        expect(prepareTeamCategory(astro('deserved-wins', ON, '2007'), 'nfl')).toEqual({ notFound: true });
        expect(prepareTeamCategory(astro('drive-efficiency', ON, '2025', '?sort=fei_net'), 'nfl')).toEqual({ season: 2025, category: 'drive-efficiency', metric: 'pts_per_drive_margin' });
        expect(prepareTeamCategory(astro('drive-efficiency', { 'cfb-drive-efficiency': true }, '2025', '?sort=fei_net'), 'cfb')).toMatchObject({ metric: 'fei_net' });
        // the college fourth-down board carries its own columns: an NFL one there falls back too
        const fourth = prepareTeamCategory(astro('fourth-downs', { 'cfb-fourth-downs': true }, '2025', '?sort=fourth_go_rate_off'), 'cfb') as any;
        expect(fourth.metric).not.toBe('fourth_go_rate_off');
        expect(fourth).toMatchObject({ season: 2025, category: 'fourth-downs' });
    });

    test('the NFL week pages hand the route\'s Paper Index rows to the section, as the college ones do', () => {
        // DisagreedResults.astro reads on its own only when the page passes none, after the headers: a failed read there
        // could not keep a past week (cached for a year) out of the cache
        for (const f of ['[year].astro', '[year]/type/[type].astro', '[year]/type/[type]/week/[week].astro']) {
            const src = readFileSync(new URL(`../src/pages/nfl/year/${f}`, import.meta.url), 'utf8');
            expect(src, f).toContain('paperIndex } = await loadWeek(Astro, \'nfl\')');
            expect(src, f).toContain('paperIndex={paperIndex}');
        }
    });
});

describe('NFL Position Defense', () => {
    test('every defense, read without the FBS filter, least QB EPA allowed first, NFL copy', async () => {
        const html = await board('position-defense');
        const marks = [...html.matchAll(/<img [^>]*class="team-logo-\d+ [^"]*"[^>]*src="([^"]+)"/g)];
        expect(marks).toHaveLength(32);
        for (const [, src] of marks) {
            expect(src).toMatch(/^https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/nfl\/500\/[^&]+&amp;w=100&amp;h=100$/);
        }
        const read = reads.find((u) => u.pathname.endsWith('/defense_vs_position'))!;
        expect(read.pathname).toContain('/nfl/');
        expect(read.searchParams.get('division')).toBeNull();
        const ids = order(html);
        expect(ids.length).toBe(32);
        const qb = fx.dvp.filter((r: any) => r.position_group === 'QB' && r.epa_per_play_allowed_pct != null);
        expect(ids[0]).toBe(String(best(qb, 'epa_per_play_allowed', true).team_id));
        expect(html).toContain('Regular season and postseason games.');
        expect(html).not.toContain('FBS');
        expect(html).not.toContain('most incompletions');
        expect(html).toContain('Rk and shading rank the defenses that faced the group in at least 3 games');
        expect(html).toContain('data-flag="nfl-defense-vs-position"');
    }, 60_000);
});

describe('NFL Deserved Wins', () => {
    test('wins are deserved_wins + luck_wins (KC 2025: 6), and nothing selects a column the NFL lacks', async () => {
        const { retrieveDeservedWins } = await import('../src/resources/sdv');
        const rows: any[] = await retrieveDeservedWins(2025, undefined, 'nfl');
        const kc = rows.find((r) => String(r.team_id) === '12');
        expect(kc.paper_index_wins).toBe(6);
        const select = reads.find((u) => u.pathname.endsWith('/team_summaries'))!.searchParams.get('select')!;
        expect(select).not.toContain('paper_index_wins');
        expect(select).not.toContain('fbs_class');
        for (const r of rows) expect(Number.isInteger(r.paper_index_wins)).toBe(true);
    });

    test("G25 'deserved-wins-sort': the NFL board sorts by Deserved Wins too, the same 32 teams, highest first", async () => {
        const html = await board('deserved-wins', 'deserved_wins', { 'deserved-wins-sort': true });
        expect(html).toContain('data-flag="deserved-wins-sort"');
        const ids = order(html);
        expect(new Set(ids)).toEqual(new Set(order(await board('deserved-wins'))));
        const dw = (id: string) => fx.deserved.find((r: any) => String(r.team_id) === id).deserved_wins;
        const values = ids.map(dw);
        expect(values).toEqual(values.toSorted((a: number, b: number) => b - a));
        expect(html).toContain('value="deserved_wins"');
    }, 60_000);

    test('the board: luckiest first by the producer rank, the NFL span note, no college copy', async () => {
        const html = await board('deserved-wins');
        const ids = order(html);
        expect(ids.length).toBe(32);
        const byRank = [...fx.deserved].sort((a: any, b: any) => a.luck_wins_rank - b.luck_wins_rank);
        expect(ids[0]).toBe(String(byRank[0].team_id));
        expect(ids.at(-1)).toBe(String(byRank.at(-1).team_id));
        expect(html).toContain('data-flag="nfl-deserved-wins"');
        expect(html).toContain('Holdout season');
        expect(html).toContain('and its field-position curve');
        expect(html).toContain('Regular season games only.');
        // the column notes too: no college-only copy anywhere on the page
        expect(html).not.toContain('FCS');
        expect(html).toContain('regular-season games with a winner');
    }, 60_000);
});

describe('NFL Drive Efficiency', () => {
    test('points per drive joined from team_tendencies, ranked here; no adjusted column; best net first', async () => {
        const html = await board('drive-efficiency');
        expect(html).not.toContain('Adj EPA/Drive</');
        expect(html).toContain('Net Pts/Drive');
        expect(html).toContain('data-flag="nfl-drive-efficiency"');
        expect(html).toContain('except Pts/Drive, which counts the postseason too');
        const tt = new Map<string, number>(fx.tendencies.map((t: any) => [String(t.pos_team_id), t.pts_per_drive - t.def_pts_per_drive] as [string, number]));
        const ids = order(html);
        expect(ids.length).toBe(32);
        const top = [...tt.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
        expect(ids[0]).toBe(top);
        // the defense columns lead lowest: fewest points allowed per drive first
        const def = order(await board('drive-efficiency', 'pts_per_drive_def'));
        expect(def[0]).toBe(String(best(fx.tendencies, 'def_pts_per_drive', true).pos_team_id));
    }, 60_000);

    test('the ranks computed here run the way the college producer ranks them (checked against cfb.team_summaries 2026-12-10)', async () => {
        const { retrieveDriveEfficiency } = await import('../src/resources/sdv');
        const rows: any[] = await retrieveDriveEfficiency(2025, undefined, 'nfl');
        expect(rows.length).toBe(32);
        const rank1 = (key: string) => String(rows.find((r) => r[`${key}_rank`] === 1)?.team_id);
        const lowest = (key: string) => String(best(rows, key, true).team_id);
        const highest = (key: string) => String(best(rows, key).team_id);
        expect(rank1('pts_per_drive_margin')).toBe(highest('pts_per_drive_margin'));
        expect(rank1('pts_per_drive_off')).toBe(highest('pts_per_drive_off'));
        expect(rank1('pts_per_drive_def')).toBe(lowest('pts_per_drive_def'));
        // the toughest schedule leads both: the stingiest defenses faced (lowest) and the best offenses faced (highest)
        expect(rank1('def_strength_faced')).toBe(lowest('def_strength_faced'));
        expect(rank1('off_strength_faced')).toBe(highest('off_strength_faced'));
        // and the board's Rk cell prints the rank: rank 1 in the top row on the default sort
        const html = await board('drive-efficiency');
        expect(html).toMatch(new RegExp(`>1</td>\\s*<td[^>]*>[\\s\\S]{0,600}?href="/nfl/year/2025/team/${highest('pts_per_drive_margin')}"`));
    });

    test('the page reads the board: a failed or partial read is no-store, a whole one is left to the route\'s cache', async () => {
        const { prepareTeamBoardRead } = await import('../src/routes/leaderboards');
        const astro = (flags: Record<string, boolean>) => {
            const set: unknown[] = [];
            return { set, a: { locals: { flagOverrides: flags }, cache: { set: (c: unknown) => set.push(c) }, response: { headers: new Headers() } } as any };
        };
        const ok = astro(ON);
        const whole = await prepareTeamBoardRead(ok.a, 'nfl', 2025, 'drive-efficiency');
        expect(whole?.rows?.length).toBe(32);
        expect(ok.set).toEqual([]);
        expect(ok.a.response.headers.get('Cache-Control')).toBeNull();
        // team_tendencies down while team_summaries answers: not a board with its points columns blank, a failed read
        failing.add('team_tendencies');
        const down = astro(ON);
        expect(await prepareTeamBoardRead(down.a, 'nfl', 2025, 'drive-efficiency')).toMatchObject({ rows: null });
        expect(down.set).toEqual([false]);
        expect(down.a.response.headers.get('Cache-Control')).toBe('no-store');
        // and the other two boards the same way, on their own tables
        failing.add('defense_vs_position').add('team_summaries');
        for (const c of ['position-defense', 'deserved-wins']) {
            const x = astro(ON);
            expect((await prepareTeamBoardRead(x.a, 'nfl', 2025, c))?.rows ?? [], c).toEqual([]);
            expect(x.a.response.headers.get('Cache-Control'), c).toBe('no-store');
        }
        // the college fourth-down board reads in the page too: its team_tendencies down is no-store
        failing.add('team_tendencies');
        const fd = astro({ 'cfb-fourth-downs': true });
        expect((await prepareTeamBoardRead(fd.a, 'cfb', 2025, 'fourth-downs'))?.rows ?? []).toEqual([]);
        expect(fd.a.response.headers.get('Cache-Control')).toBe('no-store');
        // no board read for a board the viewer cannot see, or one that reads like the free boards
        expect(await prepareTeamBoardRead(astro({}).a, 'nfl', 2025, 'drive-efficiency')).toBeUndefined();
        expect(await prepareTeamBoardRead(astro(ON).a, 'nfl', 2025, 'offensive')).toBeUndefined();
    });

    test('#644: every board read is bounded, and a stalled one is an empty board that is never cached (both leagues)', async () => {
        const { prepareTeamBoardRead } = await import('../src/routes/leaderboards');
        const astro = (flags: Record<string, boolean>) => ({ locals: { flagOverrides: flags }, cache: { set: () => {} }, response: { headers: new Headers() } } as any);
        const CFB = { 'cfb-defense-vs-position': true, 'cfb-deserved-wins': true, 'cfb-drive-efficiency': true, 'cfb-fourth-downs': true };
        for (const t of ['team_summaries', 'team_tendencies', 'defense_vs_position', 'ratings']) stalling.add(t);
        const boards: [string, 'cfb' | 'nfl', string, Record<string, boolean>][] = [
            ['nfl', 'nfl', 'drive-efficiency', ON], ['nfl', 'nfl', 'position-defense', ON], ['nfl', 'nfl', 'deserved-wins', ON],
            ['cfb', 'cfb', 'drive-efficiency', CFB], ['cfb', 'cfb', 'position-defense', CFB], ['cfb', 'cfb', 'deserved-wins', CFB], ['cfb', 'cfb', 'fourth-downs', CFB],
        ];
        for (const [name, league, c, flags] of boards) {
            const a = astro(flags);
            const read = await prepareTeamBoardRead(a, league, 2025, c);
            expect(read, `${name} ${c}`).toBeDefined();
            expect(read!.rows ?? [], `${name} ${c}`).toEqual([]);
            expect(a.response.headers.get('Cache-Control'), `${name} ${c}`).toBe('no-store');
        }
        expect(unbounded).toEqual([]);
    });

    test('ties share their average rank', async () => {
        const { averageRanks } = await import('../src/resources/sdv');
        expect(averageRanks([3, 1, 3, null, 2], true)).toEqual([1.5, 4, 1.5, undefined, 3]);
        expect(averageRanks([3, 1, 3, 2], false)).toEqual([3.5, 1, 3.5, 2]);
    });
});

describe('NFL "Where the numbers disagreed"', () => {
    test('the NFL fit window and weeks; the NFL span wording differs from the college one', async () => {
        const { paperIndexWeekReadable } = await import('../src/resources/disagreedResults');
        expect(paperIndexWeekReadable(2025, 2, 18, 'nfl')).toBe(true);
        expect(paperIndexWeekReadable(2025, 3, 5, 'nfl')).toBe(true);
        expect(paperIndexWeekReadable(2025, 3, 6, 'nfl')).toBe(false);
        expect(paperIndexWeekReadable(2007, 2, 10, 'nfl')).toBe(false);
        expect(paperIndexWeekReadable(2025, 2, 18)).toBe(false);
        expect(paperIndexSpanNote('out_of_span', 2010, 'nfl')[1]).not.toContain('2016');
        expect(paperIndexSpanNote('out_of_span', 2010)[1]).toContain('2016');
    });

    async function week(flag: boolean) {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        return container.renderToString(SchedulePage, {
            props: { season: 2025, week: 10, seasontype: 2, isScoreboard: false, games: structuredClone(fx.scoreboard_2025_t2_w10), paperIndex: fx.paper_index_2025_t2_w10 },
            request: new Request('https://gameonpaper.com/nfl/year/2025/type/2/week/10'),
            locals: { league: 'nfl', flagOverrides: { 'nfl-disagreed-results': flag } } as any,
        });
    }

    test('on: the two 2025 week 10 finals whose loser had 60%+, linked to NFL game pages', async () => {
        const html = await week(true);
        expect(html).toContain('data-flag="nfl-disagreed-results"');
        const games = [...html.matchAll(/data-disagreed-game="(\d+)"/g)].map((m) => m[1]);
        expect(games.sort()).toEqual(['401772636', '401772769']);
        expect(html).toContain('href="/nfl/game/401772636"');
        expect(html).toContain('Holdout season');
    }, 60_000);

    test('off: no section', async () => {
        expect(await week(false)).not.toContain('disagreed-results');
    }, 60_000);

    test('the read goes to the NFL table', async () => {
        const { retrievePaperIndexWeek } = await import('../src/resources/disagreedResults');
        const rows = await retrievePaperIndexWeek(2025, 2, 10, 'nfl');
        expect(rows.length).toBe(28);
        expect(reads.at(-1)!.pathname).toContain('/nfl/');
    });
});
