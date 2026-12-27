/** A college team's roster moves since the season before ('bball-roster-moves', ACC-2026-0525), rebuilt nightly in season. Strict. */
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import { ROSTER_MOVE_COLUMNS, type RosterMoveRow } from '../utils/rosterMoves';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';

export const retrieveRosterMoves = (league: BasketballLeague, season: number, teamId: number): Promise<RosterMoveRow[]> =>
    retrieveRowsFrom<RosterMoveRow>(BASKETBALL[league].gamesSource, 'roster_moves', { season: String(season), team_id: String(teamId), select: ROSTER_MOVE_COLUMNS, limit: '100' }, 6 * 60 * 60, true, NBA_READ_TIMEOUT_MS);
