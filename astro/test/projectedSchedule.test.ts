import { describe, expect, test } from 'vitest';
import fixture from './fixtures/projected-schedule-cfb.json';
import type { SDVGame, SDVTeamOpponentSplit } from '../src/resources/sdv';
import { calculatePredictedPointMargin } from '../src/resources/sdv';
import { projectedSchedule, projectedScore, ratingsByTeam, recordOf, scheduleSummary, scoringAverages, STALE_AFTER_MS } from '../src/utils/projectedSchedule';

// Real schedules, team_summaries and team_opponent_splits from the Data API (pulled 2026-12-01). The golden Σp values were
// computed by a separate Python script from the same fixture (margin 40.3653 x net difference + 2.7625 off neutral sites,
// p = Phi(margin / 17.1504) via math.erf), not by this module.
type Season = { events: Record<string, SDVGame[]>; summaries: any[]; splits: SDVTeamOpponentSplit[] };
const season = (y: '2025' | '2026') => (fixture as unknown as Record<string, Season>)[y];

describe('Georgia 2026 schedule and split reconciliation', () => {
    const data = season('2026');
    const [first, ...others] = data.splits.filter(r => r.team_id === 61);
    const average = (rows: SDVTeamOpponentSplit[]) => scoringAverages(rows).get('61');
    test('overlapping scoring pages weight the opener only once', () => {
        expect(average([...others, first, { ...first }])).toEqual(average([first, ...others]));
    });
    test('a disputed opener does not erase later scores or depend on input order', () => {
        const changed = { ...first, points_for: first.points_against };
        for (const rows of [[first, changed, first], [changed, first, changed]]) {
            expect(average([...rows, ...others])).toEqual(average(others));
        }
    });
    test('negative or fractional scores do not enter the predicted total', () => {
        for (const bad of [{ points_for: -1 }, { points_against: 0.5 }]) {
            expect(average([{ ...first, ...bad }, ...others])).toEqual(average(others));
        }
    });
    const [opener, ...rest] = data.events['61'];
    const project = (game: SDVGame) => projectedSchedule([game, ...rest], '61', ratingsByTeam(data.summaries), null, Date.parse('2026-12-01T12:00:00Z'));
    test('an undated final cannot silently disappear from the season record', () => {
        expect(project({ ...opener, start_date: '' })).toBeNull();
    });
    test('a different season cannot contribute wins to this one', () => {
        expect(project({ ...opener, season: 2025 })).toBeNull();
    });
});

describe('expected wins = Σp on real schedules', () => {
    // 2026, as the page renders it on 2026-12-01: every regular-season final in, one game left each
    const s26 = season('2026');
    const now26 = Date.parse('2026-12-01T12:00:00Z');
    test.each([
        ['61', 'Georgia', 11, 1, 1, 0.681405],
        ['84', 'Indiana', 10, 2, 1, 0.597336],
        ['2426', 'Navy', 5, 6, 1, 0.500141],
    ])('2026 %s (%s)', (id, _name, w, l, n, sumP) => {
        const s = projectedSchedule(s26.events[id], id, ratingsByTeam(s26.summaries), scoringAverages(s26.splits), now26)!;
        expect([s.wins, s.losses, s.remaining.length, s.projected]).toEqual([w, l, n, n]);
        expect(s.expectedWins).toBeCloseTo(sumP, 4);
        expect(s.remaining.every((r) => r.score && Math.abs(r.score.team - r.score.opp - r.margin!) < 1e-9)).toBe(true);
    });

    // 2025 replayed as of 2025-10-13 (weeks 1-7 final), with the season's end-of-year ratings: a check of the arithmetic
    // on a real full schedule, not a backtest of the projection
    const s25 = season('2025');
    const now25 = Date.parse('2025-10-13T12:00:00Z');
    const splits25 = s25.splits.filter((r) => r.season_type === 2 && r.week <= 7);
    test.each([
        // Alabama's ninth game left is an FCS opponent (no rating): listed, with no projection, and out of Σp
        ['194', 'Ohio State', 6, 0, 8, 0, 6.43889, 8],
        ['333', 'Alabama', 5, 1, 8, 1, 4.337564, 5],
        ['2641', 'Texas Tech', 6, 0, 8, 0, 6.533522, 8],
    ])('2025 %s (%s) as of week 7', (id, _name, w, l, n, u, sumP, favourites) => {
        const s = projectedSchedule(s25.events[id], id, ratingsByTeam(s25.summaries), scoringAverages(splits25), now25)!;
        expect([s.wins, s.losses, s.projected, s.unprojected, s.remaining.length]).toEqual([w, l, n, u, n + u]);
        expect(s.expectedWins).toBeCloseTo(sumP, 4);
        expect(s.expectedWins).toBeCloseTo(s.remaining.reduce((a, r) => a + (r.p ?? 0), 0), 12);
        // the count of favourites is a different number: Alabama is favoured in 5 of 8 but expects 4.34 wins
        expect(s.remaining.filter((r) => r.margin! > 0).length).toBe(favourites);
    });

    test('a finished season has no game left and nothing expected', () => {
        const s = projectedSchedule(s25.events['194'], '194', ratingsByTeam(s25.summaries), null, Date.parse('2026-02-01T00:00:00Z'))!;
        expect([s.wins, s.losses, s.remaining.length, s.expectedWins, s.notPlayed]).toEqual([12, 2, 0, 0, 0]);
        expect(s.finals.at(-1)).toMatchObject({ post: true, opponent: 'Miami', result: 'L', site: 'neutral' });
    });
});

describe('the rows', () => {
    const s26 = season('2026');
    const ratings = ratingsByTeam(s26.summaries);
    test('the projection is the pregame page\'s, turned to the team\'s side', () => {
        // Navy is listed away at a neutral Army-Navy: the pregame margin is Army's (home) side
        const s = projectedSchedule(s26.events['2426'], '2426', ratings, null, Date.parse('2026-12-01T12:00:00Z'))!;
        const r = s.remaining[0];
        expect(r).toMatchObject({ opponent: 'Army', site: 'neutral', score: null });
        expect(r.margin).toBeCloseTo(-calculatePredictedPointMargin(ratings.get('2426')!.net, ratings.get('349')!.net, true)!, 12);
    });
    test('an unrated opponent is listed with no projection and left out of Σp', () => {
        const events = s26.events['61'].map((g) => (g.completed ? g : { ...g, away_id: 999999, away_team: 'Somewhere FCS' }));
        const s = projectedSchedule(events, '61', ratings, null, Date.parse('2026-12-01T12:00:00Z'))!;
        expect([s.projected, s.unprojected, s.expectedWins]).toEqual([0, 1, 0]);
        expect(s.remaining[0]).toMatchObject({ opp: null, margin: null, p: null });
    });
    test('a game left unfinished long after its start is neither final nor to play', () => {
        const events = s26.events['61'].map((g) => (g.completed ? g : { ...g, start_date: '2026-09-12T20:00:00.000Z' }));
        const s = projectedSchedule(events, '61', ratings, null, Date.parse('2026-12-01T12:00:00Z'))!;
        expect([s.remaining.length, s.notPlayed]).toEqual([0, 1]);
        // inside a day of its start it is still to play (a game in progress keeps its pregame projection)
        const live = s26.events['61'].map((g) => (g.completed ? g : { ...g, start_date: new Date(Date.parse('2026-12-01T12:00:00Z') - STALE_AFTER_MS + 60_000).toISOString() }));
        expect(projectedSchedule(live, '61', ratings, null, Date.parse('2026-12-01T12:00:00Z'))!.remaining).toHaveLength(1);
    });
    test('no panel for an unrated team', () => {
        expect(projectedSchedule(s26.events['61'], '61', new Map(), null, 0)).toBeNull();
    });
    test('home edge, by hand: home 0.20 vs away 0.10 off a neutral site', () => {
        // 40.3653 x 0.10 + 2.7625 = 6.79903 for the home team, -6.79903 for the away team; Phi(6.79903 / 17.1504) = 0.65411
        const g = { game_id: 1, week: 9, season_type: 'regular', start_date: '2026-12-05T20:00:00.000Z', completed: false, neutral_site: false, home_id: 10, home_team: 'Home U', away_id: 20, away_team: 'Away U' } as unknown as SDVGame;
        const r = new Map([['10', { net: 0.2, rank: 5 }], ['20', { net: 0.1, rank: 30 }]]);
        const now = Date.parse('2026-12-01T00:00:00Z');
        const home = projectedSchedule([g], '10', r, null, now)!.remaining[0];
        const away = projectedSchedule([g], '20', r, null, now)!.remaining[0];
        expect([home.site, away.site]).toEqual(['vs', 'at']);
        expect(home.margin).toBeCloseTo(6.79903, 5);
        expect(away.margin).toBeCloseTo(-6.79903, 5);
        expect(home.p).toBeCloseTo(0.65411, 4);
        expect(away.p).toBeCloseTo(1 - 0.65411, 4);
    });
    test('projected score splits the average total around the margin', () => {
        // total = (30 + 20) / 2 + (24 + 18) / 2 = 46; margin 6 -> 26-20
        expect(projectedScore(6, { pf: 30, pa: 18, games: 5 }, { pf: 24, pa: 20, games: 5 })).toEqual({ team: 26, opp: 20 });
        expect(projectedScore(60, { pf: 30, pa: 18, games: 5 }, { pf: 24, pa: 20, games: 5 })).toBeNull();
        expect(projectedScore(6, undefined, { pf: 24, pa: 20, games: 5 })).toBeNull();
    });
});

describe('scheduleSummary', () => {
    const s26 = season('2026');
    const ratings = ratingsByTeam(s26.summaries);
    test('games to play: Σp and the projected total', () => {
        const s = projectedSchedule(s26.events['61'], '61', ratings, null, Date.parse('2026-12-01T12:00:00Z'))!;
        expect(scheduleSummary('Georgia', s)).toBe('Georgia is 11-1 with 1 game to play. Expected wins in the 1 game with a projection: 0.68, the sum of the win probabilities, for a projected 11.7 wins.');
    });
    test('a finished season, and an unrated opponent', () => {
        const done = projectedSchedule(s26.events['61'], '61', ratings, null, Date.parse('2027-02-01T00:00:00Z'))!;
        expect(scheduleSummary('Georgia', { ...done })).toBe(`Georgia finished ${recordOf(done)}.`);
        const fcs = s26.events['61'].map((g) => (g.completed ? g : { ...g, away_id: 999999 }));
        expect(scheduleSummary('Georgia', projectedSchedule(fcs, '61', ratings, null, Date.parse('2026-12-01T12:00:00Z'))!)).toBe('Georgia is 11-1 with 1 game to play. 1 game against an unrated opponent has no projection and is not counted.');
        // with both kinds left, the total says it leaves the unrated game out
        const both = projectedSchedule([...s26.events['61'], { ...s26.events['61'].find((g) => !g.completed)!, game_id: 1, away_id: 999999 }], '61', ratings, null, Date.parse('2026-12-01T12:00:00Z'))!;
        expect(scheduleSummary('Georgia', both)).toBe('Georgia is 11-1 with 2 games to play. Expected wins in the 1 game with a projection: 0.68, the sum of the win probabilities, for a projected 11.7 wins before the unrated game. 1 game against an unrated opponent has no projection and is not counted.');
    });
});
