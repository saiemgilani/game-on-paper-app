// BB-G10 ('bball-impact-scatter'): the scatter's impact (player) and team views, on real 2025-26 rows
// (fixtures/nba/player_impact_2026_bkn.json, team_strength_2026.json; see fixtures/README.md).
import { renderLocals } from '../helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { apiSeasonPlayerRows } from './rows';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/nba/${name}.json`, import.meta.url)).toString());
const IMPACT: Record<string, unknown>[] = read('player_impact_2026_bkn');
const STRENGTH: Record<string, unknown>[] = read('team_strength_2026');

const views = vi.hoisted(() => ({ impact: vi.fn(), teams: vi.fn(), college: vi.fn() }));
vi.mock('../../src/resources/scatterViews', () => ({ retrieveSeasonImpact: views.impact, retrieveSeasonTeamStrength: views.teams, retrieveCollegeSeasonImpact: views.college }));
vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => apiSeasonPlayerRows(),
}));

import { describeScatter } from '../../src/nba/charts/scatterChart';
import { AXIS_METRICS, IMPACT_COLUMNS, IMPACT_METRICS, pointValue, SCATTER_METRICS, TEAM_COLUMNS, TEAM_METRICS } from '../../src/nba/scatterMetrics';
import { prepareBasketballScatter, type BasketballScatterParams } from '../../src/routes/basketball/scatter';
import { impactPossMin } from '../../src/basketball/config';
import { withoutRoot } from '../helpers/astroRoot';

const ON = { 'bball-impact-scatter': true };
function fakeAstro(path: string, flagOverrides: Record<string, boolean> = {}) {
    const cache: unknown[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: { flagOverrides } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
}
async function prep(path: string, flags: Record<string, boolean> = ON, league: 'nba' | 'wnba' | 'mbb' = 'nba') {
    const { astro, cache } = fakeAstro(path, flags);
    const r = await prepareBasketballScatter(astro, league);
    if ('unavailable' in r) throw new Error('unexpected unavailable');
    return { r: r as BasketballScatterParams, cache };
}
const r4 = (v: unknown) => Math.round(Number(v) * 1e4) / 1e4;

beforeAll(() => {
    // every Data API read in this file is mocked above: a request that slips through must fail here, never reach the network
    vi.stubGlobal('fetch', () => { throw new Error('unmocked network read'); });
});
afterAll(() => { vi.unstubAllGlobals(); });
beforeEach(() => {
    views.impact.mockReset().mockResolvedValue(IMPACT);
    views.teams.mockReset().mockResolvedValue(STRENGTH);
});

describe('prepareBasketballScatter, BB-G10', () => {
    test('flag off: no view, no read, the shooting points as today', async () => {
        const { r } = await prep('/nba/scatter?season=2026', {});
        expect(r.view).toBeUndefined();
        expect(views.impact).not.toHaveBeenCalled();
        expect(views.teams).not.toHaveBeenCalled();
        expect(r.points.every((p) => p.v.length === SCATTER_METRICS.length)).toBe(true);
    });

    test('player view: one season read, each player over the possessions bar carries his own player_impact RAPM, SPM and BPM', async () => {
        const off = (await prep('/nba/scatter?season=2026', {})).r.points;
        const { r } = await prep('/nba/scatter?season=2026');
        expect(views.impact).toHaveBeenCalledTimes(1);
        expect(views.impact).toHaveBeenCalledWith('nba', 2026);
        expect(r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 2000 });
        expect(r.points.map((p) => p.person_id)).toEqual(off.map((p) => p.person_id));
        expect(r.points.every((p) => p.v.length === SCATTER_METRICS.length + IMPACT_METRICS.length)).toBe(true);
        // the shooting values are untouched
        expect(r.points.map((p) => p.v.slice(0, SCATTER_METRICS.length))).toEqual(off.map((p) => p.v));
        const byId = new Map(IMPACT.filter((row) => Number(row.off_poss) >= 2000).map((row) => [Number(row.player_id), row]));
        const joined = r.points.filter((p) => byId.has(p.person_id));
        expect(joined).toHaveLength(10); // the Nets' ten players with 2,000+ offensive possessions, all over the FGA bar
        for (const p of joined) for (const m of IMPACT_METRICS) expect(pointValue(p, m)).toBe(r4(byId.get(p.person_id)![IMPACT_COLUMNS[m]]));
        // Michael Porter Jr. (1629008), read off the file: 3,408 offensive possessions, O-RAPM +3.1352, D-RAPM -1.1828, O-BPM +2.2176
        const mpj = r.points.find((p) => p.person_id === 1629008)!;
        expect([pointValue(mpj, 'oRapm'), pointValue(mpj, 'dRapm'), pointValue(mpj, 'obpm')]).toEqual([3.1352, -1.1828, 2.2176]);
        // Q30: a shooter over the FGA bar with an impact row under 2,000 possessions keeps his shooting values and drops out of an
        // impact plot only, as does a player with no impact row
        const under = r.points.filter((p) => IMPACT.some((row) => Number(row.player_id) === p.person_id && Number(row.off_poss) < 2000));
        expect(under.length).toBeGreaterThan(0);
        const missing = r.points.filter((p) => !byId.has(p.person_id));
        expect(missing.length).toBeGreaterThan(under.length);
        expect(missing.every((p) => IMPACT_METRICS.every((m) => pointValue(p, m) === null))).toBe(true);
        expect(missing.every((p) => p.v.slice(0, SCATTER_METRICS.length).some((v) => v !== null))).toBe(true);
    });

    test('the default view is O-RAPM against D-RAPM over the players who have both; medians are those players\' own', async () => {
        const { r } = await prep('/nba/scatter?season=2026');
        const desc = describeScatter(r.points, 'oRapm', 'dRapm', 'Nets', 100, 'players with 2,000+ offensive possessions');
        const both = IMPACT.filter((row) => Number(row.off_poss) >= 2000 && r.points.some((p) => p.person_id === Number(row.player_id)));
        const med = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
        const mx = med(both.map((row) => r4(row.o_rapm))).toFixed(1);
        const my = med(both.map((row) => r4(row.d_rapm))).toFixed(1);
        expect(desc.startsWith(`${both.length} players with 2,000+ offensive possessions, D-RAPM against O-RAPM; medians ${mx} and ${my}.`)).toBe(true);
    });

    test('team view (?view=teams): every team_strength row as a team, its producer values in the team slots', async () => {
        const { r } = await prep('/nba/scatter?season=2026&view=teams');
        expect(views.teams).toHaveBeenCalledWith('nba', 2026);
        expect(views.impact).not.toHaveBeenCalled();
        expect(r.view).toEqual({ kind: 'teams', failed: false });
        expect(r.points).toHaveLength(30);
        expect(r.points.every((p) => p.v.length === AXIS_METRICS.length)).toBe(true);
        for (const row of STRENGTH) {
            const p = r.points.find((q) => q.team_id === Number(row.team_id))!;
            for (const m of TEAM_METRICS) expect(pointValue(p, m)).toBe(r4(row[TEAM_COLUMNS[m]]));
            for (const m of [...SCATTER_METRICS, ...IMPACT_METRICS]) expect(pointValue(p, m)).toBeNull();
        }
        const nets = r.points.find((p) => p.team_id === 1610612751)!;
        expect(nets).toMatchObject({ name: 'Brooklyn Nets', team: 'BKN', nets: true, headshot: 'https://a.espncdn.com/i/teamlogos/nba/500/bkn.png' });
        expect(r.points.filter((p) => p.nets)).toHaveLength(1);
        expect(describeScatter(r.points, 'adjOffRtg', 'adjDefRtg', null, 100, 'teams')).toMatch(/^30 teams, Adj\. def rating \(reversed\) against Adj\. off rating; medians /);
    });

    test('a failed player-view read keeps the shooting axes, uncached; a failed team read plots nothing, uncached', async () => {
        views.impact.mockRejectedValue(new Error('down'));
        const p = await prep('/nba/scatter?season=2026');
        expect(p.r.view).toEqual({ kind: 'players', failed: true });
        expect(p.r.points.length).toBeGreaterThan(0);
        expect(p.r.points.every((q) => q.v.length === SCATTER_METRICS.length)).toBe(true);
        expect(p.cache).toContain(false);
        views.teams.mockRejectedValue(new Error('down'));
        const t = await prep('/nba/scatter?season=2026&view=teams');
        expect(t.r.view).toEqual({ kind: 'teams', failed: true });
        expect(t.r.points).toEqual([]);
        expect(t.cache).toContain(false);
    });

    test('nothing on the impact axes: no rows is unpublished; rows with nobody at the 2,000 bar yet (2026-27 today) is early', async () => {
        views.impact.mockResolvedValue([]);
        expect((await prep('/nba/scatter?season=2026')).r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 2000, unrated: 'unpublished' });
        // live 2026-27 on 2026-12-12: 492 rows, the most offensive possessions 1,684
        views.impact.mockResolvedValue(IMPACT.map((x) => ({ ...x, off_poss: Math.min(Number(x.off_poss), 1684) })));
        const early = await prep('/nba/scatter?season=2026');
        expect(early.r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 2000, unrated: 'early' });
        expect(early.r.points.every((p) => IMPACT_METRICS.every((m) => pointValue(p, m) === null))).toBe(true);
        expect(early.cache).not.toContain(false); // a real state of the season, cached like any render
    });

    test("WNBA reads its own league; college is unchanged with the pros' flag on (it has its own)", async () => {
        const w = await prep('/wnba/scatter?season=2025', ON, 'wnba');
        expect(w.r.view?.kind).toBe('players');
        expect(views.impact).toHaveBeenCalledWith('wnba', 2025);
        expect(w.r.view).toEqual({ kind: 'players', failed: false, minOffPoss: 800 });
        views.impact.mockClear();
        // college, both views, with the pros' flag on: no view and no view read of any kind (nothing swallowed)
        for (const path of ['/mbb/scatter', '/mbb/scatter?view=teams']) {
            vi.spyOn(console, 'error').mockImplementation(() => {}); // the unmocked college conference read is refused here
            const { astro } = fakeAstro(path, ON);
            const m = await prepareBasketballScatter(astro, 'mbb');
            expect('view' in m ? m.view : undefined).toBeUndefined();
        }
        expect(views.impact).not.toHaveBeenCalled();
        expect(views.teams).not.toHaveBeenCalled();
        expect(views.college).not.toHaveBeenCalled();
    });
});

describe("Q30: the impact axes' possessions bar", () => {
    test("2,000 NBA / 800 WNBA offensive possessions over a full season, scaled by the season's games like the FGA bar", () => {
        expect(impactPossMin('nba', 2026)).toBe(2000);
        expect(impactPossMin('wnba', 2026)).toBe(800); // 44 games
        expect(impactPossMin('wnba', 2024)).toBe(727); // 40 games
        expect(impactPossMin('wnba', 2020)).toBe(400); // the 22-game season
        expect(impactPossMin('mbb', 2026)).toBe(450); // college's own bar (test/mbb/collegeImpactScatter.test.ts)
    });
});

describe('/nba/scatter render, BB-G10', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const render = async (url: string, flags: Record<string, boolean>) => {
        const { default: Page } = await import('../../src/pages/nba/scatter.astro');
        return container.renderToString(Page, { request: new Request(`https://gameonpaper.com${url}`), locals: renderLocals({ flagOverrides: { nba: true, ...flags } }) });
    };

    test('player view: the view picker, the impact axes first, D-RAPM against O-RAPM selected', async () => {
        const html = await render('/nba/scatter?season=2026', ON);
        expect(html).toContain('id="nba-scatter-view"');
        expect(html).toMatch(/<option value="players" selected[^>]*>Players: impact and shooting/);
        expect(html).toMatch(/<select name="y"[^>]*>\s*<!--\[-->\s*<option value="oRapm"/);
        for (const [key, label] of [['obpm', 'O-BPM'], ['dbpm', 'D-BPM'], ['bpm', 'BPM']]) expect(html).toMatch(new RegExp(`<option value="${key}"[^>]*>${label}<`));
        expect(html).toMatch(/<option value="dRapm" selected[^>]*>D-RAPM/);
        expect(html).toMatch(/<option value="oRapm" selected[^>]*>O-RAPM/);
        expect(html).toContain('D-RAPM against O-RAPM');
        expect(html).toContain('RAPM, SPM and BPM are points per 100 possessions');
        expect(html).toContain('Players with 2,000+ offensive possessions on the impact axes and 100+ FGA on the shooting axes.');
        expect(html).toMatch(/<desc>\d+ players with 2,000\+ offensive possessions, D-RAPM against O-RAPM/);
        expect(html).toContain('2,000+ offensive possessions for RAPM, SPM and BPM, 100+ field-goal attempts for shooting');
        expect(html).not.toMatch(/adj_rapm|Adj\. RAPM|WAR/);
        expect(withoutRoot(html)).not.toContain('undefined');
        expect(withoutRoot(html)).not.toContain('NaN');
    });

    test('team view: the picker on Teams, the team axes, logos, a season change keeps the view', async () => {
        const html = await render('/nba/scatter?season=2026&view=teams', ON);
        expect(html).toMatch(/<option value="teams" selected[^>]*>Teams: ratings and four factors/);
        expect(html).toContain('Adj. def rating (reversed) against Adj. off rating');
        expect(html).toContain('placeholder="team name"');
        expect(html).toContain('view=teams'); // the season picker's links
        expect(withoutRoot(html)).not.toContain('undefined');
    });

    test('a failed team read says so instead of an empty plot', async () => {
        views.teams.mockRejectedValue(new Error('down'));
        const html = await render('/nba/scatter?season=2026&view=teams', ON);
        expect(html).toContain('The team numbers are temporarily unavailable.');
        expect(html).not.toContain('<desc>');
    });

    test('early season: the shooting axes and a note that says why, not "not published"', async () => {
        views.impact.mockResolvedValue(IMPACT.map((x) => ({ ...x, off_poss: Math.min(Number(x.off_poss), 1684) })));
        const html = await render('/nba/scatter?season=2026', ON);
        expect(html).toContain('No player shown has reached 2,000 offensive possessions in 2025-26 yet; the shooting axes are shown.');
        expect(html).not.toContain('not published');
        expect(html).not.toMatch(/<option value="oRapm"/);
        expect(html).not.toContain('impact, shooting');
    });

    test('flag off: no picker, no read', async () => {
        const html = await render('/nba/scatter?season=2026', { 'bball-impact-scatter': false });
        expect(html).not.toContain('nba-scatter-view');
        expect(html).not.toContain('O-RAPM');
        expect(views.impact).not.toHaveBeenCalled();
    });
});

describe('/nba/scatter head, BB-G10', () => {
    test("the team view's canonical keeps ?view=teams; its description names teams", async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../../src/pages/nba/scatter.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/nba/scatter?season=2026&view=teams'), locals: renderLocals({ flagOverrides: { nba: true, ...ON } }) });
        expect(html).toMatch(/rel="canonical" href="[^"]*\/nba\/scatter\?season=2026&(amp;)?view=teams"/);
        expect(html).toContain('Every NBA team in 2025-26, plotted on two ratings or four factors');
    });
});
