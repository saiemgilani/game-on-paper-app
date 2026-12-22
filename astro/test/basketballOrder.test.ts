import { expect, test } from 'vitest';
import { verifyFinal } from '../scripts/lib/basketball-order.mjs';
import { game, plays, wp } from './fixtures/basketball-order.json';

test('NBA 401909281 restores scoring order while retaining the original play keys', () => {
    expect(verifyFinal(game, plays, [...wp].reverse(), plays)).toEqual({ passed: true, rows: 3, before: 1, after: 0 });
});

test('a missing, ambiguous or changed play cannot certify an ordered feed', () => {
    const [a, b, last] = plays;
    const unrepaired = plays.map(r => ({ ...r, order_index: r.game_play_number }));
    expect(verifyFinal(game, unrepaired, wp, plays)).toMatchObject({ passed: false, after: 1 });
    const duplicate = [a, { ...b, order_index: a.order_index }, last];
    expect(verifyFinal(game, duplicate, wp, plays).passed).toBe(false);
    expect(verifyFinal(game, plays, wp.slice(1), plays).passed).toBe(false);
    expect(verifyFinal(game, plays, [wp[1], wp[1], wp[2]], plays).passed).toBe(false);
    expect(verifyFinal(game, plays, wp, [b, b, last]).passed).toBe(false);
    expect(verifyFinal(game, plays, wp, [a, { ...b, away_score: 18 }, last]).passed).toBe(false);
    expect(verifyFinal({ ...game, away_score: 120 }, plays, wp, plays).passed).toBe(false);
    expect(verifyFinal({ ...game, status_type_completed: 'false' }, plays, wp, plays).passed).toBe(false);
});
