import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test, vi } from 'vitest';
import { collegeRegularReport, seasonContext } from '../scripts/lib/basketball-season-report.mjs';
import { assetState, coachAction, coachPublication, coachReport, compareSettlements, deploymentTimestamp, finalSchedulePath, predictionReport, predictionReview, readCollegeMetadata, readSchedule, trackedSeason } from '../scripts/lib/product-qualification.mjs';
import { coachCoverage } from '../scripts/lib/coach-coverage.mjs';
import { collegeHolds } from '../scripts/lib/college-holds.mjs';
import { gamebookIndex, gamebookReview } from '../scripts/lib/gamebook-review.mjs';
import schoolBooks from './fixtures/college-gamebooks.json';
import capturedFinals from './fixtures/college-neutral-finals.json';
import endMarkers from './fixtures/settlement-end-markers.json';
import { collegeWindow, collegeWindows, finalRequests, readCollegeWindow, readFinal, reviewFinal } from '../scripts/lib/settlement-review.mjs';
import { predictionKey } from '../src/utils/predictionScores';

test('Towson beat Stony Brook 69–57 twice in 2026. Only the March game matches the school book', () => {
    const { schedule } = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/best-games-mbb-2026.json.gz', import.meta.url))).toString());
    const march = schoolBooks.find(book => book.gameId === '401812096')!;
    for (const [id, outcome] of [[401812096, 'agreed'], [401812064, 'conflicting']] as const) {
        const game = schedule.find((g: { id: number }) => g.id === id);
        const competitors = ['home', 'away'].map(side => ({
            team: { id: String(game[side + '_id']) }, score: String(game[side + '_score']),
        }));
        expect(competitors.map(c => c.score).sort()).toEqual(['57', '69']);
        // Simulate assigning the March publication to February's ESPN ID.
        const books = gamebookIndex([{ ...march, gameId: String(id) }], new Set(['mbb']));
        expect(gamebookReview(books, 'mbb', String(id), competitors, game.game_date)).toBe(outcome);
    }
});

// Inputs from fixtures/pregame-projection.json.gz, mbb.2027.401909524.
// The capture predates kickoff. Score and time mutations exercise guards only.
const row = {
    league: 'mbb', season: 2027, v: 1, gameId: '401909524', seasonType: 2, week: null,
    kickoff: '2026-11-12T00:00:00Z', at: Date.parse('2026-11-08T00:00:00Z'),
    pHome: 0.7590900083190818, margin: 7.891623945559637,
};
const key = { name: predictionKey(row.league, row.season, row.gameId), metadata: row };
const report = (keys: unknown) => predictionReport(keys, row.league, row.season);

describe('read-only qualification', () => {
    test('only unambiguous UTC deployment instants can anchor the season', () => {
        const now = new Date('2026-12-25T08:17:50.000Z');
        for (const stamp of ['2026-12-25T08:02:47Z', '2026-12-25T08:02:47.0+00:00', '2026-12-25T08:02:47.000Z']) {
            expect(deploymentTimestamp(stamp, now)?.toISOString()).toBe('2026-12-25T08:02:47.000Z');
        }
        for (const stamp of [undefined, '2026-08-20', '2026-08-20T00:00:00', '2026-02-29T02:00:00Z',
            '2026-12-25T08:17:51Z', '2026-08-20T00:00:00-04:00', '2026-13-01T02:00:00Z']) {
            expect(deploymentTimestamp(stamp, now)).toBeNull();
        }
    });

    test('the deployment controls the football season and basketball follows the tracker calendar', () => {
        const build = new Date('2027-08-19');
        const now = new Date('2027-09-01');
        expect(trackedSeason('nfl', now, build)).toBe(2026);
        expect(trackedSeason('cfb', now, new Date('2027-08-20'))).toBe(2027);
        expect(trackedSeason('wnba', new Date('2026-12-23'), build)).toBe(2027);
        expect(trackedSeason('wnba', new Date('2028-01-01'), build)).toBe(2028);
        for (const league of ['nba', 'mbb', 'wbb']) expect(trackedSeason(league, now, build)).toBe(2028);
    });

    test('an empty first season is distinct from missing or malformed metadata', () => {
        expect(report([])).toMatchObject({ scored: 0, brier: null });
        for (const bad of [null, [{}], [key, key], [{ ...key, name: 'other' }]]) {
            expect(() => report(bad)).toThrow();
        }
        for (const edit of [{ league: 'wbb' }, { season: 2026 }, { pHome: 1.02 }, { margin: NaN },
            { kickoff: 'bad' }, { final: { home: 1, away: 0, at: null } }]) {
            expect(() => report([{ ...key, metadata: { ...row, ...edit } }])).toThrow();
        }
    });

    test('pending and corrected starts never join the settled sample or leak game identifiers', () => {
        expect(report([key])).toMatchObject({ pending: 1, scored: 0, brier: null });
        const final = { home: 1, away: 0, at: Date.parse(row.kickoff) + 1 };
        const settled = { ...row, final, seasonType: 3 };
        const result = report([{ ...key, metadata: settled }]);
        expect(result).toMatchObject({ scored: 1, postseason: { scored: 1, brier: (1 - row.pHome) ** 2 } });
        expect(result.calibration.reduce((n: number, bin: { n: number }) => n + bin.n, 0)).toBe(1);
        expect(JSON.stringify(result)).not.toContain(row.gameId);
        const late = { ...settled, at: Date.parse(row.kickoff) };
        expect(report([{ ...key, metadata: late }])).toMatchObject({ excluded: 1, scored: 0, postseason: { excluded: 1, scored: 0 } });
    });

    test('the postseason subset excludes the regular season and preseason only contributes to the tracker', () => {
        const rows = [1, 2, 3].map(seasonType => {
            const gameId = String(401909524 + seasonType);
            const final = { home: seasonType === 3 ? 1 : 0, away: 0, at: Date.parse(row.kickoff) + 1 };
            return { name: predictionKey(row.league, row.season, gameId), metadata: { ...row, gameId, seasonType, final } };
        });
        expect(report(rows)).toMatchObject({ records: 3, preseason: 1, scored: 2, decided: 1, state: 'observed',
            tracker: { scored: 3, decided: 1, brier: (2 * (row.pHome - 0.5) ** 2 + (1 - row.pHome) ** 2) / 3 },
            postseason: { scored: 1, brier: (1 - row.pHome) ** 2 } });
        expect(report(rows.slice(0, 1))).toMatchObject({ state: 'missing', scored: 0, tracker: { scored: 1 } });
    });

    test('an impossible settlement clock blocks qualification without changing the tracker score', () => {
        const metadata = { ...row, final: { home: 1, away: 0, at: row.at } };
        expect(report([{ ...key, metadata }])).toMatchObject({ state: 'unavailable', clockAnomalies: 1,
            scored: 1, tracker: { scored: 1, brier: (1 - row.pHome) ** 2 } });
    });

    test('absent shell assets are distinct from blocked reads and line endings', () => {
        expect(assetState(404, 'a', null)).toBe('missing');
        expect(assetState(403, 'a', null)).toBe('unavailable');
        expect(assetState(200, 'a', 'b')).toBe('mismatch');
        expect(assetState(200, 'a\r\n', 'a\n')).toBe('match');
    });

    test('counts distinct coached teams with games independently of rows', async () => {
        // SDV wbb.coach_seasons, 2026. Duplicate and zero-game mutations exercise the counter.
        const coach = { season: 2026, team_id: 2, coach_id: 45832, coach: 'Larry Vickers', games: 32 };
        const check = await collegeRegularReport('wbb', 2026, 2027, {}, async (path: string) => {
            const data = path.startsWith('wbb/coach_seasons?') ? [coach, coach, { ...coach, team_id: 5, games: 0 }] : [];
            return { status: 200, body: { data, next: null, count: data.length } };
        });
        expect(check.sources).toMatchObject({ coach_seasons: { rows: 3, teamsWithGames: 1 } });
    });

    test('a college-only check requests all three controls and blocks missing provenance', async () => {
        const tables: string[] = [];
        const check = await collegeRegularReport('wbb', 2027, 2027, {}, async (path: string) => {
            tables.push(path.split('?')[0]);
            return { status: 200, body: { data: [], next: null, count: 0 } };
        });
        expect(tables).toEqual(['wbb/schedule', 'wbb/ncaa_rapm', 'wbb/coach_seasons']);
        expect(check.sources).toMatchObject({ schedule_type_2: { rows: 0 }, ncaa_rapm: { rows: 0 }, coach_seasons: { rows: 0, teamsWithGames: 0 } });
        expect(check.regular).toMatchObject({ coach_seasons: 'waiting', ncaa_rapm: 'waiting' });
        expect(check.incomplete).toBe(true);
        expect(coachReport(check).state).toBe('unavailable');
    });

    test('only a successful metadata read can supply college ingestion timestamps', async () => {
        const datasets = { 'mbb.ncaa_rapm': '2026-12-22T15:05:10.044768+00:00' };
        const read = (status: number) => readCollegeMetadata(async (path: string) => {
            expect(path).toBe('meta');
            return { status, body: { datasets } };
        });
        expect(await read(200)).toEqual(datasets);
        for (const status of [206, 400, 404, 503]) expect(await read(status)).toBeNull();
    });

    test('college controls distinguish verified gaps from missing evidence', () => {
        const regular = { ncaa_rapm: 'present', coach_seasons: 'missing' };
        const ingestedAt = '2026-12-22T00:00:00Z';
        const sources = { schedule_type_2: { rows: 1, ingestedAt }, coach_seasons: { rows: 0, ingestedAt },
            ncaa_rapm: { rows: 4605, ingestedAt } };
        const current = { league: 'wbb', season: 2027, control: false, regular, sources, incomplete: false };
        expect(coachReport(current)).toMatchObject({ state: 'missing', coaches: { rows: 0 }, rapm: { rows: 4605 } });
        expect(coachReport({ ...current, incomplete: true }).state).toBe('unavailable');
    });
});

// Observations from the December 23 read-only schedule and series probes.
// The earlier season must stay healthy even before the first current final.
test('NBA and college cadence needs a complete prior season and valid sources', () => {
    const prior = { league: 'nba', season: 2026, control: true, incomplete: false, postseason: { state: 'present', completed: 85 } };
    const current = { league: 'nba', season: 2027, control: false, incomplete: false, postseason: { state: 'waiting', completed: 0, scheduled: 0 } };
    expect(seasonContext(current, prior)).toEqual({ postseason: 'verify-schedule', controlSeason: 2026 });
    expect(seasonContext(current, { ...prior, incomplete: true }).postseason).toBe('verify-sources');
    expect(seasonContext(current, { ...prior, season: 2025 }).postseason).toBe('verify-sources');
    expect(seasonContext({ ...current, postseason: { state: 'missing', completed: 1 } }, prior).postseason).toBe('investigate');
    const college = { ...current, league: 'wbb', regular: { coach_seasons: 'missing', firstCompleted: '2026-11-01' },
        postseason: { ...current.postseason, scheduled: 75 } };
    const control = { ...prior, league: 'wbb', regular: { coach_seasons: 'present' }, postseason: { state: 'present', completed: 67 } };
    expect(seasonContext(college, control)).toMatchObject({ postseason: 'await-first-final',
        coaches: 'verify-season-build', lastCoachSeason: 2026, producerCoverage: 'unverified' });
    expect(seasonContext({ ...college, regular: { coach_seasons: 'waiting', firstCompleted: null } }, control))
        .toMatchObject({ coaches: 'await-regular-season' });
    expect(seasonContext(college, { ...control, sources: { coach_seasons: { rows: 1 } } }))
        .toMatchObject({ coaches: 'verify-season-build', producerCoverage: 'unverified' });
    expect(seasonContext(college, { ...control, league: 'mbb' })).toMatchObject({ coaches: 'verify-sources' });
    expect(seasonContext({ ...college, postseason: control.postseason }, control)).toMatchObject({ coaches: 'verify-season-build' });
});

test('missing schedule data cannot establish a shortfall or calibration', () => {
    const score = report([{ ...key, metadata: { ...row, final: { home: 75, away: 67, at: Date.parse(row.kickoff) + 7200000 } } }]);
    expect(score.regular.scored).toBe(1);
    for (const review of [score.calibrationReview.regular, score.calibrationReview.postseason]) {
        expect(review).toMatchObject({ verified: null, shortfall: null, bins: [], schedule: null, state: 'investigate' });
    }
});

describe('independent final inventory', () => {
    // SDV mbb.schedule, Dec 24. Only the settlement timestamp is a test control.
    const game = { season: 2027, id: 401909524, season_type: 2, status_type_completed: true, status_type_name: 'STATUS_FINAL', home_score: 84, away_score: 70, home_id: 130, away_id: 269 };
    const settled = { ...key, metadata: { ...row, home: { id: '130' }, away: { id: '269' }, final: { home: 84, away: 70, at: Date.parse(row.kickoff) + 7200000 } } };
    const schedule = (data: unknown[]) => ({ status: 200, body: { count: data.length, data, next: null } });
    const check = (response: { status: number; body?: unknown }) => predictionReport([settled], 'mbb', 2027, response);
    // ESPN's public competition header for the same captured MBB final.
    const header = {
        id: row.gameId, season: { year: 2027, type: 2 },
        competitions: [{
            id: row.gameId, date: '2026-11-12T00:00Z', status: { type: { name: 'STATUS_FINAL', completed: true } },
            competitors: [{ homeAway: 'away', team: { id: '269' }, score: '70' },
                { homeAway: 'home', team: { id: '130' }, score: '84' }],
        }],
    };
    const stamped = { ...schedule([game]), ingestedAt: '2026-12-24T15:03:19.000Z' };
    const verify = (page = stamped, event: unknown = header, next = page, record = settled, again: unknown = [record]) =>
        compareSettlements([record], 'mbb', 2027, page, async () => next,
            [{ input: 1, gameId: row.gameId, header: event }], async () => again);

    test('advisory counts and intervals use the same matched sample', () => {
        const review = check(stamped).calibrationReview;
        expect(review.regular).toMatchObject({ decisions: 1, verified: 1, shortfall: 249, state: 'collect' });
        expect(review.regular.bins[0].interval[0]).toBeCloseTo(0.20655, 4);
        expect(review.regular.bins[0].interval[1]).toBeCloseTo(1);
        expect(review.postseason).toMatchObject({ verified: 0, shortfall: 20, weightedAbsoluteGap: null });
        const contrary = { ...settled, metadata: { ...settled.metadata, margin: 4, pHome: 0.4 } };
        const result = predictionReport([contrary], 'mbb', 2027, stamped);
        expect(result.calibrationReview.regular).toMatchObject({ decisions: 1, binned: 0,
            noDecision: 0, unbinned: 1, weightedAbsoluteGap: null, state: 'investigate' });
        const anomalous = { ...settled, metadata: { ...settled.metadata, final: { ...settled.metadata.final, at: row.at } } };
        expect(predictionReport([anomalous], 'mbb', 2027, stamped).calibrationReview.regular)
            .toMatchObject({ state: 'investigate', verified: null, shortfall: null, bins: [] });

        // At the CFB postseason cutoff only 18 of 20 stored finals were verified.
        const matched = check(stamped).inventory.regular?.matchedSample;
        const regular = { state: 'checked', matchedSample: { ...matched, scored: 100 }, finals: 100 };
        const postseason = { state: 'mismatch', matchedSample: { ...matched, scored: 18 }, finals: 18 };
        const scores = { scored: 20, excluded: 0 };
        const inventory = { regular, postseason };
        expect(predictionReview('nfl', scores, scores, inventory).regular.state).toBe('review');
        expect(predictionReview('cfb', scores, scores, inventory).postseason)
            .toMatchObject({ shortfall: 2, verified: 18, state: 'investigate' });
        expect(predictionReview('nfl', { ...scores, excluded: 1 }, scores, inventory).regular.state).toBe('investigate');
    });

    test('failed schedule and optional prior reads preserve independent evidence', async () => {
        const read = (withSchedule: boolean) => readSchedule(async (path: string) => {
            if (withSchedule && path.startsWith('mbb/schedule?')) return stamped;
            throw new Error('request failed');
        }, 'mbb', 2027);
        for (const available of [true, false]) {
            const result = await compareSettlements([settled], 'mbb', 2027, await read(available),
                () => read(available), [], async () => [settled]);
            expect(result.regular.scored).toBe(1);
            expect(result.inventory.state).toBe(available ? 'checked' : 'unavailable');
            expect(result.calibrationReview.regular.verified).toBe(available ? 1 : null);
        }
    });

    test('college prior comparisons are aggregate only and suppressed on unstable or invalid data', async () => {
        // SDV mbb.rated_priors, 401909524. Mutate team order and neutral flag to exercise reversal checks.
        const neutral = { ...settled, metadata: { ...settled.metadata, neutral: true } };
        const reversed = schedule([{ ...game, home_id: 269, away_id: 130 }]);
        const prior = { season: 2027, game_id: game.id, home_team_id: 130, away_team_id: 269, neutral_site: true };
        const page = async (rows: unknown[]) => readSchedule(async (path: string) => {
            if (path.startsWith('mbb/schedule?')) return reversed;
            expect(path).toBe('mbb/rated_priors?season=2027&select=season,game_id,home_team_id,away_team_id,neutral_site&limit=10000');
            return schedule(rows);
        }, 'mbb', 2027);
        async function compare(rows: unknown[], repeat = rows, record = neutral) {
            const result = await compareSettlements([record], 'mbb', 2027, await page(rows), () => page(repeat), [], async () => [record]);
            expect(result.calibrationReview.regular).toMatchObject({ verified: 0, shortfall: 250, bins: [], state: 'investigate' });
            expect(result.inventory.regular?.teamConflict).toBe(1);
            expect(JSON.stringify(result)).not.toContain(String(game.id));
            expect(result.collegePage).toEqual({ held: 1, scored: 0, correct: 0, decided: 0 });
            return result.inventory.regular?.reversalSources;
        }
        const { home, away } = neutral.metadata.final;
        const trial = (final: typeof neutral.metadata.final) => compare([prior], [prior], { ...neutral, metadata: { ...neutral.metadata, final } });
        expect((await compare([prior]))?.neutralScores).toEqual({ bySlot: 1, byTeam: 0, tied: 0, conflict: 0, unverified: 0 });
        expect((await trial({ ...neutral.metadata.final, home: away, away: home }))?.neutralScores)
            .toEqual({ bySlot: 0, byTeam: 1, tied: 0, conflict: 0, unverified: 0 });
        expect((await trial({ ...neutral.metadata.final, home: home + 1 }))?.neutralScores)
            .toEqual({ bySlot: 0, byTeam: 0, tied: 0, conflict: 1, unverified: 0 });
        const tbd = { ...prior, game_id: 401940162, home_team_id: -1, away_team_id: -2 };
        expect(await compare([prior, tbd], [tbd, prior]))
            .toMatchObject({ forecastOrder: 1, neutralForecastOrder: 1, scheduleOrder: 0 });
        const strings = { ...prior, game_id: String(prior.game_id), home_team_id: '130', away_team_id: '269' };
        expect(await compare([strings], [prior])).toMatchObject({ forecastOrder: 1 });
        expect(await compare([prior, strings])).toBeNull();
        for (const home_team_id of ['0130', ' 130', '13e1', '9007199254740993', '269']) {
            expect(await compare([{ ...prior, home_team_id }])).toBeNull();
        }
        const first = await page([prior]);
        expect(predictionReport([neutral], 'mbb', 2027, first).inventory.regular?.reversalSources).toBeNull();
        const anomaly = { ...neutral, metadata: { ...neutral.metadata, final: { ...neutral.metadata.final, at: row.at } } };
        for (const result of [
            await compareSettlements([neutral], 'mbb', 2027, first, async () => null),
            await compareSettlements([neutral], 'mbb', 2027, first, async () => first, [], async () => []),
            await compareSettlements([anomaly], 'mbb', 2027, first, async () => first, [], async () => [anomaly]),
        ]) {
            expect(result.inventory.regular?.reversalSources).toBeNull();
        }
        expect(await compare([tbd, tbd, prior])).toBeNull();
        expect(await compare([{ ...tbd, game_id: game.id }])).toMatchObject({ missing: 1 });
        expect(await compare([{ ...prior, away_team_id: 130, home_team_id: 269 }])).toMatchObject({ scheduleOrder: 1 });
        expect(await compare([{ ...prior, game_id: 401929098 }])).toMatchObject({ missing: 1 });
        expect(await compare([prior], [{ ...prior, neutral_site: false }])).toBeNull();
        for (const invalid of [[], [prior, prior], [{ ...prior, season: 2026 }], [{ ...prior, away_team_id: 130 }]]) {
            expect(await compare(invalid)).toBeNull();
        }
    });

    test('computes a separate matched calibration sample without grading reversed or disputed results', async () => {
        const matched = (await verify()).inventory.regular?.matchedSample;
        expect(matched).toMatchObject({ scored: 1, decisions: 1, accuracy: 1, binned: 1 });
        expect(matched?.brier).toBeCloseTo((1 - row.pHome) ** 2);
        expect(JSON.stringify(matched)).not.toContain(row.gameId);
        const neutral = { ...settled, metadata: { ...settled.metadata, neutral: true } };
        const reversed = schedule([{ ...game, home_id: 269, away_id: 130 }]);
        const result = await compareSettlements([neutral], 'mbb', 2027, reversed, async () => reversed, [], async () => [neutral]);
        expect(result.inventory.regular).toMatchObject({
            reversedTeams: 1, reversedNeutralForecasts: 1, reversedScoreSlots: 1, matchedSample: { scored: 0, brier: null },
        });
        expect(result.regular.scored).toBe(1);
        expect(result.calibrationReview.regular.state).toBe('investigate');
        for (const revision of [{ home_score: 83 }, { away_score: null }, { season_type: 3 }]) {
            expect(check(schedule([{ ...game, ...revision }])).inventory.regular?.matchedSample?.scored).toBe(0);
        }
    });

    test('an empty first cut needs stable reads to establish a full shortfall', async () => {
        const empty = { ...schedule([]), priors: new Map() };
        const compare = (next: unknown, latest: unknown[] = []) =>
            compareSettlements([], 'mbb', 2027, empty, async () => next, [], async () => latest);
        expect((await compare(empty)).calibrationReview.regular).toMatchObject({ verified: 0, shortfall: 250 });
        for (const result of [await compare(null), await compare(stamped), await compare(empty, [settled])]) {
            expect(result.inventory.state).toBe('unavailable');
            expect(result.calibrationReview.regular).toMatchObject({ verified: null, shortfall: null });
        }
    });

    test('suppresses paired results when an unrequested final moves or the second read fails', async () => {
        for (const next of [[], null, [{ ...settled, metadata: { ...settled.metadata, margin: 1 } }]]) {
            const result = await compareSettlements([settled], 'mbb', 2027, stamped, async () => stamped, [], async () => next);
            expect(result.calibrationReview.regular).toMatchObject({ shortfall: null, verified: null, bins: [] });
            expect(result.inventory).toMatchObject({
                state: 'unavailable', regular: { state: 'unavailable', matchedSample: null }, postseason: { matchedSample: null },
            });
        }
        const revised = await compareSettlements([settled], 'mbb', 2027, stamped, async () => schedule([]));
        expect(revised.inventory.regular?.matchedSample).toBeNull();
    });

    test('only explicit, bounded public IDs are used for ESPN reads', () => {
        expect(finalRequests(['mbb/401909524'])?.[0].url)
            .toBe('https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/summary?event=401909524');
        expect(finalRequests([])).toEqual([]);
        expect(finalRequests(['mbb/12345678', 'mbb/1234567890'])?.map(r => r.gameId)).toEqual(['12345678', '1234567890']);
        for (const id of ['0', '01', '-1', '1.5', '1e5', '9007199254740992']) expect(finalRequests(['mbb/' + id])).toBeNull();
        for (const args of [['unknown/401909524'], ['mbb/401909524#'], ['mbb/401909524', 'mbb/401909524'],
            Array.from({ length: 21 }, (_, i) => 'mbb/' + (401909524 + i))]) expect(finalRequests(args)).toBeNull();
    });

    test('one bounded scoreboard window per college league, independently dated', () => {
        const men = 'mbb/2026-12-05/2026-12-24';
        const women = 'wbb/2026-12-10/2026-12-11';
        expect(collegeWindows([])?.size).toBe(0);
        const both = collegeWindows([women, men])!;
        expect(both.get('mbb')).toEqual(collegeWindow(men));
        expect(both.get('wbb')).toEqual(collegeWindow(women));
        expect(both.has('nba')).toBe(false);
        expect(collegeWindows([men, 'mbb/2026-12-10/2026-12-11'])).toBeNull();
        expect(collegeWindows([women, 'mbb/2026-12-01/2026-12-24'])).toBeNull();
    });

    test('college windows use explicit public calendar days with an inclusive cap', () => {
        expect(collegeWindow('wbb/2026-12-05/2026-12-24')?.dates).toHaveLength(20);
        expect(collegeWindow('mbb/2026-12-31/2027-01-01')?.dates).toEqual(['2026-12-31', '2027-01-01']);
        for (const bad of ['mbb/2026-12-04/2026-12-24', 'mbb/2026-12-06/2026-12-05', 'wbb/2026-02-29/2026-03-01',
            'nba/2026-12-05/2026-12-05', 'wbb/2026-12-05/2026-12-05?callback=x']) expect(collegeWindow(bad)).toBeNull();
    });

    test('failed or truncated public pages and ambiguous events do not verify a held score', async () => {
        const event = capturedFinals[0].header;
        const page = (events: unknown[]) => Response.json({ events });
        const fetcher = vi.fn().mockResolvedValueOnce(page([event])).mockResolvedValueOnce(page([event]))
            .mockRejectedValueOnce(new Error('private')).mockResolvedValueOnce(page(Array(500).fill(event)))
            .mockResolvedValueOnce(page([null]));
        vi.stubGlobal('fetch', fetcher);
        try {
            const board = await readCollegeWindow(collegeWindow('mbb/2026-12-13/2026-12-17')!);
            expect(board.failedDays).toBe(3);
            expect(board.events.get(event.id)).toBeNull();
            expect(fetcher.mock.calls.map(([url]) => url)).toEqual([13, 14, 15, 16, 17].map(day =>
                'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard?groups=50&limit=500&dates=202612' + day));
            for (const [, options] of fetcher.mock.calls) {
                expect(options.redirect).toBe('error');
                expect(options.headers).toBeUndefined();
            }
        } finally { vi.unstubAllGlobals(); }
    });

    test('recommends a settlement review only when both external scores agree, preserving the original', async () => {
        expect((await verify()).finalReview).toEqual([{ input: 1, state: 'checked', action: 'none' }]);
        const wrong = { ...settled, metadata: { ...settled.metadata, final: { ...settled.metadata.final, home: 83 } } };
        const result = await verify(stamped, header, stamped, wrong);
        expect(result.finalReview).toEqual([{ input: 1, state: 'mismatch', action: 'review-settlement' }]);
        expect(result.inventory.state).toBe('mismatch');
        expect(result.calibrationReview.regular).toMatchObject({ state: 'investigate', schedule: { verified: 0, finals: 1, verifiedShare: 0 } });
        expect(wrong.metadata.final.home).toBe(83);
        expect(JSON.stringify(result)).not.toContain(row.gameId);
        const revised = { ...stamped, ...schedule([{ ...game, home_score: 82 }]) };
        expect((await verify(revised)).finalReview?.[0].action).toBe('review-schedule');
        expect((await verify(revised, header, revised, wrong)).finalReview?.[0].action).toBe('verify-sources');
    });

    test('three conflicting scores are unverified, and preseason holds are counted separately', async () => {
        const day = '2026-11-11';
        const board = { league: 'mbb', dates: [day], failedDays: 0, events: new Map([[row.gameId, { date: day, header }]]) };
        const disputed = { ...settled, metadata: { ...settled.metadata, final: { ...settled.metadata.final, home: 83 } } };
        const preseason = { name: predictionKey('mbb', 2027, '401917571'),
            metadata: { ...disputed.metadata, seasonType: 1, gameId: '401917571' } };
        const batch = (page = stamped, keys = [disputed, preseason]) =>
            compareSettlements(keys, 'mbb', 2027, page, async () => page, [], async () => keys, board);
        const conflict = { ...stamped, ...schedule([{ ...game, home_score: 82 }]) };
        const review = (await batch(conflict)).heldReview;
        expect(review).toMatchObject({ state: 'unavailable', held: 2, unverified: 1, preseason: 1, outside: 0 });
        expect(review).toHaveProperty('actions', {});
        expect((await batch()).heldReview).toMatchObject({ state: 'mismatch', held: 2, unverified: 0, preseason: 1,
            actions: { 'review-settlement': 1 }, settlements: { sameWinner: 1, changedWinner: 0, storedTie: 0 } });
        for (const [home, field] of [[68, 'changedWinner'], [70, 'storedTie']] as const) {
            const metadata = { ...disputed.metadata, final: { ...disputed.metadata.final, home } };
            const result = await batch(stamped, [{ ...disputed, metadata }]);
            expect(result.heldReview).toMatchObject({ settlements: { [field]: 1 } });
        }
        expect((await batch(stamped, [preseason])).heldReview).toMatchObject({ state: 'unavailable', held: 1, preseason: 1 });
        const clear = await batch(stamped, [settled]);
        expect(clear.heldReview).toMatchObject({ state: 'checked', held: 0, preseason: 0 });
        expect(collegeHolds({ predictions: [clear] })[0]).toMatchObject({ state: 'checked', held: 0, steps: [] });
        expect(collegeHolds({ predictions: [{ ...clear, tracker: { scored: 0 } }] })[0].state).toBe('unavailable');
    });

    // SDV 2027 schedule and rated_priors, plus public ESPN summary headers, captured Dec 25.
    // The forecast and final timestamps are test controls. Neither game ID came from KV.
    test.each(capturedFinals)('$league neutral reversals need independent team and score agreement', async (capture) => {
        const { league, prior, header, schedule: actual } = capture;
        const gameId = header.id;
        const kickoff = header.competitions[0].date;
        const metadata = {
            v: 1, league, gameId, season: prior.season, seasonType: actual.season_type, week: null,
            kickoff, at: Date.parse(kickoff) - 60_000, neutral: prior.neutral_site,
            home: { id: String(prior.home_team_id) }, away: { id: String(prior.away_team_id) },
            margin: prior.exp_home_margin, pHome: prior.rated_home_prob,
            final: { home: actual.home_score, away: actual.away_score, at: Date.parse(kickoff) + 7_200_000 },
        };
        const priors = new Map([[prior.game_id, { home_id: prior.home_team_id, away_id: prior.away_team_id, neutral: prior.neutral_site }]]);
        const page = { ...schedule([actual]), priors,
            ingestedAt: league === 'mbb' ? '2026-12-25T15:10:28Z' : '2026-12-25T15:32:04Z' };
        const review = (record = metadata, event = header, repeat = page) => {
            const keys = [{ name: predictionKey(league, prior.season, gameId), metadata: record }];
            return compareSettlements(keys, league, prior.season, page, async () => repeat, [{ input: 1, gameId, header: event }], async () => keys);
        };
        const result = await review();
        expect(result.finalReview).toEqual([{ input: 1, state: 'mismatch', action: 'review-reversed-score' }]);
        expect(result.collegePage).toMatchObject({ scored: 0, held: 1 });
        expect(result.calibrationReview.regular.state).toBe('investigate');
        expect(JSON.stringify(result)).not.toContain(gameId);
        // The public scoreboard fields for these events matched the captured
        // headers on Dec 26. The men's game tipped at midnight UTC on Dec 14.
        const day = league === 'mbb' ? '2026-12-13' : '2026-12-05';
        const board = { league, dates: [day], failedDays: 0, events: new Map([[gameId, { date: day, header }]]) };
        const keys = [{ name: predictionKey(league, prior.season, gameId), metadata }];
        const batch = (window = board, next = page, list = keys) =>
            compareSettlements(keys, league, prior.season, page, async () => next, [], async () => list, window);
        // Independent school line scores, transcribed in gamebook order.
        const book = schoolBooks.find(b => b.gameId === gameId && b.league === league)!;
        const { teams } = book;
        const index = (rows: unknown[]) => gamebookIndex(rows, new Set([league]));
        const check = (entry: Omit<typeof book, 'confirmation'>) =>
            compareSettlements(keys, league, prior.season, page, async () => page, [], async () => keys, board, index([entry]));
        const verified = await check(book);
        const matchedBooks = { agreed: 1, conflicting: 0, missing: 0, unresolved: 0, confirmed: 1 };
        expect(verified.heldReview).toMatchObject({ state: 'mismatch', gamebooks: matchedBooks });
        expect(verified.heldReview).toMatchObject({ booksByAction: {
            'review-reversed-score': { agreed: 1, conflicting: 0, missing: 0 },
        } });
        expect(verified.collegePage).toEqual(result.collegePage);
        expect(JSON.stringify(verified)).not.toContain(book.source);
        expect(JSON.stringify(verified)).not.toContain(gameId);
        const { confirmation, ...singleBook } = book;
        const otherDay = '2026-12-14';
        const duplicate = { ...book, gameId: String(Number(gameId) + 1), teams: [...book.teams].reverse(),
            source: book.source + '/other', originalSource: book.source + '/other',
            confirmation: { ...confirmation, source: confirmation.source + '/other',
                originalSource: confirmation.source + '/other' } };
        for (const rows of [[book, duplicate], [duplicate, book]]) {
            expect([...index(rows).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        }
        const distinct = { ...duplicate, gameDate: otherDay, confirmation: { ...duplicate.confirmation, gameDate: otherDay } };
        expect([...index([book, distinct]).values()].map(entry => entry.confirmed)).toEqual([true, true]);
        // School links can spell the same season in multiple ways. Reusing
        // the school's numeric box score ID cannot confirm a second final.
        const alias = book.source.replace(/\/stats\/[^/]+\//, '/stats/2026-27/');
        const reused = { ...distinct, originalSource: alias };
        for (const rows of [[book, reused], [reused, book]]) {
            expect([...index(rows).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        }
        const padded = { ...distinct, originalSource: alias.replace('/boxscore/', '/boxscore/00') };
        expect(padded.originalSource).not.toBe(alias);
        const short = { ...distinct, originalSource: alias.replace(/\/[^/]+\/boxscore\//, '/boxscore/') };
        expect(short.originalSource).not.toBe(alias);
        expect([...index([book, short]).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        expect([...index([book, padded]).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        const viewed = { ...distinct, originalSource: alias + '?view=boxscore&path=scoreboard' };
        for (const rows of [[book, viewed], [viewed, book]]) {
            expect([...index(rows).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        }
        const other = { ...distinct, originalSource: alias + '1' };
        expect([...index([book, other]).values()].map(entry => entry.confirmed)).toEqual([true, true]);
        const copy = { ...distinct, confirmation: { ...distinct.confirmation,
            originalSource: confirmation.source + '?utm_medium=link#result' } };
        expect([...index([copy]).values()][0].confirmed).toBe(true);
        for (const rows of [[book, copy], [copy, book]]) {
            expect([...index(rows).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        }
        expect(JSON.stringify(verified)).not.toContain(confirmation.source);
        const mirror = { ...copy, confirmation: { ...copy.confirmation,
            originalSource: confirmation.source.replace('https://', 'http://www.') + '/?print=1&utm_campaign=away#score' } };
        for (const rows of [[book, mirror], [mirror, book]]) {
            expect([...index(rows).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        }
        // Both recaps begin with /news/. URL-encoding the unreserved
        // letter n in a copied link cannot establish a second article.
        const encoded = { ...copy, confirmation: { ...copy.confirmation,
            originalSource: confirmation.source.replace('/news/', '/%6Eews/') } };
        for (const rows of [[book, encoded], [encoded, book]]) {
            expect([...index(rows).values()].map(entry => entry.confirmed)).toEqual([false, false]);
        }
        const confirmed = (extra: object) => index([{ ...book, confirmation: { ...confirmation, ...extra } }]);
        expect(() => confirmed({ gameDate: otherDay })).toThrow('Conflicting gamebook confirmation');
        expect(() => index([{ ...singleBook, gameDate: '2026-02-30' }])).toThrow('Invalid gamebook entry');
        const rematch = { ...book, gameDate: otherDay, confirmation: { ...confirmation, gameDate: otherDay } };
        expect((await check(rematch)).heldReview).toMatchObject({ gamebooks: { conflicting: 1, agreed: 0, confirmed: 0 } });
        const { gameDate: _, ...undated } = confirmation;
        const partial = { ...book, confirmation: undated };
        expect((await check(partial)).heldReview).toMatchObject({ gamebooks: { agreed: 1, confirmed: 0 } });
        expect(() => confirmed({ source: book.source })).toThrow();
        expect(() => confirmed({ source: book.source + '#final' })).toThrow();
        expect(() => confirmed({ source: book.source + '?utm_source=recap#box' })).toThrow();
        const site = new URL(book.source);
        for (const source of [book.source + '?print=1', 'http://www.' + site.host + site.pathname,
            'https://stats.' + site.host + '/final', 'offline school recap']) {
            const entry = { ...book, confirmation: { ...confirmation, source } };
            const matching = await check(entry);
            expect(matching.heldReview).toMatchObject({ gamebooks: { ...matchedBooks, confirmed: 0 } });
        }
        for (const provenance of [
            { publisherTeamId: book.publisherTeamId },
            { publisherTeamId: undefined },
            { originalSource: book.source },
            { originalSource: undefined },
            { kind: 'school-box' },
            { kind: 'syndicated' },
        ]) {
            const entry = { ...book, confirmation: { ...confirmation, ...provenance } };
            const review = await check(entry);
            expect(review.heldReview).toMatchObject({ gamebooks: { ...matchedBooks, confirmed: 0 } });
            expect(JSON.stringify(review)).not.toContain(confirmation.originalSource);
        }
        const unconfirmed = await check(singleBook);
        const sibling = index([{ ...book, source: 'https://stats.' + site.host + '/box',
            confirmation: { ...confirmation, source: 'https://athletics.' + site.host + '/final' } }]);
        expect(sibling.get(league + '/' + gameId)?.confirmed).toBe(false);
        expect(unconfirmed.heldReview).toMatchObject({ gamebooks: { ...matchedBooks, confirmed: 0 } });
        const otherGame = schoolBooks.find(b => b.gameId !== gameId)!;
        for (const field of ['league', 'gameId', 'winnerId'] as const) {
            expect(() => confirmed({ [field]: otherGame[field] })).toThrow('Conflicting gamebook confirmation');
        }
        expect(confirmed({ teams: teams.toReversed() }).size).toBe(1);
        const changed = teams.map(t => ({ ...t, periods: t.periods.toReversed() }));
        expect(() => confirmed({ teams: changed })).toThrow('Conflicting gamebook confirmation');
        expect(() => index([{ ...book, confirmation: { ...confirmation, teams: teams.map((t, i) =>
            ({ ...t, score: teams[1 - i].score })) } }])).toThrow();
        expect((await check({ ...singleBook, teams: teams.map(t => ({ ...t, score: t.score + 1, periods: t.periods.map((n, i) => i ? n : n + 1) })) })).heldReview)
            .toMatchObject({ gamebooks: { conflicting: 1 } });
        expect((await check({ ...book, gameId: '1' })).heldReview).toMatchObject({
            gamebooks: { missing: 1 }, booksByAction: { 'review-reversed-score': { missing: 1 } },
        });
        expect(() => index([book, book])).toThrow();
        expect(() => index([{ ...book, teams: teams.map(t => ({ ...t, periods: [...t.periods, 0] })) }])).toThrow();
        expect(() => index([{ ...book, teams: [{ ...teams[0], periods: undefined }, teams[1]] }])).toThrow();
        expect(() => index([{ ...book, teams: [{ ...teams[0], score: teams[0].score + 1 }, teams[1]] }])).toThrow();
        expect(index([{ ...book, teams: teams.map(({ id, score }) => ({ id, score })) }]).size).toBe(1);
        expect(() => index([{ ...book, source: '' }])).toThrow();
        expect(() => index([{ ...book, winnerId: '0' }])).toThrow();
        expect(() => index([{ ...book, teams: [teams[0], teams[0]] }])).toThrow();
        const reviewSet = await batch();
        expect(reviewSet.heldReview).toMatchObject({ state: 'mismatch', held: 1, outside: 0, unverified: 0,
            actions: { 'review-reversed-score': 1 } });
        expect(JSON.stringify(reviewSet)).not.toContain(gameId);
        expect(reviewSet.collegePage).toEqual(result.collegePage);
        const checklist = (predictions: unknown[]) => collegeHolds({ predictions }).find(r => r.league === league);
        expect(checklist([verified])).toMatchObject({ state: 'held', gamebooks: { agreed: 1, conflicting: 0, missing: 0, unresolved: 0 } });
        expect(checklist([unconfirmed])).toMatchObject({ state: 'held', gamebooks: { confirmed: 0, awaitingConfirmation: 1 } });
        expect(checklist([{ ...verified, heldReview: { ...verified.heldReview,
            gamebooks: { ...matchedBooks, confirmed: 2 } } }])?.state).toBe('unavailable');
        expect(checklist([{ ...verified, heldReview: { ...verified.heldReview, booksByAction: {} } }])?.state).toBe('unavailable');
        for (const patch of [{ scheduleReview: null }, { settlements: { changedWinner: 1, sameWinner: 0, storedTie: 0 } }])
            expect(checklist([{ ...reviewSet, heldReview: { ...reviewSet.heldReview, ...patch } }])?.state).toBe('unavailable');
        expect(checklist([reviewSet])).toMatchObject({ state: 'held', held: 1,
            steps: [{ action: 'review-reversed-score', count: 1 }] });
        expect(JSON.stringify(checklist([reviewSet]))).not.toContain(gameId);
        expect(checklist([reviewSet, reviewSet])?.state).toBe('unavailable');
        for (const change of [{ tracker: null }, { state: 'unavailable' }, { inventory: { ...reviewSet.inventory,
            regular: { ...reviewSet.inventory.regular, reversedScoreSlots: 0 } } }]) {
            expect(checklist([{ ...reviewSet, ...change }])?.state).toBe('unavailable');
        }
        for (const change of [{ outside: 1 }, { failedDays: 1 }, { held: 2 }, { actions: { unexpected: 1 } },
            { actions: { 'await-schedule': 1 } }, { actions: { 'review-schedule': 1 } }, { from: [] }, { to: '2027-01-31' }]) {
            expect(checklist([{ ...reviewSet, heldReview: { ...reviewSet.heldReview, ...change } }])?.state).toBe('unavailable');
        }
        // Both captured forecasts picked the actual winner, credited to the
        // opposite slot. A counterfactual must never affect the tracker.
        expect(reviewSet.heldReview).toMatchObject({
            neutralReplay: { games: 1, decided: 1, correctBySlot: 0, correctByTeam: 1 },
        });
        expect(metadata.final).toMatchObject({ home: actual.home_score, away: actual.away_score });
        expect((await batch({ ...board, failedDays: 1 })).heldReview).not.toHaveProperty('neutralReplay');
        expect((await batch({ ...board, league: league === 'mbb' ? 'wbb' : 'mbb' })).heldReview).toBeUndefined();
        expect((await batch({ ...board, dates: ['2026-12-14'] })).heldReview).toMatchObject({
            state: 'unavailable', held: 1, outside: 1, unverified: 0, actions: {},
        });
        expect((await batch({ ...board, events: new Map() })).heldReview).toMatchObject({
            state: 'unavailable', unverified: 1, actions: {},
        });
        expect((await batch(board, page, [])).heldReview).toEqual({ state: 'unavailable' });
        expect((await batch(board, { ...page, ingestedAt: '2026-12-26T00:00:00Z' })).heldReview).toEqual({ state: 'unavailable' });
        expect((await batch(board, { ...page, priors: new Map() })).heldReview).toMatchObject({ unverified: 1 });
        const byTeam = { ...metadata, final: { ...metadata.final, home: actual.away_score, away: actual.home_score } };
        expect((await review(byTeam)).finalReview?.[0].action).toBe('review-designation');
        const designated = [{ ...keys[0], metadata: byTeam }];
        const byTeamResult = await compareSettlements(designated, league, prior.season, page, async () => page,
            [], async () => designated, board);
        expect(byTeamResult.heldReview).not.toHaveProperty('neutralReplay');
        const conflict = structuredClone(header);
        conflict.competitions[0].competitors[0].score = '0';
        const inconsistent = structuredClone(header);
        Object.assign(inconsistent.competitions[0].competitors[0], { id: '0' });
        const nonNeutral = structuredClone(header);
        nonNeutral.competitions[0].neutralSite = false;
        for (const pending of [review(metadata, conflict), review(metadata, inconsistent), review(metadata, nonNeutral),
            review({ ...metadata, neutral: false }), review(metadata, header, { ...page, priors: new Map() })]) {
            expect((await pending).finalReview?.[0].state).toBe('unavailable');
        }
    });

    test('missing or transposed SDV teams cannot qualify a score revision', async () => {
        for (const sides of [{ home_id: null }, { home_id: 269, away_id: 130 }]) {
            const page = { ...stamped, ...schedule([{ ...game, ...sides, home_score: 83 }]) };
            const result = await verify(page);
            expect(result.inventory.regular).toMatchObject({ teamConflict: 1, reversedTeams: sides.home_id === 269 ? 1 : 0, matched: 0, comparison: null });
            expect(result.finalReview?.[0].state).toBe('unavailable');
        }
    });

    test('withholds stale recommendations if a settlement changed during verification', async () => {
        const wrong = { ...settled, metadata: { ...settled.metadata, final: { ...settled.metadata.final, home: 83 } } };
        for (const again of [[settled], [], null, [wrong, wrong]]) {
            const result = await verify(stamped, header, stamped, wrong, again);
            expect(result.finalReview).toEqual([{ input: 1, state: 'unavailable', action: 'verify-sources' }]);
            expect(result.inventory).toMatchObject({ state: 'unavailable', regular: { comparison: null } });
            expect(result.calibrationReview.regular.state).toBe('investigate');
        }
    });

    test('missing games are lag candidates only for a stale schedule and an ESPN match', async () => {
        const missing = { ...stamped, ...schedule([]) };
        expect((await verify(missing)).finalReview?.[0].action).toBe('review-schedule');
        const stale = { ...missing, ingestedAt: '2026-11-11T15:23:18.000Z' };
        expect((await verify(stale)).finalReview?.[0].action).toBe('await-schedule');
        const date = '2026-11-11';
        const board = { league: 'mbb', dates: [date], failedDays: 0, events: new Map([[row.gameId, { date, header }]]) };
        const review = (page: typeof missing) => compareSettlements([settled], 'mbb', 2027, page,
            async () => page, [], async () => [settled], board);
        const held = await review(stale);
        expect(held.heldReview).toMatchObject({ scheduleReview: { beforeTip: 1, absent: 0, conflicting: 0 } });
        expect(collegeHolds({ predictions: [held] })).toMatchObject([
            { league: 'mbb', state: 'held', schedule: { beforeTip: 1, missing: 0, conflicting: 0 }, steps: [{ action: 'await-schedule', count: 1 }] },
            { league: 'wbb', state: 'unavailable' },
        ]);
        const absent = await review(missing);
        expect(absent.heldReview).toMatchObject({ scheduleReview: { absent: 1 } });
        expect(collegeHolds({ predictions: [absent] })[0].state).toBe('held');
        const misclassified = { ...held, heldReview: { ...held.heldReview, actions: { 'review-schedule': 1 } } };
        expect(collegeHolds({ predictions: [misclassified] })[0].state).toBe('unavailable');
        expect((await review({ ...stamped, ...schedule([{ ...game, home_score: 82 }]) })).heldReview)
            .toMatchObject({ scheduleReview: { conflicting: 1 } });
        expect((await verify(stale, header, missing)).finalReview?.[0].state).toBe('unavailable');
        expect((await verify(stamped, header, missing)).finalReview?.[0].state).toBe('unavailable');
        expect((await verify({ ...stale, ...schedule([{ ...game, status_type_name: 'STATUS_CANCELED' }]) })).finalReview?.[0].state)
            .toBe('unavailable');
    });

    test('a missing, malformed, rescheduled or misidentified ESPN final cannot support an action', async () => {
        const competition = header.competitions[0];
        const clubs = competition.competitors;
        for (const event of [null, { ...header, id: '401909525' }, { ...header, season: { year: 2027, type: 3 } },
            ...[{ id: '401909525' }, { date: row.kickoff.replace('12T', '13T') }, { status: null },
                { competitors: clubs.map(c => ({ ...c, score: '' })) },
                { competitors: clubs.map(c => ({ ...c, score: '70' })) },
                { competitors: clubs.map(c => ({ ...c, winner: c.homeAway === 'away' })) },
                { competitors: clubs.map(c => ({ ...c, team: { id: '269' } })) },
            ].map(change => ({ ...header, competitions: [{ ...competition, ...change }] }))]) {
            const result = await verify(stamped, event);
            expect(result.finalReview?.[0]).toEqual({ input: 1, state: 'unavailable', action: 'verify-sources' });
            expect(result.calibrationReview.regular.state).toBe('investigate');
        }
    });

    test('matches both scores and separates pending and untracked games', () => {
        const res = schedule([game]);
        const result = check(res);
        expect(result.inventory?.regular).toMatchObject({ finals: 1, matched: 1, state: 'checked' });
        expect(JSON.stringify(result.inventory)).not.toContain(row.gameId);
        expect(predictionReport([key], 'mbb', 2027, res).inventory?.regular?.pending).toBe(1);
        expect(predictionReport([], 'mbb', 2027, res).inventory?.regular?.untracked).toBe(1);
        expect(finalSchedulePath('nfl', 2026)).toBe(
            'nfl/espn_schedule?season=2026&select=season,game_id,season_type_id,completed,status,home_points,away_points,home_id,away_id&limit=10000&completed=true',
        );
        const cfb = { season: 2026, game_id: 401856634, season_type_id: 2, completed: true, status: 'STATUS_FINAL', home_points: 48, away_points: 10 };
        expect(predictionReport([], 'cfb', 2026, schedule([cfb])).inventory?.regular?.finals).toBe(1);
    });
    test('conflicts affect the relevant phases without changing the tracker', () => {
        for (const rows of [[], [{ ...game, home_score: 83 }], [{ ...game, home_score: null }], [{ ...game, away_score: 71 }], [{ ...game, season_type: 3 }]]) {
            const result = check(schedule(rows));
            expect(result.inventory?.state).toBe('mismatch');
            expect(result.calibrationReview.regular.state).toBe('investigate');
            expect(result.tracker.scored).toBe(1);
        }
        expect(check(schedule([{ ...game, season_type: 3 }])).calibrationReview.postseason.state).toBe('investigate');
        expect(check(schedule([])).inventory.regular?.earliestAbsentStart).toBe('2026-11-12');
        expect(check(schedule([])).calibrationReview.postseason.state).toBe('collect');
    });
    test('measures score revisions on the same pairs without changing any settlement', () => {
        const revision = check(schedule([{ ...game, home_score: 68 }]));
        const comparison = revision.inventory.regular?.comparison;
        expect(comparison?.stored).toMatchObject({ scored: 1, correct: 1 });
        expect(comparison?.scheduled).toMatchObject({ scored: 1, correct: 0 });
        expect(revision.tracker.correct).toBe(1);
        expect(revision.calibrationReview.regular.state).toBe('investigate');
        expect(JSON.stringify(comparison)).not.toContain(row.gameId);
        expect(settled.metadata.final.home).toBe(84);
        const early = { ...settled, metadata: { ...settled.metadata, final: { ...settled.metadata.final, at: row.at } } };
        expect(predictionReport([early], 'mbb', 2027, schedule([{ ...game, home_score: 68 }]))
            .inventory.regular?.comparison).toBeNull();
        for (const rows of [[], [game], [{ ...game, home_score: null }], [{ ...game, season_type: 3 }]]) {
            expect(check(schedule(rows)).inventory.regular?.comparison).toBeNull();
        }
    });
    test('suppresses a comparison when the two schedules straddling KV disagree', async () => {
        const conflict = schedule([{ ...game, home_score: 68 }]);
        const compare = (next: unknown) => compareSettlements([settled], 'mbb', 2027, conflict, async () => next);
        expect((await compare(conflict)).inventory.regular?.comparison?.scheduled.correct).toBe(0);
        for (const second of [null, schedule([game]), schedule([])]) {
            const result = await compare(second);
            expect(result.inventory).toMatchObject({ state: 'unavailable', regular: { comparison: null } });
            expect(result.tracker.correct).toBe(1);
        }
    });
    test('separates stale schedules from score conflicts without excluding any missing final', async () => {
        const stamp = '2026-11-11T15:23:18.973968+00:00';
        const page = { ...schedule([]), ingestedAt: stamp };
        const compare = (next: unknown) => compareSettlements([settled], 'mbb', 2027, page, async () => next);
        const report = await compare(page);
        expect(report.inventory.regular).toMatchObject({ state: 'mismatch', absentFinal: 1,
            scheduleFreshness: { ingestedAt: stamp, beforeStart: 1, otherAbsent: 0, listedNonFinal: 0, missingAfterStart: 0 } });
        expect(report.calibrationReview.regular.state).toBe('investigate');
        expect(JSON.stringify(report)).not.toContain(row.gameId);
        expect((await compare({ ...page, ingestedAt: row.kickoff })).inventory.regular)
            .toMatchObject({ scheduleFreshness: { ingestedAt: null, beforeStart: null, otherAbsent: null } });
        expect((await compare(schedule([game]))).inventory.state).toBe('unavailable');
        const afterStart = { ...page, ingestedAt: row.kickoff };
        const waiting = await compareSettlements([settled], 'mbb', 2027, afterStart, async () => afterStart);
        expect(waiting.inventory.regular).toMatchObject({
            state: 'mismatch', scheduleFreshness: { beforeStart: 0, listedNonFinal: 0, missingAfterStart: 1 },
        });
        const canceled = { ...schedule([{ ...game, status_type_name: 'STATUS_CANCELED' }]), ingestedAt: stamp };
        const result = await compareSettlements([settled], 'mbb', 2027, canceled, async () => canceled);
        expect(result.inventory.regular).toMatchObject({ scheduleFreshness: { beforeStart: 0, otherAbsent: 1, listedNonFinal: 1, missingAfterStart: 0 } });
    });
    test('uses only the Last-Modified header of the exact schedule query', async () => {
        const stamp = 'Thu, 24 Dec 2026 15:03:19 GMT';
        for (const lastModified of [stamp, null, 'bad', 'Tue, 31 Feb 2026 00:00:00 GMT', 'Fri, 31 Dec 9999 23:59:59 GMT']) {
            const page = { ...schedule([game]), lastModified };
            const paths: string[] = [];
            const get = async (path: string) => { paths.push(path); return page; };
            const result = await readSchedule(get, 'nfl', 2026);
            expect(paths).toEqual([finalSchedulePath('nfl', 2026)]);
            expect(result.body).toBe(page.body);
            expect(result.ingestedAt).toBe(lastModified === stamp ? '2026-12-24T15:03:19.000Z' : null);
        }
    });
    test('unknown, canceled, scoreless and incomplete snapshots cannot clear review', () => {
        for (const status_type_name of [null, 'STATUS_CANCELED', 'STATUS_FORFEIT']) {
            const result = check(schedule([{ ...game, status_type_name }]));
            expect(result.inventory).toMatchObject({ withoutFinalStatus: 1, regular: { finals: 0, absentFinal: 1 } });
        }
        const incomplete = schedule([{ ...game, away_score: null }]);
        for (const keys of [[], [key], [settled]]) {
            const result = predictionReport(keys, 'mbb', 2027, incomplete);
            expect(result.inventory.regular).toMatchObject({ incompleteScores: 1, scoreConflict: 0 });
            expect(result.calibrationReview.regular.state).toBe('investigate');
        }
        for (const result of [report([settled]), predictionReport([settled], 'mbb', 2027, null)]) {
            expect(result.inventory.state).toBe('unavailable');
            expect(result.calibrationReview.regular.state).toBe('investigate');
            expect(result.calibrationReview.postseason.state).toBe('investigate');
        }
    });
    test('rejects partial, malformed or duplicate inventories', () => {
        for (const response of [schedule([game, game]), schedule([{ ...game, season: 2026 }]), schedule([null]),
            schedule(Array.from({ length: 10000 }, (_, i) => ({ ...game, id: game.id + i }))),
            { status: 200, body: { data: [game], count: 1 } }, { status: 403 }, { status: 200, body: { data: [], count: 1 } },
            { status: 200, body: { data: [], count: 0, next: 'cursor' } }]) {
            expect(check(response).inventory?.state).toBe('unavailable');
            expect(check(response).calibrationReview.regular.state).toBe('investigate');
        }
    });
});

// ESPN summaries captured Dec 26 2026. Only public header and terminal fields are retained.
// The timing controls and conflicting fields below exercise guard boundaries.
test.each(endMarkers)('an explicit $league final distinguishes an in-game load from an unresolved omission', async ({ league, header, terminal }) => {
    const gameId = header.id;
    const game = header.competitions[0];
    const [home, away] = game.competitors;
    const end = Date.parse(terminal.wallclock);
    const record = {
        gameId, league, season: header.season.year, seasonType: header.season.type,
        kickoff: game.date, at: Date.parse(game.date) - 60_000,
        home: home.team, away: away.team,
        final: { home: Number(home.score), away: Number(away.score), at: end + 60_000 },
    };
    const request = finalRequests([league + '/' + gameId])![0];
    const payload = league === 'nfl' ? { header, drives: { previous: [{ plays: [terminal] }] } } : { header, plays: [terminal] };
    const clock = vi.spyOn(Date, 'now').mockReturnValue(end + 120_000);
    vi.stubGlobal('fetch', async () => Response.json(payload));
    try {
        const probe = await readFinal(request);
        const stamp = new Date(end - 1).toISOString();
        expect(reviewFinal(probe, record, [], stamp)).toEqual({ input: 1, state: 'mismatch', action: 'await-schedule', timing: 'during-game' });
        expect(reviewFinal(probe, record, [], terminal.wallclock).action).toBe('review-schedule');
        clock.mockReturnValueOnce(end - 1);
        expect(reviewFinal(probe, record, [], stamp).action).toBe('review-schedule');
        for (const changed of [null, { ...terminal, id: '1' }, { ...terminal, type: {} },
            { ...terminal, wallclock: '2026-02-30T12:00:00Z' }, { ...terminal, homeScore: terminal.homeScore + 1 },
            { ...terminal, wallclock: new Date(end + 120_000).toISOString().replace('.000Z', 'Z') }]) {
            expect(reviewFinal({ ...probe, terminal: changed }, record, [], stamp).action).toBe('review-schedule');
        }
        const wrong = { ...record, final: { ...record.final, home: record.final.home + 1 } };
        expect(reviewFinal(probe, wrong, [], stamp).action).toBe('verify-sources');
        probe.header.competitions[0].competitors[0].id = away.id;
        expect(reviewFinal(probe, record, [], stamp).state).toBe('unavailable');
    } finally {
        clock.mockRestore();
        vi.unstubAllGlobals();
    }
});

test('coach floor uses the producer card count and never equates an earlier log with current publication', () => {
    // The observed 2027 feeds are empty. Threshold mutations only exercise the parser.
    const row = { league: 'mbb', season: 2027, state: 'missing', control: false,
        regular: { coach_seasons: 'missing', firstCompleted: '2026-11-01', ncaa_rapm: 'present' },
        coaches: { http: 200, rows: 0 } };
    const report = { college: [row] };
    const line = 'mbb coach_seasons 2027: 346 of 364 carded teams kept a coach';
    expect(coachCoverage(report, line)).toMatchObject([{ state: 'mismatch', kept: 346, carded: 364, served: 0, minimum: 346 },
        { state: 'unavailable' }]);
    expect(coachCoverage(report, line.replace('346', '345'))[0].state).toBe('below-floor');
    for (const log of [line.replace('2027', '2026'), line.replace('346', '365'), line + '\n' + line, line + ' private']) {
        expect(coachCoverage(report, log)[0].state).toBe('unavailable');
    }
    const good = { ...row, state: 'present', regular: { ...row.regular, coach_seasons: 'present' }, coaches: { http: 200, rows: 346 } };
    const results = coachCoverage({ college: [good] }, 'private\n' + line);
    expect(results[0].state).toBe('counts-agree');
    expect(JSON.stringify(results)).not.toContain('private');
});

test('only identifies a coach-only gap with a working prior-season control', () => {
    const regular = { firstCompleted: '2026-11-01', coach_seasons: 'missing', ncaa_rapm: 'present' };
    const current = { league: 'wbb', season: 2027, control: false, state: 'missing', regular };
    const prior = { ...current, season: 2026, control: true, state: 'present',
        regular: { ...regular, coach_seasons: 'present' } };
    expect(coachAction(current, prior, { ...current }, { ...prior })).toBe('verify-coach-build');
    const ingestedAt = '2026-12-12T23:22:31-05:00';
    const active = { ...current, coaches: { ingestedAt, rows: 0 } };
    const control = { ...prior, coaches: { ingestedAt, teamsWithGames: 358 } };
    expect(coachPublication(active, control, 'verify-coach-build')).toMatchObject({
        requestedSeason: 2027, controlSeason: 2026, nextCheck: 'confirm-explicit-season', calendar: 'unconfirmed',
    });
    expect(coachPublication(active, prior, 'verify-coach-build').nextCheck).toBe('verify-sources');
    expect(coachPublication(active, control, 'await-first-final').nextCheck).toBe('await-first-final');
    expect(coachAction(current, prior, current)).toBe('verify-sources');
    expect(coachAction(current, prior, current, { ...prior, state: 'missing' })).toBe('verify-sources');
    expect(coachAction(current, prior)).toBe('verify-sources');
    expect(coachAction(current, prior, { ...current, regular: prior.regular }, prior)).toBe('verify-sources');
    for (const change of [{ league: 'mbb' }, { state: 'missing' }, { season: 2025 }, { control: false }]) {
        expect(coachAction(current, { ...prior, ...change }, current, { ...prior, ...change })).toBe('verify-sources');
    }
    expect(coachAction({ ...current, regular: { ...regular, ncaa_rapm: 'missing' } }, prior)).toBe('verify-sources');
    expect(coachAction({ ...current, regular: prior.regular, state: 'present' }, prior)).toBe('verify-producer-coverage');
});
