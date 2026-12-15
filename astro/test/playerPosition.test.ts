import { beforeEach, describe, expect, test, vi } from 'vitest';

// ACC-2026-0380: retrievePlayerPosition's reads, per league. Rows are Data API captures from 2026-12-14.
const rows = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: (...a: unknown[]) => rows(...a),
}));

import { retrievePlayerPosition } from '../src/resources/nbaShots';
import { NBA_READ_TIMEOUT_MS } from '../src/resources/nbaGames';

beforeEach(() => rows.mockReset());
const schema = (s: string) => expect.objectContaining({ schema: s });

describe('retrievePlayerPosition', () => {
    test("the pros: every rosters row of his by person id, the season's position else the nearest season's, read under the timeout", async () => {
        // Jaden Ivey (1631093): nba_stats.rosters lists 2023-2025, no 2026 row
        rows.mockResolvedValue([{ season: 2023, position: 'G' }, { season: 2024, position: 'G' }, { season: 2025, position: 'G' }]);
        expect(await retrievePlayerPosition(2026, 1631093, 'nba')).toBe('G');
        expect(rows).toHaveBeenCalledWith(schema('nba_stats'), 'rosters', { player_id: '1631093', select: 'season,position', limit: '200' },
            expect.any(Number), true, NBA_READ_TIMEOUT_MS);
        rows.mockResolvedValue([{ season: 2026, position: 'F' }]);
        await retrievePlayerPosition(2026, 1630149, 'wnba');
        expect(rows.mock.lastCall?.slice(0, 3)).toEqual([schema('wnba_stats'), 'rosters', { player_id: '1630149', select: 'season,position', limit: '200' }]);
    });
    test('the pros: the nearest season wins over the first row, whatever order the rows come in', async () => {
        rows.mockResolvedValue([{ season: 2021, position: 'G' }, { season: 2025, position: 'F' }, { season: 2019, position: 'C' }]);
        expect(await retrievePlayerPosition(2026, 1, 'nba')).toBe('F');
        expect(await retrievePlayerPosition(2020, 1, 'nba')).toBe('C'); // 2019 and 2021 are as near: the earlier
        rows.mockResolvedValue([{ season: 2024, position: 'F' }, { season: 2026, position: 'F-C' }, { season: 2025, position: 'C' }]);
        expect(await retrievePlayerPosition(2026, 1, 'nba')).toBe('F-C');
    });
    test("college: that season's ESPN player_box rows by athlete id", async () => {
        // Dailyn Swain (4848625), 2025-26: 36 rows, every one 'G'
        rows.mockResolvedValue(Array.from({ length: 36 }, () => ({ athlete_position_abbreviation: 'G' })));
        expect(await retrievePlayerPosition(2026, 4848625, 'mbb')).toBe('G');
        expect(rows).toHaveBeenCalledWith(schema('mbb'), 'player_box',
            { season: '2026', athlete_id: '4848625', select: 'athlete_position_abbreviation', limit: '100' }, expect.any(Number), true, NBA_READ_TIMEOUT_MS);
        rows.mockResolvedValue([]);
        expect(await retrievePlayerPosition(2022, 1, 'wbb')).toBeNull();
        expect(rows.mock.lastCall?.slice(0, 2)).toEqual([schema('wbb'), 'player_box']);
    });
});
