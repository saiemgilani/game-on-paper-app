// The team page's win profile ('bball-win-profile', ACC-2026-0516) and the player page's RAPM parts ('bball-impact-factors',
// ACC-2026-0470), on real 2025-26 rows: the Nets' 82 games with both teams' four factors, and 67 players' parts, season and current ratings
// (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';

const from = vi.hoisted(() => ({ rows: vi.fn(), fn: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => from.rows(...a), retrieveRowsFrom: (...a: unknown[]) => from.fn(...a) }));
import ImpactFactors from '../src/components/nba/ImpactFactors.astro';
import TeamWinProfile from '../src/components/nba/TeamWinProfile.astro';
import { retrieveImpactFactors } from '../src/resources/impactFactors';
import { retrieveLeagueGameRates } from '../src/resources/teamSeason';
import { expectedLines, startingShare } from '../src/utils/expectedImpact';
import { impactParts } from '../src/utils/impactFactors';
import { scheduleRows } from '../src/utils/teamSeason';
import { winProfile } from '../src/utils/winProfile';
import { withoutRoot } from './helpers/astroRoot';

const gz = (n: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${n}.json.gz`, import.meta.url))).toString());
const T = gz('team-season-nba-2026');
const OPP = gz('win-profile-opponents-nba-2026');
const SCHED = scheduleRows([...T.home, ...T.away], T.gameRates, 17);
const F = gz('impact-factors-nba-2026');
const table = (t: { columns: string[]; rows: unknown[][] }): any[] => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
const ROWS = table(F);
const IMPACT = table(F.impact);
const CURRENT = table(F.current);
/** a row as the table serves it before it is rebuilt with the transition columns */
const before = (r: object) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.includes('trans_')));

describe('winProfile', () => {
    const p = winProfile(SCHED, OPP)!;
    test("the Nets' 20-62: each target's record and the targets-met table both add up to the season", () => {
        expect(p.games).toBe(82);
        expect(p.targets).toHaveLength(5);
        for (const t of p.targets) {
            expect([t.met.wins + t.missed.wins, t.met.losses + t.missed.losses]).toEqual([20, 62]);
            expect(t.target).toBeCloseTo((t.inWins + t.inLosses) / 2, 12);
            // meeting a target goes with winning more often than missing it
            expect(t.met.wins / (t.met.wins + t.met.losses)).toBeGreaterThan(t.missed.wins / (t.missed.wins + t.missed.losses));
        }
        expect([p.byMet.reduce((n, r) => n + r.wins, 0), p.byMet.reduce((n, r) => n + r.losses, 0)]).toEqual([20, 62]);
        // shooting, on both ends, decides the most: Oliver's own order
        expect(p.targets.slice(0, 2).map((t) => t.label).sort()).toEqual(['Opp eFG%', 'eFG%']);
        expect(p.targets.find((t) => t.label === 'eFG%')!.atLeast).toBe(true);
        expect(p.targets.find((t) => t.label === 'Opp eFG%')!.atLeast).toBe(false);
    });
    test('fewer than five wins or losses, or no opponent row: no profile', () => {
        const lost = SCHED.filter((g) => g.teamScore! < g.oppScore!), won = SCHED.filter((g) => g.teamScore! > g.oppScore!);
        expect(winProfile([...lost, ...won.slice(0, 4)], OPP)).toBeNull();
        expect(winProfile([...lost, ...won.slice(0, 5)], OPP)!.games).toBe(67);
        expect(winProfile(SCHED, [])).toBeNull();
    });
});

describe('impactParts', () => {
    test('both splits of each end add up to it, on every player', () => {
        expect(ROWS.length).toBeGreaterThan(60);
        for (const r of ROWS) {
            const p = impactParts(r)!;
            for (const lines of [p.factors, p.transition!.lines]) {
                const total = lines.at(-1)!;
                expect([total.offense.value, total.defense.value]).toEqual([r.o_rapm, r.d_rapm]);
                for (const end of ['offense', 'defense'] as const) expect(lines.slice(0, -1).reduce((n, l) => n + l[end].value!, 0)).toBeCloseTo(total[end].value!, 8);
            }
            expect(p.transition!.ptsIn!).toBeGreaterThan(p.transition!.ptsOut!);
        }
    });
    test('a table without the transition columns, or a season without the flag: the factors alone', () => {
        const old = impactParts(before(ROWS[0]) as any)!;
        expect(old.transition).toBeNull();
        expect(old.factors).toEqual(impactParts(ROWS[0])!.factors);
        expect(impactParts({ ...ROWS[0], d_trans_pts_rapm: null })!.transition).toBeNull();
    });
    test('no row, or no rating: nothing', () => {
        expect(impactParts(undefined)).toBeNull();
        expect(impactParts({ o_rapm: null, d_rapm: null })).toBeNull();
    });
});

describe('expected beside actual', () => {
    test('expected and added make the season rating, and each net is its two ends, on every player', () => {
        expect(IMPACT.length).toBe(ROWS.length);
        for (const r of IMPACT) {
            const [expected, added, rating] = expectedLines([r])!.map((l) => l.values);
            for (const i of [0, 1, 2]) expect(expected[i] + added[i]).toBeCloseTo(rating[i], 10);
            for (const v of [expected, added, rating]) expect(v[0] + v[1]).toBeCloseTo(v[2], 8);
            expect(rating).toEqual([r.o_reml_rapm, r.d_reml_rapm, r.reml_rapm]);
        }
    });
    test('no row, a failed read, or a season before both ratings: nothing', () => {
        for (const rows of [undefined, null, [], [{ ...IMPACT[0], box_prior: null }], [{ ...IMPACT[0], o_reml_rapm: null }]]) expect(expectedLines(rows)).toBeNull();
    });
    test("the starting estimate's share is the producer's weight as a whole percent", () => {
        for (const r of CURRENT) expect(startingShare([r])).toEqual({ pct: Math.round(100 * r.prior_weight), asOf: r.as_of });
        for (const rows of [undefined, null, [], [{ ...CURRENT[0], prior_weight: undefined }], [{ ...CURRENT[0], prior_weight: null }]]) expect(startingShare(rows)).toBeNull();
        // a weight on a row whose rating the Impact panel hides: no note
        expect(startingShare([{ ...CURRENT[0], o_current_impact: null, d_current_impact: null, current_impact: null }])).toBeNull();
    });
});

test('the reads are strict: one player row, and one league-season of game rates', async () => {
    from.rows.mockResolvedValue([ROWS[0]]); from.fn.mockResolvedValue([]);
    expect(await retrieveImpactFactors('nba', 2026, 1629008)).toEqual(impactParts(ROWS[0]));
    expect(from.rows.mock.calls[0].slice(0, 2)).toEqual(['nba', 'player_factor_rapm']);
    expect(from.rows.mock.calls[0][2]).toEqual({ season: '2026', player_id: '1629008', limit: '1' }); // no select: a table without the new columns would refuse it
    expect(from.rows.mock.calls[0][4]).toBe(true);
    await retrieveLeagueGameRates('mbb', 2026);
    expect(from.fn.mock.calls[0][2]).toEqual({ season: '2026', select: 'game_id,team_id,efg_pct,tov_pct,orb_pct,ft_rate', limit: '16000' });
    from.rows.mockResolvedValue([]);
    expect(await retrieveImpactFactors('nba', 2026, 1)).toBe('none');
});

describe('the templates', () => {
    let c: AstroContainer;
    beforeAll(async () => { c = await AstroContainer.create(); });
    const render = (C: any, props: object) => c.renderToString(C, { props: { season: 2026, ...props }, locals: { league: 'nba' } as any });
    test('the win profile and its three states', async () => {
        const html = await render(TeamWinProfile, { data: winProfile(SCHED, OPP), teamName: 'Brooklyn Nets' });
        expect(html).toMatch(/≥ \d+\.\d%/);
        expect(html).toMatch(/≤ \d+\.\d%/);
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined/);
        expect(await render(TeamWinProfile, { data: 'none', teamName: 'Brooklyn Nets' })).toContain('need 5 wins and 5 losses');
        expect(await render(TeamWinProfile, { data: null, teamName: 'Brooklyn Nets' })).toContain('temporarily unavailable');
        const locked = await render(TeamWinProfile, { data: 'locked', teamName: 'Brooklyn Nets' });
        expect(locked).toContain('id="win-profile-plus"');
        expect(locked).toContain('See their target in five key stats and their record when they meet each, with Game on Paper Plus.');
        expect(locked).not.toContain('<table');
    });
    test('the parts and their two states', async () => {
        const html = await render(ImpactFactors, { parts: impactParts(ROWS[0]), name: 'Him' });
        expect(html.match(/data-factor="/g)).toHaveLength(10);
        expect(html).toContain('id="impact-parts-transition"');
        expect(html).toMatch(/scored 1\.\d\d points a possession in transition and 1\.\d\d the rest/);
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined/);
        // the two noisy parts carry no percentile color; every other part does
        const shaded = (l: string) => /class="numeral text-end [^"]+"/.test(html.split(`data-factor="${l}"`)[1].split('</tr>')[0].replaceAll('text-end text-muted fw-normal', ''));
        for (const l of ['Other', 'Scoring in transition']) expect(shaded(l)).toBe(false);
        for (const l of ['Shooting', 'How often in transition', 'Scoring the rest of the time']) expect(shaded(l)).toBe(true);
        const old = await render(ImpactFactors, { parts: impactParts(before(ROWS[0]) as any), name: 'Him' });
        expect(old.match(/data-factor="/g)).toHaveLength(6);
        expect(old).not.toContain('In transition and the rest');
        expect(await render(ImpactFactors, { parts: 'none', name: 'Him' })).toContain('No 2025-26 RAPM yet');
        expect(await render(ImpactFactors, { parts: null, name: 'Him' })).toContain('temporarily unavailable');
    });
    test('expected beside actual, with the starting share only while Current impact shows', async () => {
        const [impact, current] = [[IMPACT[0]], [CURRENT.find((r) => r.player_id === IMPACT[0].player_id)]];
        const both = await render(ImpactFactors, { parts: null, impact, current, name: 'Him' });
        expect(both.match(/data-expected="/g)).toHaveLength(3);
        expect(both).toContain(`About ${Math.round(100 * current[0].prior_weight)}% of Him’s Current impact on Apr 7`);
        expect(withoutRoot(both)).not.toMatch(/NaN|undefined/);
        expect(await render(ImpactFactors, { parts: null, impact, name: 'Him' })).not.toContain('impact-starting-share');
        // Current impact starts on opening night, before there is a season rating: the note stands without the table
        const early = await render(ImpactFactors, { parts: null, impact: [], current, name: 'Him' });
        expect(early).toContain('impact-starting-share');
        expect(early).not.toContain('data-expected=');
        expect(await render(ImpactFactors, { parts: null, impact: null, name: 'Him' })).not.toContain('impact-expected');
    });
});
