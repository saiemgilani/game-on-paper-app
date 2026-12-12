import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { fmtNet, pointTitle, ratingTrajectory, trajectorySummary, type RatingWeek } from '../src/utils/ratingTrajectory';

// 'cfb-rating-trajectory' (CFBE-4) on real 2026 ratings_weekly rows from the Data API (fixtures/README.md:
// ratings-weekly-cfb-2026.json): Alabama 333, Georgia 61 (first rated after week 2), Ohio State 194 and Northwestern 77
// (first rated after week 3). The expected numbers were read off the same file in Python, apart from this code (2026-12-01).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fixture: (RatingWeek & { team_id: number })[] = JSON.parse(readFileSync(new URL('./fixtures/ratings-weekly-cfb-2026.json', import.meta.url), 'utf8')).data;
const rowsOf = (id: number) => fixture.filter((r) => r.team_id === id);

describe('ratingTrajectory on real weekly ratings', () => {
    test('the summary line: last, first, high, low and best rank, per team', () => {
        const say = (id: number, name: string) => trajectorySummary(name, ratingTrajectory(rowsOf(id))!);
        expect(say(333, 'Alabama')).toBe("Alabama's Net Adj EPA/Play is +0.33 (#11) after week 13, from +0.42 (#14) after week 1. Season high +0.48 after week 5; low +0.31 after week 2; best rank #5 after week 5.");
        expect(say(61, 'Georgia')).toBe("Georgia's Net Adj EPA/Play is +0.54 (#3) after week 13, from +0.95 (#1) after week 2. Season high +0.95 after week 2; low +0.38 after week 7; best rank #1 after week 2.");
        expect(say(194, 'Ohio State')).toBe("Ohio State's Net Adj EPA/Play is +0.36 (#7) after week 13, from +0.66 (#4) after week 1. Season high +0.66 after week 1; low +0.34 after week 2; best rank #4 after week 1.");
        expect(say(77, 'Northwestern')).toBe("Northwestern's Net Adj EPA/Play is +0.20 (#27) after week 13, from +0.26 (#25) after week 3. Season high +0.40 after week 5; low +0.19 after week 12; best rank #10 after week 5.");
    });

    test('a point per rated week, left to right; a team first rated after week 3 starts right of the axis', () => {
        const bama = ratingTrajectory(rowsOf(333))!;
        expect(bama.points.map((p) => p.through_week)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
        expect(bama.points.every((p, i) => i === 0 || p.px > bama.points[i - 1].px)).toBe(true);
        // half a week in from each edge
        const slot = (bama.plotRight - bama.plotLeft) / 13;
        expect(bama.points[0].px).toBeCloseTo(bama.plotLeft + slot / 2, 0);
        expect(bama.last.px).toBeCloseTo(bama.plotRight - slot / 2, 0);
        expect(bama.xTicks.map((x) => x.v)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
        const nu = ratingTrajectory(rowsOf(77))!;
        expect(nu.points).toHaveLength(11);
        expect(nu.xTicks[0].v).toBe(1);
        expect(nu.points[0].px).toBe(nu.xTicks[2].p);
        // higher rating, higher on the chart; every point inside the y ticks
        const top = nu.yTicks.at(-1)!.p, bottom = nu.yTicks[0].p;
        expect(nu.high.py).toBe(Math.min(...nu.points.map((p) => p.py)));
        expect(nu.points.every((p) => p.py >= top && p.py <= bottom)).toBe(true);
        expect(nu.zero).toBeNull();
    });

    test('the tooltip names the week, the rank and the FBS games in the rating', () => {
        expect(pointTitle(ratingTrajectory(rowsOf(77))!.points[0])).toBe('After week 3: +0.26 Net Adj EPA/Play, #25 nationally, 1 FBS game');
        expect(pointTitle(ratingTrajectory(rowsOf(333))!.last)).toBe('After week 13: +0.33 Net Adj EPA/Play, #11 nationally, 11 FBS games');
    });

    test('fewer weeks: one rated week is a dot and says so; no rated week is no chart', () => {
        const one = ratingTrajectory([rowsOf(333)[0]])!;
        expect(one.points).toHaveLength(1);
        expect(trajectorySummary('Alabama', one)).toBe("Alabama's Net Adj EPA/Play is +0.42 (#14) after week 1, its only rated week so far.");
        expect(one.xTicks.map((x) => x.v)).toEqual([1, 2]);
        expect(ratingTrajectory([])).toBeNull();
        expect(ratingTrajectory([{ ...rowsOf(333)[0], adj_net: null }])).toBeNull();
    });

    test('a flat or negative season still spans the box, with the zero line when 0 is inside', () => {
        const flat = ratingTrajectory(rowsOf(333).map((r) => ({ ...r, adj_net: 0.2 })))!;
        expect(flat.yTicks.length).toBeGreaterThan(1);
        expect(new Set(flat.points.map((p) => p.py)).size).toBe(1);
        const mixed = ratingTrajectory(rowsOf(333).map((r, i) => ({ ...r, adj_net: i % 2 ? -0.15 : 0.12, net_rank: null })))!;
        expect(mixed.zero).not.toBeNull();
        expect(mixed.yTicks.map((y) => y.v)).toContain(0);
        expect(mixed.best).toBeNull();
        expect(trajectorySummary('X', mixed)).not.toContain('best rank');
    });

    test('every y tick prints as its own value (two decimals), with no empty band below or above the data', () => {
        const seasons = [rowsOf(333), rowsOf(61), rowsOf(194), rowsOf(77),
            rowsOf(333).map((r, i) => ({ ...r, adj_net: 0.15 + (i % 2) * 0.09 })), // a 0.09-wide season (the 2.5-step case)
            rowsOf(333).map((r, i) => ({ ...r, adj_net: -0.3 + i * 0.01 })), // lo exactly on a step (0.3 / 0.1 drift)
            rowsOf(333).map((r, i) => ({ ...r, adj_net: -0.02 - (i % 3) * 0.03 }))];
        for (const rows of seasons) {
            const t = ratingTrajectory(rows)!;
            for (const y of t.yTicks) expect(Number(fmtNet(y.v))).toBe(y.v);
            const vals = t.points.map((p) => p.adj_net);
            const step = t.yTicks[1].v - t.yTicks[0].v;
            // a quarter step to a step and a quarter of room under the lowest point (its rank label goes there)
            expect(Math.min(...vals) - t.yTicks[0].v).toBeGreaterThanOrEqual(step / 4 - 1e-9);
            expect(Math.min(...vals) - t.yTicks[0].v).toBeLessThan(step * 1.25);
            expect(t.yTicks.at(-1)!.v - Math.max(...vals)).toBeLessThan(step);
        }
    });

    test('a missing week breaks the line; a repeated week is drawn once', () => {
        const gap = ratingTrajectory(rowsOf(333).filter((r) => r.through_week !== 7))!;
        expect(gap.runs).toHaveLength(2);
        expect(gap.runs.map((r) => r.split(' ').length)).toEqual([6, 6]);
        expect(ratingTrajectory(rowsOf(333))!.runs).toHaveLength(1);
        const dup = ratingTrajectory([...rowsOf(333), { ...rowsOf(333)[12], adj_net: 0.3 }])!;
        expect(dup.points).toHaveLength(13);
        expect(dup.last.adj_net).toBe(0.3);
    });

    test('a rank label sits below a dip and above anything else, never into the x labels', () => {
        const t = ratingTrajectory(rowsOf(333))!;
        const at = (w: number) => t.points.find((p) => p.through_week === w)!;
        // week 5 is the peak; week 7 a dip off it; week 2 the season low, whose label still fits under it
        expect(at(5).ly).toBeLessThan(at(5).py);
        expect(at(7).ly).toBeGreaterThan(at(7).py);
        expect(at(2).ly).toBeGreaterThan(at(2).py);
        expect(t.points.every((p) => p.ly <= t.plotBottom + 2)).toBe(true);
    });

    test('rank labels thin to every other week once weeks get narrow (a long postseason run)', () => {
        expect(ratingTrajectory(rowsOf(333))!.rankEvery).toBe(1);
        const long = Array.from({ length: 17 }, (_, i) => ({ ...rowsOf(333)[0], through_week: i + 1 }));
        expect(ratingTrajectory(long)!.rankEvery).toBe(2);
    });
});

const reads: unknown[][] = [];
let answer: () => unknown = () => rowsOf(333);
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    retrieveTeamRatingsWeekly: async (...a: unknown[]) => { reads.push(a); return answer(); },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Alabama', name: 'Crimson Tide', abbreviation: 'ALA', color: '9e1b32', alternateColor: 'ffffff' }),
}));

describe('the RatingTrajectory panel', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });
    const render = async (rows: RatingWeek[]) => {
        const { default: Panel } = await import('../src/components/team/RatingTrajectory.astro');
        return container.renderToString(Panel, { props: { team: 'Alabama', rows } });
    };

    test('an SVG named by its title and described by the visible summary, a dot per week, rank labels behind a switch, every week in a table', async () => {
        const html = await render(rowsOf(333));
        expect(html).toContain('id="rating-trajectory"');
        expect(html).toMatch(/<svg viewBox="0 0 420 250" role="img" aria-labelledby="rating-trajectory-title" aria-describedby="rating-trajectory-summary"/);
        expect(html).toContain('<p class="mb-2" id="rating-trajectory-summary">Alabama&#39;s Net Adj EPA/Play is +0.33 (#11) after week 13');
        expect(html).not.toContain('<desc');
        expect([...html.matchAll(/<th scope="col"[^>]*>([^<]*)<\/th>/g)].map((m) => m[1])).toEqual(['After week', 'Games', 'Net', 'Net rank', 'Off', 'Off rank', 'Def', 'Def rank']);
        expect(html.match(/<circle /g)).toHaveLength(13);
        expect(html.match(/class="rank-label"/g)).toHaveLength(13);
        expect(html).toContain('id="rating-trajectory-rank"');
        expect(html).toContain('.rating-trajectory:has(#rating-trajectory-rank:checked) .rank-label { display: inline; }');
        expect(html).toContain('>After week</text>');
        const cells = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].slice(1).map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].trim()));
        expect(cells).toHaveLength(13);
        expect(cells[4]).toEqual(['5', '5', '+0.48', '#5', '+0.25', '#9', '-0.23', '#11']);
        expect(cells[12]).toEqual(['13', '11', '+0.33', '#11', '+0.17', '#13', '-0.16', '#16']);
    });

    test('one rated week: a dot and no line; a missing value is a dash; no rated week: nothing', async () => {
        const one = await render([{ ...rowsOf(77)[0], adj_off_epa: null, off_rank: null }]);
        expect(one.match(/<circle /g)).toHaveLength(1);
        expect(one).not.toContain('<polyline');
        expect(one).toMatch(/<td class="text-end numeral">—<\/td>\s*<td class="text-end numeral">—<\/td>/);
        expect(await render([])).not.toContain('rating-trajectory');
    });
});

describe('the team-season page', () => {
    let page: AstroContainer;
    beforeAll(async () => {
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    });
    const render = async (locals: object) => {
        const { default: Page } = await import('../src/pages/year/[year]/team/[id].astro');
        return page.renderToString(Page, { params: { year: '2026', id: '333' }, request: new Request('https://gameonpaper.com/year/2026/team/333'), locals: locals as App.Locals });
    };

    test('the flag is public: an anonymous viewer gets the panel, after the Profile radar; with the flag overridden off, none and no read', async () => {
        reads.length = 0;
        answer = () => rowsOf(333);
        const on = await render({});
        expect(reads).toEqual([[2026, '333', 'cfb']]);
        expect(on).toContain('id="rating-trajectory"');
        expect(on.indexOf('id="rating-trajectory"')).toBeGreaterThan(on.indexOf('id="radar"'));
        reads.length = 0;
        const off = await render({ flagOverrides: { 'cfb-rating-trajectory': false } });
        expect(reads).toEqual([]);
        expect(off).not.toContain('rating-trajectory');
    });

    test('no rows, or no rated row, for the team-season: no panel and no empty wrapper', async () => {
        answer = () => [];
        const none = await render({ preview: true });
        expect(none).not.toContain('rating-trajectory');
        answer = () => rowsOf(333).map((r) => ({ ...r, adj_net: null }));
        const unrated = await render({ preview: true });
        expect(unrated).not.toContain('rating-trajectory');
        expect(unrated.match(/<div class="container mb-3">/g)?.length).toBe(none.match(/<div class="container mb-3">/g)?.length);
        answer = () => rowsOf(333);
    });
});

// 'cfb-projected-schedule' is public, and its season read (stubbed empty here) keeps a render out of the cache, so it is turned off by override
const fakeAstro = (flag: boolean, more: Record<string, boolean> = {}) => ({
    params: { year: '2026', id: '333' }, locals: { flagOverrides: { 'cfb-rating-trajectory': flag, 'cfb-projected-schedule': false, 'game-set-filter': false, 'season-target-tree': false, ...more } } as any,
    url: new URL('https://gameonpaper.com/year/2026/team/333'), cache: { set: () => {} },
}) as any;

describe('loadSeasonTeam behind cfb-rating-trajectory', () => {
    test("on: one read for the team-season; off, or the NFL with only the college flag on: no read; the NFL's own flag (public since NM-0397): its own read", async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        reads.length = 0;
        answer = () => rowsOf(333);
        const on: any = await loadSeasonTeam(fakeAstro(true), 'cfb');
        expect(reads).toEqual([[2026, '333', 'cfb']]);
        expect(on.ratingWeeks).toHaveLength(13);
        reads.length = 0;
        const off: any = await loadSeasonTeam(fakeAstro(false), 'cfb');
        const nfl: any = await loadSeasonTeam(fakeAstro(true, { 'nfl-rating-trajectory': false }), 'nfl');
        expect(reads).toEqual([]);
        expect(off.ratingWeeks).toBeNull();
        expect(nfl.ratingWeeks).toBeNull();
        // 'nfl-rating-trajectory' is 'on': an anonymous NFL load reads the NFL's own rows, whatever the college flag says
        const nflPublic: any = await loadSeasonTeam(fakeAstro(false), 'nfl');
        expect(reads).toEqual([[2026, '333', 'nfl']]);
        expect(nflPublic.ratingWeeks).not.toBeNull();
    });

    test('a failed read is kept out of the cache; an empty one is not', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const run = async (value: unknown) => {
            answer = () => value;
            const sets: unknown[] = [];
            const headers = new Headers();
            const out: any = await loadSeasonTeam({ ...fakeAstro(true), cache: { set: (v: unknown) => { sets.push(v); } }, response: { headers } }, 'cfb');
            return { out, sets, noStore: headers.get('Cache-Control') === 'no-store' };
        };
        const failed = await run(null);
        expect(failed.out.ratingWeeks).toBeNull();
        expect(failed.sets).toContain(false);
        expect(failed.noStore).toBe(true);
        const empty = await run([]);
        expect(empty.out.ratingWeeks).toEqual([]);
        expect(empty.sets).not.toContain(false);
        expect(empty.noStore).toBe(false);
        answer = () => rowsOf(333);
    });
});
