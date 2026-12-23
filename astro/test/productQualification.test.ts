import { describe, expect, test } from 'vitest';
import { collegeRegularReport } from '../scripts/lib/basketball-season-report.mjs';
import { coachReport, predictionReport, trackedSeason } from '../scripts/lib/product-qualification.mjs';
import { predictionKey } from '../src/utils/predictionScores';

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
    test('an empty first season is distinct from missing or malformed metadata', () => {
        expect(trackedSeason('wnba', new Date('2026-12-23'))).toBe(2027);
        expect(trackedSeason('nfl', new Date('2027-01-15'))).toBe(2026);
        expect(report([])).toMatchObject({ scored: 0, brier: null });
        for (const bad of [null, [{}], [key, key], [{ ...key, name: 'other' }]]) {
            expect(() => report(bad)).toThrow();
        }
        for (const edit of [{ league: 'wbb' }, { season: 2026 }, { pHome: 1.02 }, { margin: NaN },
            { kickoff: 'bad' }, { final: { home: 1, away: 0, at: row.at } }]) {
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

    test('a college-only check requests all three controls and blocks missing provenance', async () => {
        const tables: string[] = [];
        const check = await collegeRegularReport('wbb', 2027, 2027, {}, async (path: string) => {
            tables.push(path.split('?')[0]);
            return { status: 200, body: { data: [], next: null, count: 0 } };
        });
        expect(tables).toEqual(['wbb/schedule', 'wbb/ncaa_rapm', 'wbb/coach_seasons']);
        expect(check.incomplete).toBe(true);
        expect(coachReport(check).state).toBe('unavailable');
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
