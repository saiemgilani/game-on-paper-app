import { describe, expect, test } from 'vitest';
import { isThinPlayerSeason, seasonFga, THIN_PLAYER_FGA } from '../src/utils/seo';

// The one rule the player page (noindex) and the player sitemap (left out) share: a past season under 10 FGA.
describe('thin player seasons', () => {
    test('the line: under 10 is thin, 10 is not; the current season never is', () => {
        expect(THIN_PLAYER_FGA).toBe(10);
        expect(isThinPlayerSeason(9, 2024, 2027)).toBe(true);
        expect(isThinPlayerSeason(10, 2024, 2027)).toBe(false);
        expect(isThinPlayerSeason(0, 2027, 2027)).toBe(false);
    });
    test('FGA: charted shots summed over a traded player\'s teams, or the box score when it is larger', () => {
        const m = seasonFga([
            { person_id: 1, attempts: 6 }, { person_id: 1, attempts: 5 },
            { person_id: '2', attempts: 3, fga_total: 262 },
            { person_id: 3, attempts: null, fga_total: null },
            { person_id: null, attempts: 50 },
            // a traded player whose rows carry his box-score total each: the larger, never doubled
            { person_id: 4, attempts: 2, fga_total: 40 }, { person_id: 4, attempts: 3, fga_total: 40 },
        ]);
        expect([...m]).toEqual([['1', 11], ['2', 262], ['3', 0], ['4', 40]]);
    });
});
