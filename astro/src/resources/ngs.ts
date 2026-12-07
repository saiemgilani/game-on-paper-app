// The Data API reads behind the NFL Next Gen Stats boards (utils/ngs.ts, 'nfl-ngs'). Strict: a failed read throws, so the
// page can tell an outage from an empty board and keep the outage out of the cache.
import { retrieveRows } from './sdv';
import type { NgsBoard } from '../utils/ngs';

const TTL = 60 * 60 * 6;

/** A board's rows: the season's (week 0, regular season) or one week's (preseason rows are dropped by utils/ngs.ts ngsRows). */
export function retrieveNgsRows(board: NgsBoard, season: number, week: number | null): Promise<Record<string, any>[]> {
    const select = ['season_type', 'team_id', 'player_gsis_id', 'player_display_name', 'player_position', ...board.columns.map((c) => c.key)].join(',');
    const query: Record<string, string> = week === null
        ? { season: String(season), week: '0', season_type: 'REG', select, limit: '500' }
        : { season: String(season), week: String(week), select, limit: '500' };
    return retrieveRows('nfl', board.table, query, TTL, true);
}

/** The weeks a board has rows for in a season, regular season and postseason, in order. */
export async function retrieveNgsWeeks(board: NgsBoard, season: number): Promise<number[]> {
    const rows = await retrieveRows<{ week: number; season_type: string }>('nfl', board.table,
        { season: String(season), week__gte: '1', select: 'week,season_type', limit: '5000' }, TTL, true);
    return [...new Set(rows.filter((r) => r.season_type !== 'PRE').map((r) => r.week))].sort((a, b) => a - b);
}

/** nfl.team_info by its nflverse_team_id (NGS's team_id, zero-padded): the abbreviation and the ESPN id the team pages use. */
export async function retrieveNgsTeams(): Promise<Map<number, { abbr: string; espnId: string }>> {
    const rows = await retrieveRows<{ team_id: number; abbreviation: string; nflverse_team_id: number | null }>('nfl', 'team_info',
        { select: 'team_id,abbreviation,nflverse_team_id', limit: '100' }, 60 * 60 * 24 * 7, true);
    return new Map(rows.filter((t) => t.nflverse_team_id != null).map((t) => [Number(t.nflverse_team_id), { abbr: t.abbreviation, espnId: String(t.team_id) }]));
}
