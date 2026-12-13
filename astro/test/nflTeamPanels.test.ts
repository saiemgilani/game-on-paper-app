import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { nflRatingWeeks, pointTitle, ratingTrajectory, trajectorySummary, type RatingWeek } from '../src/utils/ratingTrajectory';
import { passDirectionTable, passDirectionFirstSeason, type PassPlay } from '../src/utils/passDirection';

// ACC-2026-0361 on the NFL team-season page: 'nfl-rating-trajectory' and 'nfl-pass-direction', on Kansas City's (ESPN 12)
// real 2025 rows (fixtures/README.md: ratings-weekly-nfl-2025-KC.json, pass-plays-nfl-2025-12-{off,def}.json.gz). The
// expected numbers were computed from the same files in Python, apart from this code (2026-12-12).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const weeks: RatingWeek[] = nflRatingWeeks(JSON.parse(readFileSync(new URL('./fixtures/ratings-weekly-nfl-2025-KC.json', import.meta.url), 'utf8')).data);
const plays = (side: 'off' | 'def'): PassPlay[] =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/pass-plays-nfl-2025-12-${side}.json.gz`, import.meta.url))).toString()).data;
const kc = { off: plays('off'), def: plays('def') };

describe('the NFL rows through the college code', () => {
    test("Kansas City 2025: 21 weeks, the summary in the college sentence, the tooltip in the NFL's words", () => {
        const t = ratingTrajectory(weeks)!;
        expect(t.points).toHaveLength(21);
        expect(trajectorySummary('Kansas City', t)).toBe("Kansas City's Net Adj EPA/Play is +0.01 (#19) after week 21, from -0.08 (#26) after week 1. Season high +0.15 after week 8; low -0.08 after week 2; best rank #3 after week 8.");
        expect(pointTitle(t.points[0], 'nfl')).toBe('After week 1: -0.08 Net Adj EPA/Play, #26 in the NFL, 1 game');
        expect(pointTitle(t.last, 'nfl')).toBe('After week 21: +0.01 Net Adj EPA/Play, #19 in the NFL, 17 games');
        // the college wording is unchanged
        expect(pointTitle(t.last)).toBe('After week 21: +0.01 Net Adj EPA/Play, #19 nationally, 17 FBS games');
    });

    test('passing direction: offense 581 of 584 charted, defense all 509; the depth and direction cells', () => {
        const off = passDirectionTable(kc.off), def = passDirectionTable(kc.def);
        expect([off.attempts, off.charted, def.attempts, def.charted]).toEqual([584, 581, 509, 509]);
        const row = (t: typeof off, key: string) => t.rows.find((r) => r.key === key)!;
        expect(row(off, 'all')).toMatchObject({ completions: 364, attempts: 581 });
        expect(row(off, 'all').epa_per_play).toBeCloseTo(0.126404, 5);
        expect(row(off, 'all').success_rate).toBeCloseTo(0.476764, 5);
        expect(row(off, 'deep')).toMatchObject({ completions: 40, attempts: 113 });
        expect(row(off, 'deep').epa_per_play).toBeCloseTo(0.266885, 5);
        expect(row(off, 'deep-left')).toMatchObject({ completions: 13, attempts: 39 });
        expect(row(def, 'deep')).toMatchObject({ completions: 38, attempts: 85 });
    });

    test('the first season with depth and direction: 2006 for the NFL, 2025 for college', () => {
        expect([passDirectionFirstSeason('nfl'), passDirectionFirstSeason('cfb')]).toEqual([2006, 2025]);
    });
});

const reads: unknown[][] = [];
// 'nfl-projected-schedule' (ACC-2026-0361 part 2): the team page's season-wide summaries read, and the season it renders
const summaryReqs: { team_id?: unknown; withGames?: boolean }[] = [];
const sched: { events: unknown[]; summaries: unknown[] } = { events: [], summaries: [] };
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (req: { team_id?: unknown; withGames?: boolean }) => { summaryReqs.push(req); return req.team_id ? [] : sched.summaries; },
    retrieveTeamSeasonInformation: async () => ({ team: null, events: sched.events }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    resolveEspnAthleteId: async () => null,
    retrieveTeamPassPlays: async (...a: unknown[]) => { reads.push(['pass', ...a]); return kc; },
    retrieveTeamRatingsWeekly: async (...a: unknown[]) => { reads.push(['ratings', ...a]); return weeks; },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Kansas City', name: 'Chiefs', abbreviation: 'KC', color: 'e31837', alternateColor: 'ffb612' }),
}));

describe('the panels with league="nfl"', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });

    test('Rating Trajectory: the NFL subtitle and switch, a dot per week, no FBS anywhere', async () => {
        const { default: Panel } = await import('../src/components/team/RatingTrajectory.astro');
        const html = await container.renderToString(Panel, { props: { team: 'Kansas City', rows: weeks, league: 'nfl' } });
        expect(html).toContain("accounting for quality of opponent; postseason games through the conference championships, the Super Bowl in no week) after each week's games");
        expect(html).toContain('Show league rank');
        expect(html).toContain("fit apart from the season Net Adj EPA/Play shown above, on a narrower scale, so the last week's value and rank can differ from it.");
        expect(html).toContain('Weeks past the regular season are the postseason: a team out of it keeps a point each week');
        expect(html).not.toContain('FBS');
        expect(html.match(/<circle /g)).toHaveLength(21);
        expect(html).toContain('title="Games in the rating so far"');
        // the subtitle is the panel's subtitle slot, ahead of the body
        expect(html.indexOf('the Super Bowl in no week')).toBeLessThan(html.indexOf('id="rating-trajectory-summary"'));
    });

    test("Rating Trajectory, college: the subtitle keeps its literal apostrophe and the switch its words", async () => {
        const { default: Panel } = await import('../src/components/team/RatingTrajectory.astro');
        const html = await container.renderToString(Panel, { props: { team: 'Kansas City', rows: weeks } });
        expect(html).toContain("FBS vs FBS games only) after each week's games, each point the season to date.</p>");
        expect(html).toContain('>Show national rank</label>');
        expect(html).toContain('title="FBS vs FBS games in the rating so far"');
    });

    test("Passing Direction: the NFL's 16-yard split and note; aDOT blank, since ESPN's NFL air yards are on completions only", async () => {
        const { default: Panel } = await import('../src/components/team/PassDirectionTable.astro');
        const render = (season: number) => container.renderToString(Panel, { props: { plays: kc, season, league: 'nfl' }, request: new Request(`https://gameonpaper.com/nfl/year/${season}/team/12`) });
        const html = await render(2025);
        expect(html).toContain('Short = under 16 air yards, throws behind the line included; Deep = 16+.');
        expect(html).toContain('All regular-season and postseason games.');
        expect(html).not.toContain('FCS');
        // the fixture's air yards sit on 361 of 364 completions and none of the 220 incompletions
        expect(kc.off.filter((p) => p.completion !== true && p.air_yards != null)).toEqual([]);
        expect(html).toContain("No aDOT (average depth of target): ESPN&#39;s NFL play-by-play carries air yards on completions only.");
        expect(html).not.toContain('>aDOT</abbr>');
        const cells = [...html.matchAll(/<tr data-side="off"[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]*>/g, '').trim()));
        expect(cells[0]).toEqual(['All', '364/581', '100.0%', '0.13', '47.7%']);
        expect(cells[5]).toEqual(['Deep', '40/113', '19.4%', '0.27', '35.4%']);
        // a 2006 side charting under the floor says so: half the attempts with no depth or direction
        const half = { off: kc.off.map((p, i) => (i % 2 ? { ...p, pass_direction: null, pass_depth: null } : p)), def: kc.def };
        const thin = await container.renderToString(Panel, { props: { plays: half, season: 2006, league: 'nfl' }, request: new Request('https://gameonpaper.com/nfl/year/2006/team/12') });
        expect(thin).toContain('Some 2006 games&#39; play text carries no depth or direction.');
    });
});

describe('the NFL team-season page', () => {
    let page: AstroContainer;
    beforeAll(async () => {
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    });
    const render = async (locals: object, year = '2025') => {
        const { default: Page } = await import('../src/pages/nfl/year/[year]/team/[id].astro');
        return page.renderToString(Page, { params: { year, id: '12' }, request: new Request(`https://gameonpaper.com/nfl/year/${year}/team/12`), locals: { league: 'nfl', ...locals } as App.Locals });
    };

    test("an anonymous viewer gets the Rating Trajectory (public, NM-0397) and its one read, not Passing Direction; a preview viewer gets both, each under its own data-flag", async () => {
        reads.length = 0;
        const pub = await render({});
        expect(reads).toEqual([['ratings', 2025, '12', 'nfl']]);
        expect(pub).toContain('<div class="container mb-3" data-flag="nfl-rating-trajectory">');
        expect(pub).toContain('Show league rank');
        expect(pub).not.toContain('pass-direction');
        // overridden off, the page makes no read and shows no panel (the flag's roll-back)
        reads.length = 0;
        const off = await render({ flagOverrides: { 'nfl-rating-trajectory': false } });
        expect(reads).toEqual([]);
        expect(off).not.toContain('rating-trajectory');
        reads.length = 0;
        const pv = await render({ preview: true });
        expect(reads.toSorted()).toEqual([['pass', 2025, '12', 'nfl'], ['ratings', 2025, '12', 'nfl']]);
        expect(pv).toContain('<div class="container mb-3" data-flag="nfl-rating-trajectory">');
        expect(pv).toContain('<div class="container mb-3" data-flag="nfl-pass-direction">');
        expect(pv).toContain('Show league rank');
        expect(pv).toContain('Deep = 16+.');
    });

    test('2005 reads no pass plays (no charted season) but still the ratings; one flag on alone reads only its own', async () => {
        reads.length = 0;
        await render({ preview: true }, '2005');
        expect(reads).toEqual([['ratings', 2005, '12', 'nfl']]);
        reads.length = 0;
        await render({ flagOverrides: { 'nfl-pass-direction': true, 'nfl-rating-trajectory': false } });
        expect(reads).toEqual([['pass', 2025, '12', 'nfl']]);
    });

    test("'nfl-projected-schedule': on, the Schedule panel under its data-flag from a summaries read with valid_games; off, neither", async () => {
        const fx = JSON.parse(readFileSync(new URL('./fixtures/projected-schedule-nfl-2026.json', import.meta.url), 'utf8'));
        Object.assign(sched, { events: fx.events['12'], summaries: fx.summaries });
        try {
            summaryReqs.length = 0;
            const off = await render({}, '2026');
            expect(off).not.toContain('projected-schedule');
            expect(summaryReqs.some((r) => r.withGames)).toBe(false);
            const on = await render({ flagOverrides: { 'nfl-projected-schedule': true } }, '2026');
            expect(on).toContain('<div class="container mb-3" data-flag="nfl-projected-schedule">');
            // by the real clock: "is 9-3 with ..." while the 2026 season runs, "finished ..." after it
            // the fixture's finals are KC's 12 games before 2026-12-12, so the record is 9-3 by any later clock
            expect(on).toMatch(/id="projected-schedule-summary">Kansas City (is|finished) 9-3(?!\d)/);
            expect(on).not.toContain('Proj. score');
            expect(summaryReqs.some((r) => r.team_id == null && r.withGames === true)).toBe(true);
            // the page's cache: the NFL panel reads no splits, so with ratings present it never takes college's
            // one-hour "failed read" retry (PROJ_RETRY_TTL_S)
            const cacheCalls = async (year: string) => {
                const calls: unknown[] = [];
                const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
                await loadSeasonTeam({
                    params: { year, id: '12' }, url: new URL(`https://gameonpaper.com/nfl/year/${year}/team/12`),
                    // the two public flags that read the season splits off, so the only splits read would be this panel's
                    locals: { league: 'nfl', flagOverrides: { 'nfl-projected-schedule': true, 'game-set-filter': false, 'season-target-tree': false } } as any,
                    cache: { set: (v: unknown) => calls.push(v) }, response: { headers: new Headers() },
                } as any, 'nfl');
                return calls;
            };
            const { PROJ_RETRY_TTL_S } = await import('../src/utils/projectedSchedule');
            const calls = await cacheCalls('2026');
            expect(calls).not.toContainEqual(expect.objectContaining({ maxAge: PROJ_RETRY_TTL_S }));
            // with games left to play (the real clock, before 2027-01-11): until a few hours after the next kickoff
            if (fx.events['12'].some((g: any) => Date.parse(g.start_date) > Date.now())) expect(calls).toEqual([expect.objectContaining({ tags: ['season'] })]);
            // KC with no rating while the other 31 have one (week 1, before its game): no panel, and the page retries
            // within the hour rather than keeping that for 3 days
            const all = sched.summaries;
            sched.summaries = all.filter((r: any) => r.team_id !== 12);
            try {
                expect(await cacheCalls('2026')).toContainEqual(expect.objectContaining({ maxAge: PROJ_RETRY_TTL_S }));
            } finally {
                sched.summaries = all;
            }
            // the NFL pregame projection off: no panel, whatever this flag says
            expect(await render({ flagOverrides: { 'nfl-projected-schedule': true, 'nfl-pregame-projection': false } }, '2026')).not.toContain('projected-schedule');
        } finally {
            Object.assign(sched, { events: [], summaries: [] });
        }
    });
});
