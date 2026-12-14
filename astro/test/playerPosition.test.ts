import { beforeEach, describe, expect, test, vi } from 'vitest';

// ACC-2026-0380: retrievePlayerPosition's reads, per league. Rows are Data API captures from 2026-12-14.
const rows = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', () => ({ retrieveRows: (...a: unknown[]) => rows(...a) }));

import { retrievePlayerPosition } from '../src/resources/nbaShots';

beforeEach(() => rows.mockReset());

describe('retrievePlayerPosition', () => {
    test("the pros: every rosters row of his by person id, the season's position else the nearest season's", async () => {
        // Jaden Ivey (1631093): nba_stats.rosters lists 2023-2025, no 2026 row
        rows.mockResolvedValue([{ season: 2023, position: 'G' }, { season: 2024, position: 'G' }, { season: 2025, position: 'G' }]);
        expect(await retrievePlayerPosition(2026, 1631093, 'nba')).toBe('G');
        expect(rows).toHaveBeenCalledWith('nba', 'rosters', { player_id: '1631093', select: 'season,position', limit: '200' }, expect.any(Number), true);
        rows.mockResolvedValue([{ season: 2026, position: 'F' }]);
        await retrievePlayerPosition(2026, 1630149, 'wnba');
        expect(rows.mock.lastCall?.slice(0, 3)).toEqual(['wnba', 'rosters', { player_id: '1630149', select: 'season,position', limit: '200' }]);
    });
    test("college: that season's ESPN player_box rows by athlete id", async () => {
        // Dailyn Swain (4848625), 2025-26: 36 rows, every one 'G'
        rows.mockResolvedValue(Array.from({ length: 36 }, () => ({ athlete_position_abbreviation: 'G' })));
        expect(await retrievePlayerPosition(2026, 4848625, 'mbb')).toBe('G');
        expect(rows).toHaveBeenCalledWith('mbb', 'player_box',
            { season: '2026', athlete_id: '4848625', select: 'athlete_position_abbreviation', limit: '100' }, expect.any(Number), true);
        rows.mockResolvedValue([]);
        expect(await retrievePlayerPosition(2022, 1, 'wbb')).toBeNull();
        expect(rows.mock.lastCall?.slice(0, 2)).toEqual(['wbb', 'player_box']);
    });
});
