import { describe, expect, test } from 'vitest';
import { calculateSpiceLevel, SPICE_LABEL, SPICE_WHEN, SpiceLevel } from '../src/utils/misc';

// G12, Akshay's sign-off note: "add tests that the border logic works as the
// scoreboard states it". The scoreboard's legend (SchedulePage.astro) says:
//   Gray - normal | Green - close game late | Yellow - upset watch |
//   Orange - ranked opponents + close game late | Red - FCS upset
// (Green's and Orange's margins and clocks are SPICE_WHEN's words, pinned at the end.)
// Each block below pins one of those claims to calculateSpiceLevel, plus the
// order the checks run in when a game qualifies for more than one colour.

const FBS = '8'; // SEC
const FCS = '20'; // not in FBS_CONFERENCES

type Side = { score: number; rank?: number; conf?: string };
function game(opts: {
    period: number; clock: number; home: Side; away: Side;
    name?: string; completed?: boolean; detail?: string;
}): any {
    const competitor = (s: Side, id: string) => ({
        id,
        score: String(s.score),
        team: { id, conferenceId: s.conf ?? FBS },
        curatedRank: { current: s.rank ?? 99 },
    });
    return {
        id: '1',
        status: {
            period: opts.period,
            clock: opts.clock,
            type: {
                name: opts.name ?? 'STATUS_IN_PROGRESS',
                completed: opts.completed ?? false,
                detail: opts.detail ?? 'in progress',
            },
        },
        // competitors[0] is home, [1] away (ESPN's order, as GameThumb reads it)
        competitions: [{ competitors: [competitor(opts.home, '10'), competitor(opts.away, '20')] }],
    };
}
const MIN = 60;

describe('Gray - normal', () => {
    test('a scheduled, final, cancelled or postponed game is never spiced, however close', () => {
        const close = { home: { score: 21, rank: 3 }, away: { score: 20, rank: 4 } };
        expect(calculateSpiceLevel(game({ ...close, period: 0, clock: 0, name: 'STATUS_SCHEDULED' }))).toBe(SpiceLevel.BELL);
        expect(calculateSpiceLevel(game({ ...close, period: 4, clock: 0, name: 'STATUS_FINAL', completed: true }))).toBe(SpiceLevel.BELL);
        expect(calculateSpiceLevel(game({ ...close, period: 4, clock: 2 * MIN, detail: 'Canceled' }))).toBe(SpiceLevel.BELL);
        expect(calculateSpiceLevel(game({ ...close, period: 4, clock: 2 * MIN, detail: 'Postponed' }))).toBe(SpiceLevel.BELL);
    });

    test('garbage time is gray even for an FCS team ahead: >38 in Q2, >28 in Q3, >22 in Q4', () => {
        const fcsRout = (period: number, margin: number) =>
            calculateSpiceLevel(game({ period, clock: 2 * MIN, home: { score: margin, conf: FCS }, away: { score: 0 } }));
        expect(fcsRout(2, 39)).toBe(SpiceLevel.BELL);
        expect(fcsRout(3, 29)).toBe(SpiceLevel.BELL);
        expect(fcsRout(4, 23)).toBe(SpiceLevel.BELL);
        // one point inside each threshold is not garbage time
        expect(fcsRout(4, 22)).toBe(SpiceLevel.REAPER);
    });

    test('a close game early, or late but not close, stays gray', () => {
        expect(calculateSpiceLevel(game({ period: 1, clock: 12 * MIN, home: { score: 7 }, away: { score: 7 } }))).toBe(SpiceLevel.BELL);
        expect(calculateSpiceLevel(game({ period: 4, clock: 10 * MIN, home: { score: 21 }, away: { score: 17 } }))).toBe(SpiceLevel.BELL);
        expect(calculateSpiceLevel(game({ period: 4, clock: 3 * MIN, home: { score: 38 }, away: { score: 17 } }))).toBe(SpiceLevel.BELL);
    });
});

describe('Green - close game late', () => {
    test('one score (<= 8) inside the last 8:00 of the 4th quarter', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 4 * MIN, home: { score: 24 }, away: { score: 17 } }))).toBe(SpiceLevel.SERRANO);
        expect(calculateSpiceLevel(game({ period: 4, clock: 7 * MIN, home: { score: 10 }, away: { score: 14 } }))).toBe(SpiceLevel.SERRANO);
    });

    test('the end of the first half is not late (2026-12-04, ACC-2026-0139): a 1-point game at 3:38 of the 2nd', () => {
        expect(calculateSpiceLevel(game({ period: 2, clock: 3 * MIN + 38, home: { score: 10 }, away: { score: 9 } }))).toBe(SpiceLevel.BELL);
        // ranked or not
        expect(calculateSpiceLevel(game({ period: 2, clock: 3 * MIN + 38, home: { score: 10, rank: 3 }, away: { score: 9, rank: 7 } }))).toBe(SpiceLevel.BELL);
    });

    test('two scores (9-16) count while there are 2:00 left to score twice', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 3 * MIN, home: { score: 30 }, away: { score: 16 } }))).toBe(SpiceLevel.SERRANO);
        expect(calculateSpiceLevel(game({ period: 4, clock: 1 * MIN, home: { score: 30 }, away: { score: 16 } }))).toBe(SpiceLevel.BELL);
    });

    test('a one-possession game in the final minute is still green', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 30, home: { score: 20 }, away: { score: 17 } }))).toBe(SpiceLevel.SERRANO);
    });

    test('overtime is late', () => {
        expect(calculateSpiceLevel(game({ period: 5, clock: 0, home: { score: 27 }, away: { score: 27 } }))).toBe(SpiceLevel.SERRANO);
    });

    test('every overtime period is late, at any clock (2OT, 3OT; an NFL OT runs a 10:00 clock)', () => {
        expect(calculateSpiceLevel(game({ period: 6, clock: 0, home: { score: 34 }, away: { score: 34 } }))).toBe(SpiceLevel.SERRANO);
        expect(calculateSpiceLevel(game({ period: 7, clock: 0, home: { score: 36 }, away: { score: 38 } }))).toBe(SpiceLevel.SERRANO);
        expect(calculateSpiceLevel(game({ period: 6, clock: 10 * MIN, home: { score: 23 }, away: { score: 20 } }))).toBe(SpiceLevel.SERRANO);
        expect(calculateSpiceLevel(game({ period: 7, clock: 9 * MIN, home: { score: 30 }, away: { score: 27, rank: 4 } }))).toBe(SpiceLevel.SERRANO);
        // an NFL overtime, mid-period
        expect(calculateSpiceLevel(game({ period: 5, clock: 6 * MIN, home: { score: 20 }, away: { score: 17 } }), 'nfl')).toBe(SpiceLevel.SERRANO);
    });

    test('an overtime between periods or delayed is still late (any overtime period, whatever its status)', () => {
        for (const name of ['STATUS_END_PERIOD', 'STATUS_DELAYED']) {
            expect(calculateSpiceLevel(game({ period: 6, clock: 0, name, home: { score: 31 }, away: { score: 31 } }))).toBe(SpiceLevel.SERRANO);
        }
    });

    test('an overtime between two ranked teams is Green, not Orange (Orange is the 4th quarter only), whatever its clock', () => {
        expect(calculateSpiceLevel(game({ period: 5, clock: 0, home: { score: 24, rank: 4 }, away: { score: 21, rank: 11 } }))).toBe(SpiceLevel.SERRANO);
        expect(calculateSpiceLevel(game({ period: 6, clock: 5 * MIN, home: { score: 24, rank: 4 }, away: { score: 21, rank: 11 } }))).toBe(SpiceLevel.SERRANO);
    });

    test('the end of regulation (Q4 0:00) is not late, as before', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 0, name: 'STATUS_END_PERIOD', home: { score: 24 }, away: { score: 24 } }))).toBe(SpiceLevel.BELL);
    });

    test('the 8:00 line: 8:01 left in the 4th is not late, 8:00 is', () => {
        const at = (clock: number) => calculateSpiceLevel(game({ period: 4, clock, home: { score: 24 }, away: { score: 21 } }));
        expect(at(8 * MIN + 1)).toBe(SpiceLevel.BELL);
        expect(at(8 * MIN)).toBe(SpiceLevel.SERRANO);
    });

    test('one ranked team is still green late (the yellow check needs 3rd/4th quarter, <= 7:30)', () => {
        // 7:45 of the 4th: late, but the ranked-upset window (<= 7:30) is not open yet, so green
        expect(calculateSpiceLevel(game({ period: 4, clock: 7 * MIN + 45, home: { score: 14, rank: 5 }, away: { score: 10 } }))).toBe(SpiceLevel.SERRANO);
    });
});

describe('Orange - ranked opponents + close game late', () => {
    test('both teams ranked, close, late', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 3 * MIN, home: { score: 24, rank: 4 }, away: { score: 21, rank: 11 } }))).toBe(SpiceLevel.GHOST);
    });

    test('both ranked but not late is not orange', () => {
        expect(calculateSpiceLevel(game({ period: 3, clock: 10 * MIN, home: { score: 24, rank: 4 }, away: { score: 21, rank: 11 } }))).toBe(SpiceLevel.BELL);
    });

    test('ranked means curatedRank <= 25', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 3 * MIN, home: { score: 24, rank: 25 }, away: { score: 21, rank: 1 } }))).toBe(SpiceLevel.GHOST);
        // 26 is unranked, so this is ranked v unranked (yellow, which runs first)
        expect(calculateSpiceLevel(game({ period: 4, clock: 3 * MIN, home: { score: 24, rank: 26 }, away: { score: 21, rank: 1 } }))).toBe(SpiceLevel.CAYENNE);
    });
});

describe('Yellow - Upset watch', () => {
    test('ranked v unranked within one or two scores, 3rd/4th quarter, <= 7:30 left', () => {
        expect(calculateSpiceLevel(game({ period: 3, clock: 6 * MIN, home: { score: 17, rank: 8 }, away: { score: 20 } }))).toBe(SpiceLevel.CAYENNE);
        expect(calculateSpiceLevel(game({ period: 4, clock: 7 * MIN, home: { score: 10 }, away: { score: 14, rank: 2 } }))).toBe(SpiceLevel.CAYENNE);
    });

    test('outside the window it is not yellow: 7:31 left, or a three-score game', () => {
        expect(calculateSpiceLevel(game({ period: 3, clock: 7 * MIN + 31, home: { score: 17, rank: 8 }, away: { score: 20 } }))).toBe(SpiceLevel.BELL);
        expect(calculateSpiceLevel(game({ period: 3, clock: 6 * MIN, home: { score: 3, rank: 8 }, away: { score: 20 } }))).toBe(SpiceLevel.BELL);
    });

    // Decided Nov 17 (on #360): the logic stays, and yellow is labelled "Upset
    // watch". The check never asks who leads, so a ranked team AHEAD of an
    // unranked one by a score is yellow too.
    test('current behaviour: a ranked team leading an unranked one by 8 is yellow', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 6 * MIN, home: { score: 28, rank: 3 }, away: { score: 20 } }))).toBe(SpiceLevel.CAYENNE);
    });

    test('yellow outranks green: ranked v unranked, close and late in the 4th', () => {
        expect(calculateSpiceLevel(game({ period: 4, clock: 2 * MIN, home: { score: 21, rank: 6 }, away: { score: 24 } }))).toBe(SpiceLevel.CAYENNE);
    });
});

describe('Red - FCS upset', () => {
    test('an FCS team ahead of an FBS team after the first 7:30, home or away', () => {
        expect(calculateSpiceLevel(game({ period: 2, clock: 10 * MIN, home: { score: 14, conf: FCS }, away: { score: 7 } }))).toBe(SpiceLevel.REAPER);
        expect(calculateSpiceLevel(game({ period: 3, clock: 10 * MIN, home: { score: 7 }, away: { score: 14, conf: FCS } }))).toBe(SpiceLevel.REAPER);
    });

    test('the FBS team ahead is not red', () => {
        expect(calculateSpiceLevel(game({ period: 3, clock: 10 * MIN, home: { score: 21 }, away: { score: 14, conf: FCS } }))).toBe(SpiceLevel.BELL);
    });

    test('the first 7:30 of the game is never red', () => {
        expect(calculateSpiceLevel(game({ period: 1, clock: 8 * MIN, home: { score: 7, conf: FCS }, away: { score: 0 } }))).toBe(SpiceLevel.BELL);
    });

    // Sourcery on #360: "FCS leading" used >= / <=, so a tie counted as the
    // FCS team leading and a 0-0 FBS-FCS game with 7:29 left in the 1st was red.
    test('a tied FBS-FCS game is not red: the FCS team must be strictly ahead', () => {
        expect(calculateSpiceLevel(game({ period: 1, clock: 7 * MIN, home: { score: 0, conf: FCS }, away: { score: 0 } }))).toBe(SpiceLevel.BELL);
        expect(calculateSpiceLevel(game({ period: 3, clock: 10 * MIN, home: { score: 14 }, away: { score: 14, conf: FCS } }))).toBe(SpiceLevel.BELL);
        // tied late is still a close game late: green, not red
        expect(calculateSpiceLevel(game({ period: 4, clock: 2 * MIN, home: { score: 17, conf: FCS }, away: { score: 17 } }))).toBe(SpiceLevel.SERRANO);
        // one point is enough
        expect(calculateSpiceLevel(game({ period: 3, clock: 10 * MIN, home: { score: 14 }, away: { score: 15, conf: FCS } }))).toBe(SpiceLevel.REAPER);
    });

    test('two FCS teams, or two FBS teams, are never red', () => {
        expect(calculateSpiceLevel(game({ period: 3, clock: 10 * MIN, home: { score: 14, conf: FCS }, away: { score: 7, conf: FCS } }))).toBe(SpiceLevel.BELL);
    });

    test('red outranks green, and yellow outranks red', () => {
        // FCS ahead, close and late: red, not green
        expect(calculateSpiceLevel(game({ period: 4, clock: 2 * MIN, home: { score: 17, conf: FCS }, away: { score: 14 } }))).toBe(SpiceLevel.REAPER);
        // FCS ahead of a RANKED FBS team in the yellow window: yellow runs first
        expect(calculateSpiceLevel(game({ period: 4, clock: 6 * MIN, home: { score: 17, conf: FCS }, away: { score: 14, rank: 9 } }))).toBe(SpiceLevel.CAYENNE);
    });
});

describe('SPICE_LABEL: the words for each colour', () => {
    test('every level that draws a coloured border has words; gray and the test level have none', () => {
        expect(SPICE_LABEL).toEqual({
            testing: null,
            none: null,
            'close-late': 'Close late',
            'ranked-upset': 'Upset watch',
            'ranked-close-late': 'Ranked, close late',
            'fcs-upset': 'FCS upset',
        });
    });

    // SPICE_WHEN's Green and Orange rows, second by second: the last 8:00 of the 4th quarter (and its 0:00, not late)
    // and a 10:00 (NFL) overtime, every margin up to garbage time; a college overtime has no clock (0:00, or a 15:00
    // that clock % 900 reads the same)
    const lateWindow = function* () {
        for (const [period, last] of [[4, 8 * MIN], [5, 10 * MIN]]) {
            for (let clock = 0; clock <= last; clock++) for (let margin = 0; margin <= 22; margin++) yield { period, clock, margin };
        }
        for (const period of [5, 6, 7]) for (const clock of [0, 15 * MIN]) for (let margin = 0; margin <= 22; margin++) yield { period, clock, margin };
    };
    // the Green row: "the last 8:00 of the 4th quarter or overtime, within 16 points (two scores); inside the last 2:00,
    // within 8 (one score); inside the last 1:00, or in a college overtime, within 7"
    const twoMinuteRule = (clock: number, margin: number) => clock % (15 * MIN) >= 2 * MIN && margin <= 16 || clock % (15 * MIN) >= MIN && margin <= 8;
    const closeLate = (period: number, clock: number, margin: number) =>
        (period > 4 || clock > 0) && (twoMinuteRule(clock, margin) || margin <= 7);

    test("the Green row's margins and clocks are calculateSpiceLevel's (two unranked FBS teams)", () => {
        for (const words of ['last 8:00 of the 4th quarter or overtime', 'within 16 points', 'last 2:00, within 8', 'last 1:00, or in a college overtime, within 7']) {
            expect(SPICE_WHEN[SpiceLevel.SERRANO]).toContain(words);
        }
        for (const { period, clock, margin } of lateWindow()) {
            expect(calculateSpiceLevel(game({ period, clock, home: { score: 20 + margin }, away: { score: 20 } })), `Q${period} ${clock}s, +${margin}`)
                .toBe(closeLate(period, clock, margin) ? SpiceLevel.SERRANO : SpiceLevel.BELL);
        }
    });

    test("the Orange row's: Green's rule in the 4th quarter with 1:00 or more left; inside the last 1:00, and in overtime, Green", () => {
        expect(SPICE_WHEN[SpiceLevel.GHOST]).toBe(': the same, in the 4th quarter with 1:00 or more left; inside the last 1:00, and in overtime, the Green rule applies');
        for (const { period, clock, margin } of lateWindow()) {
            const orange = period === 4 && clock > 0 && twoMinuteRule(clock, margin);
            expect(calculateSpiceLevel(game({ period, clock, home: { score: 20 + margin, rank: 5 }, away: { score: 20, rank: 12 } })), `Q${period} ${clock}s, +${margin}`)
                .toBe(orange ? SpiceLevel.GHOST : closeLate(period, clock, margin) ? SpiceLevel.SERRANO : SpiceLevel.BELL);
        }
    });
});
