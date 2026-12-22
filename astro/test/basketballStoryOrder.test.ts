import { expect, test } from 'vitest';
import { matchesStory } from '../scripts/lib/basketball-order.mjs';
import { game } from './fixtures/basketball-order.json';

// NBA 401909281, projected from the three story tables and the two largest
// absolute WP changes in the same 486-play Data API read.
const summary = { home_score: 114, away_score: 121, n_periods: 4, periods_agree: true };
const periods = [
    { period: 1, home_pts: 27, away_pts: 31, home_cum: 27, away_cum: 31 },
    { period: 2, home_pts: 28, away_pts: 33, home_cum: 55, away_cum: 64 },
    { period: 3, home_pts: 33, away_pts: 31, home_cum: 88, away_cum: 95 },
    { period: 4, home_pts: 26, away_pts: 26, home_cum: 114, away_cum: 121 },
];
const changes = [
    { game_play_number: 411, wp_delta: -0.15766310691833496 },
    { game_play_number: 395, wp_delta: 0.15546917915344238 },
];
const moment = { rule: 'max_abs_wpa', order: 411, wpa: -0.15766310691833496 };

test('the story agrees with every period, the final and the signed swing on the original play', () => {
    const check = (m = moment, p = periods, s = summary) => matchesStory(game, changes, [s], p, [m]);
    expect(check(moment, [...periods].reverse())).toBe(true);
    expect(check({ ...moment, order: 395 })).toBe(false);
    expect(check({ ...moment, wpa: -moment.wpa })).toBe(false);
    expect(check({ ...moment, order: 395, wpa: changes[1].wp_delta })).toBe(false);
    expect(check(moment, periods.slice(1))).toBe(false);
    expect(check(moment, [{ ...periods[0], home_cum: 28 }, ...periods.slice(1)])).toBe(false);
    expect(check(moment, periods, { ...summary, away_score: 122 })).toBe(false);
    expect(matchesStory(game, changes, [], periods, [moment])).toBe(false);
});
