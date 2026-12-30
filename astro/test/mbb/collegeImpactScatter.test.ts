// ACC-2026-0366 ('bball-college-impact-scatter'): BB-G10's impact and team views on /mbb/scatter and /wbb/scatter, on real
// 2025-26 rows (fixtures/mbb/dashboards/college_impact_2026_sec.json.gz: the SEC's ncaa_player_crosswalk pairs and their
// ncaa_rapm rows, and every team_strength row; see fixtures/README.md). The Data API read itself is mocked at
// retrieveRowsFrom, so the real join (resources/scatterViews.ts) runs.
import '../helpers/basketballPreview';
import { renderLocals } from '../helpers/renderLocals';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { conferenceNames, conferences, coverage, readFix, seasonPlayers } from './dashboardFixtures';
import { withoutRoot } from '../helpers/astroRoot';

interface Pair { ncaa_player_id: string; espn_athlete_id: number; espn_team_id: number }
interface Rapm { player_id: string; player: string | null; orapm: number; drapm: number; rapm_net: number; off_poss: number }
const FIX = readFix<{ sec_espn_team_ids: number[]; crosswalk: Pair[]; ncaa_rapm: Rapm[]; team_strength: Record<string, unknown>[] }>('college_impact_2026_sec.json.gz');

const state = vi.hoisted(() => ({ crosswalk: [] as unknown[], rapm: [] as unknown[], teams: [] as unknown[], down: false, calls: [] as { schema: string; table: string; q: Record<string, string> }[] }));
vi.mock('../../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/sdv')>()),
    // the Data API's select and limit on the three tables, as the API applies them (the fixture is one season already);
    // a read without a limit gets a small default page, so a dropped limit shows up as missing rows
    retrieveRowsFrom: async (source: { schema: string }, table: string, q: Record<string, string>) => {
        state.calls.push({ schema: source.schema, table, q });
        if (state.down) throw new Error('down');
        const rows = (table === 'ncaa_player_crosswalk' ? state.crosswalk : table === 'ncaa_rapm' ? state.rapm : table === 'team_strength' ? state.teams : null) as Record<string, unknown>[] | null;
        if (!rows) throw new Error(`unexpected read ${table}`);
        const cols = q.select?.split(',');
        return rows.slice(0, q.limit === undefined ? 100 : Number(q.limit))
            .map((r) => (cols ? Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]])) : r));
    },
}));
vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async (s: number) => seasonPlayers(s as 2019 | 2023 | 2026),
    retrieveCoverageRows: async () => coverage(),
    retrieveConferenceRows: async (s: number) => ({ teams: conferences(s as 2019 | 2026), groups: conferenceNames(s as 2019 | 2026) }),
}));

import { impactPossMin, rankMins } from '../../src/basketball/config';
import { conferenceSlug } from '../../src/basketball/dashboards';
import { describeScatter } from '../../src/nba/charts/scatterChart';
import { AXIS_METRICS, IMPACT_METRICS, pointValue, SCATTER_METRICS, TEAM_COLUMNS, TEAM_METRICS } from '../../src/nba/scatterMetrics';
import { retrieveCollegeSeasonImpact } from '../../src/resources/scatterViews';
import { prepareBasketballScatter, scatterViewFlag, type BasketballScatterParams } from '../../src/routes/basketball/scatter';
import { BBALL_PLUS_FLAGS, FLAGS, isFeatureEnabled } from '../../src/utils/features';
import { BBALL_PLUS_PARTS } from '../../src/utils/plus';

const ON = { 'bball-college-impact-scatter': true };
const SEC = new Set(FIX.sec_espn_team_ids);
const ESPN_OF = new Map(FIX.crosswalk.map((p) => [String(p.ncaa_player_id), p.espn_athlete_id]));
const r4 = (v: unknown) => Math.round(Number(v) * 1e4) / 1e4;
// Darius Acuff (Arkansas), read off the capture: stats.ncaa.org 10804651 -> ESPN 5142620, 2,305 offensive possessions
const ACUFF = { espn: 5142620, ncaa: '10804651', o: 3.7039, d: 0.1244, net: 3.8283 };

function fakeAstro(path: string, flagOverrides: Record<string, boolean> = ON) {
    const cache: unknown[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: { flagOverrides } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
}
async function prep(path: string, flags: Record<string, boolean> = ON, league: 'mbb' | 'wbb' = 'mbb') {
    const { astro, cache } = fakeAstro(path, flags);
    const r = await prepareBasketballScatter(astro, league);
    if ('unavailable' in r) throw new Error('unexpected unavailable');
    return { r: r as BasketballScatterParams, cache };
}
const viewReads = () => state.calls.filter((c) => ['ncaa_player_crosswalk', 'ncaa_rapm', 'team_strength'].includes(c.table));

beforeEach(() => {
    state.crosswalk = FIX.crosswalk;
    state.rapm = FIX.ncaa_rapm;
    state.teams = FIX.team_strength;
    state.down = false;
    state.calls = [];
});
afterEach(() => { vi.restoreAllMocks(); });

describe('the flag', () => {
    test("its own preview flag, a Plus part ('WAR and impact beyond BPM'); the pros keep 'bball-impact-scatter'", () => {
        expect(FLAGS['bball-college-impact-scatter']).toBe('preview');
        expect(BBALL_PLUS_FLAGS.has('bball-college-impact-scatter')).toBe(true);
        expect(BBALL_PLUS_PARTS['WAR and impact beyond BPM']).toContain('bball-college-impact-scatter');
        expect([scatterViewFlag('nba'), scatterViewFlag('wnba'), scatterViewFlag('mbb'), scatterViewFlag('wbb')])
            .toEqual(['bball-impact-scatter', 'bball-impact-scatter', 'bball-college-impact-scatter', 'bball-college-impact-scatter']);
        // once Plus launches, a viewer without Plus loses it; with Plus, keeps it
        expect(isFeatureEnabled('bball-college-impact-scatter', { flagOverrides: { ...ON, 'gop-plus': true } })).toBe(false);
        expect(isFeatureEnabled('bball-college-impact-scatter', { flagOverrides: { ...ON, 'gop-plus': true }, plus: {} })).toBe(true);
    });
});

describe("the impact axes' possessions bar", () => {
    test('450 over the games in scope (33 MBB / 32 WBB in 2025-26), scaled like the FGA bar; the pros unchanged', () => {
        expect([impactPossMin('mbb', 2026), impactPossMin('wbb', 2026)]).toEqual([450, 450]);
        expect(impactPossMin('mbb', 2021)).toBe(327); // the 24-game season: 450 x 24 / 33
        expect(impactPossMin('wbb', 2021)).toBe(323); // 450 x 23 / 32
        expect([impactPossMin('nba', 2026), impactPossMin('wnba', 2026), impactPossMin('wnba', 2020)]).toEqual([2000, 800, 400]);
    });
});

describe('retrieveCollegeSeasonImpact', () => {
    test("two season reads; every ncaa_rapm league-estimand row, re-keyed to the ESPN id, renamed to player_impact's columns", async () => {
        const rows = await retrieveCollegeSeasonImpact('mbb', 2026);
        expect(state.calls.map((c) => [c.schema, c.table])).toEqual([['mbb', 'ncaa_player_crosswalk'], ['mbb', 'ncaa_rapm']]);
        expect(state.calls[0].q).toMatchObject({ season: '2026', select: 'ncaa_player_id,espn_athlete_id', limit: '9000' });
        expect(state.calls[1].q).toMatchObject({ season: '2026', estimand: 'league', select: 'player_id,off_poss,orapm,drapm,rapm_net', limit: '9000' });
        // unfiltered on the server: an empty read means the season is not published, not that nobody reached the bar
        expect(state.calls[1].q.off_poss__gte).toBeUndefined();
        const paired = FIX.ncaa_rapm.filter((r) => ESPN_OF.has(r.player_id));
        const unpaired = FIX.ncaa_rapm.filter((r) => !ESPN_OF.has(r.player_id));
        // every read row comes back: the paired ones re-keyed, the unpaired ones last with a null id
        expect(rows).toHaveLength(FIX.ncaa_rapm.length);
        expect(rows.slice(paired.length)).toEqual(unpaired.map((r) => ({ player_id: null, off_poss: r.off_poss })));
        for (const r of paired) {
            const row = rows.find((x) => x.player_id === String(ESPN_OF.get(r.player_id)))!;
            expect(row).toEqual({ player_id: String(ESPN_OF.get(r.player_id)), off_poss: r.off_poss, o_rapm: r.orapm, d_rapm: r.drapm, rapm: r.rapm_net });
        }
    });

    test('a row with no matched pair keeps only its possessions; a player with two pairs keeps the row with the most', async () => {
        const acuff = FIX.ncaa_rapm.find((r) => r.player_id === ACUFF.ncaa)!;
        state.crosswalk = [...FIX.crosswalk.filter((p) => p.ncaa_player_id !== ACUFF.ncaa), { ncaa_player_id: 'x1', espn_athlete_id: ACUFF.espn, espn_team_id: 8 }, { ncaa_player_id: 'x2', espn_athlete_id: ACUFF.espn, espn_team_id: 8 }];
        // the bigger row first and the smaller after it, both orders: neither "first wins" nor "last wins" passes
        for (const order of [[900, 600], [600, 900]]) {
            state.rapm = [...FIX.ncaa_rapm, ...order.map((poss, i) => ({ ...acuff, player_id: `x${i + 1}`, off_poss: poss, orapm: poss / 100 }))];
            const rows = await retrieveCollegeSeasonImpact('mbb', 2026);
            const his = rows.filter((r) => r.player_id === String(ACUFF.espn));
            expect(his).toEqual([{ player_id: String(ACUFF.espn), off_poss: 900, o_rapm: 9, d_rapm: acuff.drapm, rapm: acuff.rapm_net }]);
            // his own row lost its pair: it comes back unpaired, his transfer rows as one
            expect(rows.filter((r) => r.player_id !== null)).toHaveLength(FIX.ncaa_rapm.filter((r) => ESPN_OF.has(r.player_id)).length);
            expect(rows).toContainEqual({ player_id: null, off_poss: acuff.off_poss });
        }
    });

    test('strict: an outage rejects, never an empty season', async () => {
        state.down = true;
        await expect(retrieveCollegeSeasonImpact('wbb', 2026)).rejects.toThrow('down');
    });

    test('a read that fills its limit rejects (the view says unavailable) rather than dropping rows silently', async () => {
        const pad = (n: number) => Array.from({ length: n }, (_, i) => ({ ...FIX.ncaa_rapm[0], player_id: `pad${i}` }));
        state.rapm = [...FIX.ncaa_rapm, ...pad(9000 - FIX.ncaa_rapm.length)];
        await expect(retrieveCollegeSeasonImpact('mbb', 2026)).rejects.toThrow(/ncaa_rapm.*9000/);
        state.rapm = [...FIX.ncaa_rapm, ...pad(8999 - FIX.ncaa_rapm.length)];
        await expect(retrieveCollegeSeasonImpact('mbb', 2026)).resolves.toHaveLength(8999);
        state.crosswalk = Array.from({ length: 9000 }, (_, i) => ({ ncaa_player_id: `c${i}`, espn_athlete_id: i + 1, espn_team_id: 8 }));
        await expect(retrieveCollegeSeasonImpact('mbb', 2026)).rejects.toThrow(/ncaa_player_crosswalk.*9000/);
    });
});

describe('prepareBasketballScatter, college views', () => {
    test('flag off: no view and no view read; the shooting points as today', async () => {
        const { r } = await prep('/mbb/scatter?season=2026&conference=sec', {});
        expect(r.view).toBeUndefined();
        expect(viewReads()).toEqual([]);
        expect(r.points.every((p) => p.v.length === SCATTER_METRICS.length)).toBe(true);
    });

    test("the pros' flag alone does not turn the college views on", async () => {
        const { r } = await prep('/mbb/scatter?season=2026&conference=sec', { 'bball-impact-scatter': true });
        expect(r.view).toBeUndefined();
        expect(viewReads()).toEqual([]);
    });

    test("player view: the conference's shooters keep their values and gain their own ncaa_rapm RAPM; no SPM", async () => {
        const off = (await prep('/mbb/scatter?season=2026&conference=sec', {})).r.points;
        state.calls = [];
        const { r } = await prep('/mbb/scatter?season=2026&conference=sec');
        expect(r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 450 });
        expect(r.conference?.selected).toBe('sec');
        expect(r.points.map((p) => p.person_id)).toEqual(off.map((p) => p.person_id));
        expect(r.points.every((p) => SEC.has(p.team_id))).toBe(true);
        expect(r.points.map((p) => p.v.slice(0, SCATTER_METRICS.length))).toEqual(off.map((p) => p.v));
        const rated = new Map(FIX.ncaa_rapm.filter((x) => x.off_poss >= 450).map((x) => [ESPN_OF.get(x.player_id)!, x]));
        const joined = r.points.filter((p) => rated.has(p.person_id));
        expect(joined).toHaveLength(141); // the SEC's 157 shooters over the 40-FGA bar, 141 with 450+ offensive possessions
        for (const p of joined) {
            const x = rated.get(p.person_id)!;
            expect([pointValue(p, 'oRapm'), pointValue(p, 'dRapm'), pointValue(p, 'rapm')]).toEqual([r4(x.orapm), r4(x.drapm), r4(x.rapm_net)]);
            expect([pointValue(p, 'ospm'), pointValue(p, 'dspm'), pointValue(p, 'spm')]).toEqual([null, null, null]);
        }
        const acuff = r.points.find((p) => p.person_id === ACUFF.espn)!;
        expect([pointValue(acuff, 'oRapm'), pointValue(acuff, 'dRapm'), pointValue(acuff, 'rapm')]).toEqual([ACUFF.o, ACUFF.d, ACUFF.net]);
        expect(r.points.filter((p) => !rated.has(p.person_id)).every((p) => IMPACT_METRICS.every((m) => pointValue(p, m) === null))).toBe(true);
        // 144 SEC players reach 450 possessions; 3 have under 40 FGA, so are not points (the page names both bars)
        expect(FIX.ncaa_rapm.filter((x) => x.off_poss >= 450 && ESPN_OF.has(x.player_id)).length).toBe(144);
        expect(describeScatter(r.points, 'oRapm', 'dRapm', null, 40, 'players with 450+ offensive possessions and 40+ FGA')).toMatch(/^141 players with 450\+ offensive possessions and 40\+ FGA, D-RAPM against O-RAPM; medians /);
    });

    test('WBB reads its own schema at its own bar', async () => {
        state.crosswalk = []; // the SEC capture is MBB's: no WBB pair, so rows over the bar but no point is rated
        const { r } = await prep('/wbb/scatter?season=2026', ON, 'wbb');
        expect(viewReads().map((c) => [c.schema, c.table])).toEqual([['wbb', 'ncaa_player_crosswalk'], ['wbb', 'ncaa_rapm']]);
        expect(r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 450, unrated: 'unmatched' });
        expect(r.points.every((p) => IMPACT_METRICS.every((m) => pointValue(p, m) === null))).toBe(true); // a null id pairs nobody
    });

    test("a conference all under the bar is early even when another conference's player clears it, not unmatched", async () => {
        // the SEC capped at 449; one player outside the SEC (paired, not a point here) at 900
        state.crosswalk = [...FIX.crosswalk, { ncaa_player_id: 'elsewhere', espn_athlete_id: 999999001, espn_team_id: 99999 }];
        state.rapm = [...FIX.ncaa_rapm.map((x) => ({ ...x, off_poss: Math.min(x.off_poss, 449) })), { ...FIX.ncaa_rapm[0], player_id: 'elsewhere', off_poss: 900 }];
        const { r } = await prep('/mbb/scatter?season=2026&conference=sec');
        expect(r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 450, unrated: 'early' });
    });

    test('a season with no ncaa_rapm rows yet (2026-27 today) is unpublished: the shooting axes, said on the page', async () => {
        state.rapm = [];
        const { r } = await prep('/mbb/scatter?season=2026&conference=sec');
        expect(r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 450, unrated: 'unpublished' });
        expect(r.points.length).toBeGreaterThan(0);
    });

    test('rows published but nobody at the full-season bar yet (early season) is early, not unpublished', async () => {
        state.rapm = FIX.ncaa_rapm.map((x) => ({ ...x, off_poss: Math.min(x.off_poss, 449) }));
        const { r } = await prep('/mbb/scatter?season=2026&conference=sec');
        expect(r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 450, unrated: 'early' });
    });

    test('team view: the conference\'s team_strength rows as teams, the producer values in the team slots; All D-I every rated team', async () => {
        const { r } = await prep('/mbb/scatter?season=2026&conference=sec&view=teams');
        expect(viewReads().map((c) => c.table)).toEqual(['team_strength']);
        expect(viewReads()[0].q).toMatchObject({ season: '2026', limit: '600' });
        expect(r.view).toEqual({ kind: 'teams', failed: false });
        expect(r.points.map((p) => p.team_id).sort((a, b) => a - b)).toEqual([...SEC].sort((a, b) => a - b));
        expect(r.points.every((p) => p.v.length === AXIS_METRICS.length)).toBe(true);
        for (const p of r.points) {
            const row = FIX.team_strength.find((t) => Number(t.team_id) === p.team_id)!;
            for (const m of TEAM_METRICS) expect(pointValue(p, m)).toBe(r4(row[TEAM_COLUMNS[m]]));
        }
        const all = (await prep('/mbb/scatter?season=2026&conference=all&view=teams')).r.points;
        expect(all.length).toBeGreaterThan(300);
        expect(all.length).toBeLessThanOrEqual(FIX.team_strength.length);
        expect(describeScatter(r.points, 'adjOffRtg', 'adjDefRtg', null, 40, 'teams')).toMatch(/^16 teams, Adj\. def rating \(reversed\) against Adj\. off rating; medians /);
    });

    test('a failed read: the player view keeps the shooting axes, the team view plots nothing; both uncached', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        state.down = true;
        // the season players and conferences are mocked apart from retrieveRowsFrom, so only the view reads fail
        const p = await prep('/mbb/scatter?season=2026&conference=sec');
        expect(p.r.view).toEqual({ kind: 'players', failed: true });
        expect(p.r.points.length).toBeGreaterThan(0);
        expect(p.cache).toContain(false);
        const t = await prep('/mbb/scatter?season=2026&conference=sec&view=teams');
        expect(t.r.view).toEqual({ kind: 'teams', failed: true });
        expect(t.r.points).toEqual([]);
        expect(t.cache).toContain(false);
    });
});

describe('/mbb/scatter render, college views', () => {
    const container = loadRenderers([svelteRenderer()]).then((renderers) => AstroContainer.create({ renderers }));
    const render = async (path: string, league: 'mbb' | 'wbb' = 'mbb', flags: Record<string, boolean> = ON) => {
        const { default: Route } = await import('../../src/components/routes/NbaScatterRoute.astro');
        const data = await prepareBasketballScatter(fakeAstro(path, flags).astro, league);
        return (await container).renderToString(Route, { props: { data }, request: new Request(`https://gameonpaper.com${path}`), locals: renderLocals({ league, flagOverrides: flags }) });
    };

    test('player view: the picker under the college flag, RAPM\'s three axes first and no SPM, the conference kept on a view change', async () => {
        const html = await render('/mbb/scatter?season=2026&conference=sec');
        expect(html).toContain('id="nba-scatter-view"');
        expect(html).toContain('data-flag="bball-college-impact-scatter"');
        expect(html).toMatch(/<option value="players" selected[^>]*>Players: impact and shooting/);
        expect(html).toMatch(/<option value="oRapm" selected[^>]*>O-RAPM/);
        expect(html).toMatch(/<option value="dRapm" selected[^>]*>D-RAPM/);
        expect(html).not.toMatch(/O-SPM|D-SPM|value="spm"/);
        expect(html).toContain('RAPM is points per 100 possessions over the season, postseason included, from stats.ncaa.org lineups');
        expect(html).toContain('Players with 40+ FGA; the impact axes also need 450+ offensive possessions.');
        expect(html).toMatch(/<input type="hidden" name="conference" value="sec"/);
        expect(html).toMatch(/<desc>141 players with 450\+ offensive possessions and 40\+ FGA, D-RAPM against O-RAPM/);
        expect(withoutRoot(html)).not.toContain('undefined');
        expect(withoutRoot(html)).not.toContain('NaN');
    });

    test('team view: the SEC lead, the conference form keeps the view, the season links keep both', async () => {
        const html = await render('/mbb/scatter?season=2026&conference=sec&view=teams');
        expect(html).toMatch(/<option value="teams" selected[^>]*>Teams: ratings and four factors/);
        expect(html).toContain('Every SEC team&#39;s 2025-26 season, postseason included.');
        expect(html).toMatch(/<input type="hidden" name="view" value="teams"/);
        expect(html).toMatch(/conference=sec&(amp;)?view=teams/);
        expect(withoutRoot(html)).not.toContain('undefined');
    });

    test('an unrated season says why and keeps the shooting axes; the description does not promise impact', async () => {
        state.rapm = [];
        const html = await render('/mbb/scatter?season=2026&conference=sec');
        expect(html).toContain('id="nba-impact-unrated"');
        expect(html).toContain('RAPM for 2025-26 is not published yet; the shooting axes are shown.');
        expect(html).not.toMatch(/<option value="oRapm"/);
        expect(html).not.toContain('impact, shooting');
        state.rapm = FIX.ncaa_rapm.map((x) => ({ ...x, off_poss: Math.min(x.off_poss, 449) }));
        expect(await render('/mbb/scatter?season=2026&conference=sec')).toContain('No player shown has reached 450 offensive possessions in 2025-26 yet; the shooting axes are shown.');
        state.rapm = FIX.ncaa_rapm;
        state.crosswalk = [];
        expect(await render('/mbb/scatter?season=2026&conference=sec')).toContain('None of the players shown is matched to RAPM for 2025-26; the shooting axes are shown.');
    });

    test('flag off: no picker, no view read', async () => {
        const html = await render('/mbb/scatter?season=2026&conference=sec', 'mbb', {});
        expect(html).not.toContain('nba-scatter-view');
        expect(html).not.toContain('O-RAPM');
        expect(viewReads()).toEqual([]);
    });
});

test('the fixture is the SEC: every pair is an SEC team and the conference rows agree', () => {
    const confSec = new Set(conferences(2026).filter((r) => conferenceSlug(r.conference_id) === 'sec').map((r) => Number(r.team_id)));
    expect(SEC).toEqual(confSec);
    expect(FIX.crosswalk.every((p) => SEC.has(p.espn_team_id))).toBe(true);
    expect(rankMins('mbb', 2026).fga).toBe(40);
});
