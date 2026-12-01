import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { pointTitle, ratingTrajectory, trajectorySummary, type RatingWeek } from '../src/utils/ratingTrajectory';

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
        expect(bama.points[0].px).toBe(bama.plotLeft);
        expect(bama.last.px).toBe(bama.plotRight);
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

    test('an SVG with a title and the summary as its description, a dot per week, rank labels behind a switch, every week in a table', async () => {
        const html = await render(rowsOf(333));
        expect(html).toContain('id="rating-trajectory"');
        expect(html).toMatch(/<svg viewBox="0 0 480 260" role="img" aria-labelledby="rating-trajectory-title rating-trajectory-desc"/);
        expect(html).toContain("<desc id=\"rating-trajectory-desc\">Alabama&#39;s Net Adj EPA/Play is +0.33 (#11) after week 13");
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

    test('one rated week: a dot and no line; no rated week: nothing', async () => {
        const one = await render([rowsOf(77)[0]]);
        expect(one.match(/<circle /g)).toHaveLength(1);
        expect(one).not.toContain('<polyline');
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

    test('a preview viewer gets the panel above the schedule panels; a public viewer gets none and makes no read', async () => {
        reads.length = 0;
        answer = () => rowsOf(333);
        const on = await render({ preview: true });
        expect(reads).toEqual([[2026, '333', 'cfb']]);
        expect(on).toContain('id="rating-trajectory"');
        expect(on.indexOf('id="rating-trajectory"')).toBeGreaterThan(on.indexOf('id="radar"'));
        reads.length = 0;
        const off = await render({});
        expect(reads).toEqual([]);
        expect(off).not.toContain('rating-trajectory');
    });

    test('no rows for the team-season: no panel', async () => {
        answer = () => [];
        expect(await render({ preview: true })).not.toContain('rating-trajectory');
        answer = () => rowsOf(333);
    });
});

const fakeAstro = (flag: boolean) => ({
    params: { year: '2026', id: '333' }, locals: { flagOverrides: { 'cfb-rating-trajectory': flag } } as any,
    url: new URL('https://gameonpaper.com/year/2026/team/333'), cache: { set: () => {} },
}) as any;

describe('loadSeasonTeam behind cfb-rating-trajectory', () => {
    test('on: one read for the team-season; off or the NFL: no read', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        reads.length = 0;
        answer = () => rowsOf(333);
        const on: any = await loadSeasonTeam(fakeAstro(true), 'cfb');
        expect(reads).toEqual([[2026, '333', 'cfb']]);
        expect(on.ratingWeeks).toHaveLength(13);
        reads.length = 0;
        const off: any = await loadSeasonTeam(fakeAstro(false), 'cfb');
        const nfl: any = await loadSeasonTeam(fakeAstro(true), 'nfl');
        expect(reads).toEqual([]);
        expect(off.ratingWeeks).toBeNull();
        expect(nfl.ratingWeeks).toBeNull();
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
