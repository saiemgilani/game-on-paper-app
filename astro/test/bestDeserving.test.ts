import { describe, expect, test } from 'vitest';
import snapshot from '../src/static/cfb_best_deserving.json' with { type: 'json' };
import { BOARD_SIZE, cutAt, cutSegment, cutSummary, dualCards, standardize, weightOf, type Board, type BoardTeam } from '../src/utils/bestDeserving';

const board = snapshot as Board;
const { z, best, deserving } = standardize(board.teams);
const top = (key: 'best' | 'deserving') => new Set([...board.teams].sort((a, b) => b[key] - a[key]).slice(0, BOARD_SIZE).map((t) => t.team_id));

describe('the committed snapshot', () => {
    test('one row per FBS team, ids as strings, a whole as-of day', () => {
        expect(board.teams.length).toBeGreaterThanOrEqual(130);
        expect(new Set(board.teams.map((t) => t.team_id)).size).toBe(board.teams.length);
        for (const t of board.teams) {
            expect(typeof t.team_id).toBe('string');
            expect(Number.isFinite(t.best) && Number.isFinite(t.deserving)).toBe(true);
        }
        expect(board.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        // the last game counted (Eastern day) falls before the as-of cutoff
        expect(board.through).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(board.through! < board.as_of).toBe(true);
    });
});

describe('standardize', () => {
    test('each axis to mean 0 and sd 1, kept against its raw scale', () => {
        for (const k of ['x', 'y'] as const) {
            const v = z.map((p) => p[k]);
            const m = v.reduce((a, b) => a + b, 0) / v.length;
            expect(m).toBeCloseTo(0, 10);
            expect(Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length)).toBeCloseTo(1, 10);
        }
        const t = board.teams[0];
        expect(z[0].x * best.sd + best.m).toBeCloseTo(t.best, 10);
        expect(z[0].y * deserving.sd + deserving.m).toBeCloseTo(t.deserving, 10);
    });
});

describe('cutAt', () => {
    test('all the weight on one axis keeps that axis\'s top 12', () => {
        expect(cutAt(z, 1).inIds).toEqual(top('deserving'));
        expect(cutAt(z, 0).inIds).toEqual(top('best'));
    });
    test('the line separates: every team in scores above it, every team out below', () => {
        for (const w of [0, 0.25, 0.5, 0.75, 1]) {
            const { inIds, t } = cutAt(z, w);
            expect(inIds.size).toBe(BOARD_SIZE);
            for (const p of z) expect(w * p.y + (1 - w) * p.x > t).toBe(inIds.has(p.team_id));
        }
    });
    test('fewer teams than the board keeps them all, with the line under the last', () => {
        const { inIds, t } = cutAt(z.slice(0, 3), 0.5);
        expect(inIds.size).toBe(3);
        for (const p of z.slice(0, 3)) expect(0.5 * p.y + 0.5 * p.x).toBeGreaterThan(t);
    });
});

describe('cutSegment', () => {
    test('two points on the square\'s edges that solve the line', () => {
        for (const w of [0, 0.3, 0.5, 0.8, 1]) {
            const seg = cutSegment(w, 0.4, -3, 3)!;
            expect(seg).not.toBeNull();
            for (const [x, y] of seg) {
                expect(w * y + (1 - w) * x).toBeCloseTo(0.4, 9);
                expect(Math.min(Math.abs(x + 3), Math.abs(x - 3), Math.abs(y + 3), Math.abs(y - 3))).toBeCloseTo(0, 9);
            }
            expect(seg[0]).not.toEqual(seg[1]);
        }
        expect(cutSegment(0, 0.4, -3, 3)).toEqual([[0.4, -3], [0.4, 3]]); // Best only: vertical
        expect(cutSegment(1, 0.4, -3, 3)).toEqual([[-3, 0.4], [3, 0.4]]); // Most Deserving only: horizontal
    });
    test('a line that misses the square draws nothing', () => {
        expect(cutSegment(0.5, 10, -3, 3)).toBeNull();
    });
});

test('weightOf and cutSummary', () => {
    expect([weightOf(-5), weightOf(50), weightOf(120)]).toEqual([0, 0.5, 1]);
    expect(cutSummary(0, "the committee's field")).toBe("The line keeps exactly the committee's field.");
    expect(cutSummary(1, 'the projected field')).toBe('1 team above the line is not in the projected field.');
    expect(cutSummary(3, 'the projected field')).toBe('3 teams above the line are not in the projected field.');
});

describe("dualCards ('cfb-best-deserving-cards')", () => {
    test("the board's equal-weight order: its first 12 are the 50% cut, in descending blend", () => {
        const cards = dualCards(board.teams, 25);
        expect(cards).toHaveLength(25);
        expect(new Set(cards.slice(0, BOARD_SIZE).map((c) => c.team_id))).toEqual(cutAt(z, 0.5).inIds);
        const blend = new Map(z.map((p) => [p.team_id, p.x + p.y]));
        for (let i = 1; i < cards.length; i++) expect(blend.get(cards[i - 1].team_id)!).toBeGreaterThanOrEqual(blend.get(cards[i].team_id)!);
    });
    test('each rank is 1 + the teams above it on that axis, so the top value is #1 and a tie shares a rank', () => {
        for (const c of dualCards(board.teams, 25)) {
            expect(c.bestRank).toBe(1 + board.teams.filter((t) => t.best > c.best).length);
            expect(c.deservingRank).toBe(1 + board.teams.filter((t) => t.deserving > c.deserving).length);
        }
        const tied: BoardTeam[] = [
            { team_id: 'a', best: 10, deserving: 2, record: [10, 2] },
            { team_id: 'b', best: 10, deserving: 1, record: [9, 3] },
            { team_id: 'c', best: 5, deserving: 3, record: [11, 1] },
        ];
        expect(dualCards(tied, 3).map((c) => [c.team_id, c.bestRank, c.deservingRank])).toEqual([['a', 1, 2], ['c', 3, 1], ['b', 1, 3]]);
        expect(dualCards(tied, 1)).toHaveLength(1);
        // tied as printed: 7.001 and 6.999 both read +7.00, so they share #1
        const printed: BoardTeam[] = [{ ...tied[0], best: 7.001 }, { ...tied[1], best: 6.999 }];
        expect(dualCards(printed, 2).map((c) => c.bestRank)).toEqual([1, 1]);
    });
});
