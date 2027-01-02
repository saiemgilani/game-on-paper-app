/** The Data API reads behind weekly tendencies ('football-weekly-tendencies'): a season of team game logs, and for college the FBS teams. */
import type { RoomTeamRow } from '../utils/positionRooms';
import { leagueSource } from '../utils/league';
import { TENDENCY_COUNTS, type TendencyGameRow } from '../utils/weeklyTendencies';
import { withDeadline } from './footballBestGames';
import { readSeason, retrieveListTeams } from './playerScores';
import { retrieveRowsFrom } from './sdv';

const KEYS = 'game_id,season_type,week', COUNTS = TENDENCY_COUNTS.join(','), LIMIT = 5000;

/** Null before the season's first game. */
export async function retrieveTendencyGames(league: 'cfb' | 'nfl', season: number): Promise<{ rows: TendencyGameRow[]; teams: RoomTeamRow[] | null } | null> {
    if (league === 'cfb') {
        const [rows, teams] = await Promise.all([readSeason<TendencyGameRow>('adv_team_gamelog', season, `${KEYS},team_id,team,${COUNTS}`, {}, LIMIT), retrieveListTeams(season)]);
        if (!rows.length) return null;
        if (!teams.length) throw new Error(`the ${season} team list answered without rows`);
        return { rows, teams };
    }
    const read = await withDeadline(retrieveRowsFrom<Omit<TendencyGameRow, 'team_id' | 'team'> & { pos_team_id: number; pos_team: string }>(leagueSource('nfl'), 'adv_team',
        { season: String(season), select: `${KEYS},pos_team_id,pos_team,${COUNTS}`, limit: String(LIMIT) }, 24 * 60 * 60, true, 12_000), 14_000, `the ${season} NFL team game log read`);
    if (read.length >= LIMIT) throw new Error(`adv_team reached the ${LIMIT}-row limit: the read is truncated`);
    return read.length ? { rows: read.map(({ pos_team_id, pos_team, ...r }) => ({ ...r, team_id: pos_team_id, team: pos_team })), teams: null } : null;
}
