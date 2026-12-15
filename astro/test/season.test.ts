import { describe, expect, it } from 'vitest';
import { footballSeason, METRIC_SEASON_RELEASE } from '../src/utils/season';
import { CURRENT_YEAR, LAST_YEAR, METRIC_YEAR } from '../src/utils/constants';

// ACC-2026-0243: the football season constants come from the date, flipping on August 20 (UTC).
describe('footballSeason', () => {
    it.each([
        ['2026-12-14T12:00:00Z', 2026], // bowl season: still 2026
        ['2027-01-11T23:00:00Z', 2026], // the January title game belongs to the 2026 season
        ['2027-02-14T23:30:00Z', 2026], // the Super Bowl too
        ['2027-07-31T12:00:00Z', 2026], // the offseason keeps the last full season
        ['2027-08-19T23:59:59Z', 2026], // the last second before the flip
        ['2027-08-20T00:00:00Z', 2027], // the flip
        ['2027-08-28T18:00:00Z', 2027], // week 0
        ['2027-09-06T18:00:00Z', 2027], // week 1
        ['2027-12-31T23:59:59Z', 2027],
        ['2028-01-01T00:00:00Z', 2027],
    ])('%s is the %i season', (iso, season) => {
        expect(footballSeason(new Date(iso))).toBe(season);
    });

    it('flips on the UTC date, not the local one', () => {
        // 8:30 PM US Eastern on August 19 is already August 20 in UTC
        expect(footballSeason(new Date('2027-08-19T20:30:00-04:00'))).toBe(2027);
    });
});

describe('METRIC_YEAR keeps the last full season until its release date (September 21, UTC)', () => {
    it.each([
        ['2027-08-31T12:00:00Z', 2027, 2026], // week 1: the new season is open, its metrics are not released
        ['2027-09-20T23:59:59Z', 2027, 2026],
        ['2027-09-21T00:00:00Z', 2027, 2027], // released
        ['2028-01-10T00:00:00Z', 2027, 2027], // the title game: both stay
    ])('%s: season %i, metrics %i', (iso, season, metrics) => {
        expect(footballSeason(new Date(iso))).toBe(season);
        expect(footballSeason(new Date(iso), METRIC_SEASON_RELEASE)).toBe(metrics);
    });
});

describe('season constants', () => {
    // vitest.config.ts pins the build date to 2026-12-14 (the define astro.config.mjs sets from the build's clock):
    // the pages render exactly as the 2026 literals did
    it('are the 2026 season on the pinned build date', () => {
        expect(CURRENT_YEAR).toBe(2026);
        expect(LAST_YEAR).toBe(2025);
        expect(METRIC_YEAR).toBe(2026);
    });
});
