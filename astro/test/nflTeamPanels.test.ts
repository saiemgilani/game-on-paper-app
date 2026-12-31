import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { nflRatingWeeks, pointTitle, ratingTrajectory, trajectorySummary, type RatingWeek } from '../src/utils/ratingTrajectory';
import { passDirectionTable, passDirectionFirstSeason, withTargetAirYards, type PassPlay, type TargetAirYards, type TeamPassPlays } from '../src/utils/passDirection';
import { withoutRoot } from './helpers/astroRoot';

// ACC-2026-0361 on the NFL team-season page: 'nfl-rating-trajectory' and 'nfl-pass-direction', on Kansas City's (ESPN 12)
// real 2025 rows (fixtures/README.md: ratings-weekly-nfl-2025-KC.json, pass-plays-nfl-2025-12-{off,def}.json.gz). The
// expected numbers were computed from the same files in Python, apart from this code (2026-12-12).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const weeks: RatingWeek[] = nflRatingWeeks(JSON.parse(readFileSync(new URL('./fixtures/ratings-weekly-nfl-2025-KC.json', import.meta.url), 'utf8')).data);
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString()).data;
const plays = (side: 'off' | 'def'): PassPlay[] => gz(`pass-plays-nfl-2025-12-${side}`);
const kc = { off: plays('off'), def: plays('def') };
// 'nfl-target-depth': the same plays with the two columns they are matched on, and nflverse's air yards for them
const withIds = (side: 'off' | 'def'): PassPlay[] => gz(`pass-plays-nfl-2025-12-ids-${side}`);
const targets = (side: 'off' | 'def'): TargetAirYards[] => gz(`target-air-yards-nfl-2025-KC-${side}`);
const kcDepth: TeamPassPlays = { off: withTargetAirYards(withIds('off'), targets('off'))!, def: withTargetAirYards(withIds('def'), targets('def'))!, targetAir: true };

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

    test('target depth: nflverse air yards on every charted attempt, and the mean of each depth and direction', () => {
        const off = passDirectionTable(kcDepth.off), def = passDirectionTable(kcDepth.def);
        expect([off.charted, off.withAir, def.charted, def.withAir]).toEqual([581, 581, 509, 509]);
        const adot = (t: typeof off) => Object.fromEntries(t.rows.map((r) => [r.key, Number(r.adot!.toFixed(4))]));
        expect(adot(off)).toEqual({ all: 7.8021, short: 3.0427, 'short-left': 1.9442, 'short-middle': 4.6329, 'short-right': 3.5156, deep: 27.5133, 'deep-left': 27.1026, 'deep-middle': 33.381, 'deep-right': 25.4906 });
        expect(adot(def)).toEqual({ all: 6.7348, short: 3.2099, 'short-left': 2.5902, 'short-middle': 5.4151, 'short-right': 3.1915, deep: 24.3176, 'deep-left': 25.2273, 'deep-middle': 21.6364, 'deep-right': 23.9667 });
        // nothing but aDOT moves: the other columns are the same plays'
        const rest = (t: typeof off) => t.rows.map(({ adot: _, ...r }) => r);
        expect(rest(off)).toEqual(rest(passDirectionTable(kc.off)));
        expect(rest(def)).toEqual(rest(passDirectionTable(kc.def)));
    });

    test("target depth: an attempt with no nflverse play has no air yards, never ESPN's; rows that all fail to match are null, an empty side is not", () => {
        // nflverse behind by Kansas City's last game: its attempts keep their other columns and lose air yards
        const last = targets('off').at(-1)!.game_id;
        const behind = withTargetAirYards(withIds('off'), targets('off').filter((t) => t.game_id !== last))!;
        const lost = behind.filter((p) => p.nflverse_game_id === last);
        expect(lost.length).toBeGreaterThan(0);
        expect(lost.every((p) => p.air_yards === null)).toBe(true);
        expect(withIds('off').some((p) => p.nflverse_game_id === last && p.air_yards != null)).toBe(true);
        expect(behind.filter((p) => p.nflverse_game_id !== last).every((p) => p.air_yards !== null || p.pass_depth == null)).toBe(true);
        // week 1 with nflverse behind, then a season not started: nothing failed, so the page stays cacheable
        expect(withTargetAirYards(withIds('off'), [])!.every((p) => p.air_yards === null)).toBe(true);
        expect(withTargetAirYards([], [])).toEqual([]);
        expect(withTargetAirYards([], targets('off'))).toEqual([]);
        // plays read without the id columns match nothing
        expect(withTargetAirYards(kc.off, targets('off'))).toBeNull();
        // ids as text (a String column) match the same
        expect(withTargetAirYards(withIds('off').map((p) => ({ ...p, id: String(p.id) })), targets('off'))!.map((p) => p.air_yards)).toEqual(kcDepth.off.map((p) => p.air_yards));
    });

    test('the first season with depth and direction: 2006 for the NFL, 2025 for college', () => {
        expect([passDirectionFirstSeason('nfl'), passDirectionFirstSeason('cfb')]).toEqual([2006, 2025]);
    });
});

const reads: unknown[][] = [];
// what the page's pass-play read answers when it asks for target depth
const depth: { answer: TeamPassPlays } = { answer: kcDepth };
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
    retrieveTeamPassPlays: async (...a: unknown[]) => { reads.push(['pass', ...a]); return a[3] ? depth.answer : kc; },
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

    test("'nfl-target-depth': the aDOT column on both sides, its own caption, and how many it covers only while nflverse is behind", async () => {
        const { default: Panel } = await import('../src/components/team/PassDirectionTable.astro');
        const render = (p: TeamPassPlays) => container.renderToString(Panel, { props: { plays: p, season: 2025, league: 'nfl' }, request: new Request('https://gameonpaper.com/nfl/year/2025/team/12') });
        const html = await render(kcDepth);
        expect(html).toMatch(/<table[^>]*data-flag="nfl-target-depth"/);
        expect(html).toContain('<abbr title="Average depth of target">Target depth</abbr>');
        expect(html).toContain('Target depth = how far downfield the average throw went, in air yards, from nflverse.');
        expect(html).not.toContain('No aDOT');
        expect(html).not.toContain('Target depth covers');
        const cells = (side: string) => [...html.matchAll(new RegExp(`<tr data-side="${side}"[^>]*>([\\s\\S]*?)</tr>`, 'g'))].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]*>/g, '').trim()));
        expect(cells('off')[0]).toEqual(['All', '364/581', '100.0%', '0.13', '47.7%', '7.8']);
        expect(cells('off')[5]).toEqual(['Deep', '40/113', '19.4%', '0.27', '35.4%', '27.5']);
        expect(cells('def').map((r) => r[5])).toEqual(['6.7', '3.2', '2.6', '5.4', '3.2', '24.3', '25.2', '21.6', '24.0']);
        const last = targets('off').at(-1)!.game_id;
        const behind = withTargetAirYards(withIds('off'), targets('off').filter((t) => t.game_id !== last))!;
        const n = passDirectionTable(behind).withAir;
        expect(n).toBeLessThan(581 * 0.98);
        expect((await render({ ...kcDepth, off: behind })).match(/Target depth covers \d+ of them\./g)).toEqual([`Target depth covers ${n} of them.`]);
        const none = await render({ off: withTargetAirYards(withIds('off'), [])!, def: withTargetAirYards(withIds('def'), [])!, targetAir: true });
        expect(none.match(/Target depth covers \d+ of them\./g)).toEqual(['Target depth covers 0 of them.', 'Target depth covers 0 of them.']);
        expect(withoutRoot(none)).not.toMatch(/NaN|null|undefined/);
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

    test("an anonymous viewer gets the Rating Trajectory and Passing Direction (both public), each under its own data-flag with its one read", async () => {
        reads.length = 0;
        const pub = await render({});
        expect(reads.toSorted()).toEqual([['pass', 2025, '12', 'nfl'], ['ratings', 2025, '12', 'nfl']]);
        expect(pub).toContain('<div class="container mb-3" data-flag="nfl-rating-trajectory">');
        expect(pub).toContain('<div class="container mb-3" data-flag="nfl-pass-direction">');
        expect(pub).toContain('Show league rank');
        expect(pub).toContain('Deep = 16+.');
        // overridden off, the page makes no read and shows no panel (the flag's roll-back)
        reads.length = 0;
        const off = await render({ flagOverrides: { 'nfl-rating-trajectory': false, 'nfl-pass-direction': false } });
        expect(reads).toEqual([]);
        expect(off).not.toContain('rating-trajectory');
        expect(off).not.toContain('pass-direction');
    });

    test('2005 reads no pass plays (no charted season) but still the ratings; one flag on alone reads only its own', async () => {
        reads.length = 0;
        await render({ preview: true }, '2005');
        expect(reads).toEqual([['ratings', 2005, '12', 'nfl']]);
        reads.length = 0;
        await render({ flagOverrides: { 'nfl-pass-direction': true, 'nfl-rating-trajectory': false } });
        expect(reads).toEqual([['pass', 2025, '12', 'nfl']]);
    });

    test("'nfl-target-depth': on, the read asks for it and the panel has aDOT; never without the panel's own flag; an answer without it keeps the page out of the cache", async () => {
        reads.length = 0;
        const on = await render({ flagOverrides: { 'nfl-target-depth': true, 'nfl-rating-trajectory': false } });
        expect(reads).toEqual([['pass', 2025, '12', 'nfl', true]]);
        expect(on).toContain('data-flag="nfl-target-depth"');
        reads.length = 0;
        const alone = await render({ flagOverrides: { 'nfl-target-depth': true, 'nfl-pass-direction': false, 'nfl-rating-trajectory': false } });
        expect(reads).toEqual([]);
        expect(alone).not.toContain('nfl-target-depth');
        // the public flags whose reads fail in this file's mocks are off, so this read alone decides
        const cacheControl = async (flagOverrides: object) => {
            const headers = new Headers();
            const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
            await loadSeasonTeam({
                params: { year: '2025', id: '12' }, url: new URL('https://gameonpaper.com/nfl/year/2025/team/12'),
                locals: { league: 'nfl', flagOverrides: { 'game-set-filter': false, 'season-target-tree': false, ...flagOverrides } } as any, cache: { set: () => {} }, response: { headers },
            } as any, 'nfl');
            return headers.get('Cache-Control');
        };
        expect(await cacheControl({ 'nfl-target-depth': true })).not.toBe('no-store');
        depth.answer = kc;
        try {
            expect(await cacheControl({ 'nfl-target-depth': true })).toBe('no-store');
            const failed = await render({ flagOverrides: { 'nfl-target-depth': true } });
            expect(failed).toContain('No aDOT (average depth of target)');
            expect(failed).not.toContain('nfl-target-depth');
            // a season with no plays yet is an answer: no panel, and the page is kept
            depth.answer = { off: [], def: [], targetAir: true };
            expect(await cacheControl({ 'nfl-target-depth': true })).not.toBe('no-store');
            expect(await render({ flagOverrides: { 'nfl-target-depth': true } })).not.toContain('id="pass-direction"');
        } finally { depth.answer = kcDepth; }
        expect(await cacheControl({})).not.toBe('no-store');
    });

    test("'nfl-projected-schedule': on, the Schedule panel under its data-flag from a summaries read with valid_games; off, neither", async () => {
        const fx = JSON.parse(readFileSync(new URL('./fixtures/projected-schedule-nfl-2026.json', import.meta.url), 'utf8'));
        Object.assign(sched, { events: fx.events['12'], summaries: fx.summaries });
        try {
            summaryReqs.length = 0;
            const off = await render({ flagOverrides: { 'nfl-projected-schedule': false } }, '2026');
            expect(off).not.toContain('projected-schedule');
            expect(summaryReqs.some((r) => r.withGames)).toBe(false);
            // public: an anonymous viewer has it
            const on = await render({}, '2026');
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
