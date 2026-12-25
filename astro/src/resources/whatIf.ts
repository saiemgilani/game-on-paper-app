/** The reads behind the college what-if pages (utils/whatIf.ts): ratings frozen before the bowls, team names, polls and schedules. */
import { CROWD_FLOOR, POINTS_FLOOR, type RecordRow } from '../utils/gameRecords';
import type { MilestoneBoxRow, MilestoneStat } from '../utils/milestones';
import type { HomeGameRow, StadiumRow } from '../utils/stadiums';
import type { TerritoryGameRow, TerritoryPlaceRow } from '../utils/territory';
import type { BowlScheduleRow } from '../utils/bowlEligibility';
import type { CommitteeRow } from '../utils/playoffFormats';
import type { SwapScheduleRow } from '../utils/scheduleSwap';
import type { PathScheduleRow } from '../utils/titlePaths';
import type { RatedTeam } from '../utils/whatIf';
import { readSeason } from './playerScores';

export type SeasonScheduleRow = SwapScheduleRow & BowlScheduleRow & PathScheduleRow;
interface WeeklyRow { team_id: number | string; adj_net: number | null; through_week: number }
interface NameRow { team_id: number | string; pos_team: string; conference: string | null }

/** Each FBS team's opponent-adjusted net EPA per play through every rated week of a season, by week. No week includes a bowl. */
export async function retrieveWeeklyRatings(season: number): Promise<Map<number, RatedTeam[]> | null> {
    const [weekly, names] = await Promise.all([
        readSeason<WeeklyRow>('ratings_weekly', season, 'team_id,adj_net,through_week'),
        readSeason<NameRow>('team_summaries', season, 'team_id,pos_team,conference'),
    ]);
    if (!weekly.length && !names.length) return null;
    if (!weekly.length || !names.length) throw new Error(`one of the ${season} rating tables is empty`);
    const byId = new Map(names.map((r) => [String(r.team_id), r]));
    const weeks = new Map<number, RatedTeam[]>();
    for (const r of weekly) {
        const n = byId.get(String(r.team_id));
        if (r.adj_net === null || !n) continue;
        const week = Number(r.through_week);
        weeks.set(week, [...(weeks.get(week) ?? []), { id: String(r.team_id), name: n.pos_team, conference: n.conference, rating: Number(r.adj_net) }]);
    }
    return weeks;
}

/** The newest of those weeks: a finished season's is the last before its bowls. */
export async function retrieveSeasonRatings(season: number): Promise<{ teams: RatedTeam[]; through: number } | null> {
    const weeks = await retrieveWeeklyRatings(season);
    if (!weeks?.size) return null;
    const through = Math.max(...weeks.keys());
    return { teams: weeks.get(through)!, through };
}

/** Another poll's rankings of a season's regular season, every week. */
export const retrieveApRankings = (season: number): Promise<CommitteeRow[]> =>
    readSeason<CommitteeRow>('poll_analytics', season, 'season_type,week,team_id,rank', { poll: 'ap', season_type: '2' });

/** The committee's rankings of a season, every week (utils/playoffFormats.ts takes the newest). */
export const retrieveCommitteeRankings = (season: number): Promise<CommitteeRow[]> =>
    readSeason<CommitteeRow>('poll_analytics', season, 'season_type,week,team_id,rank', { poll: 'cfp' });

/** Every game of a season with an FBS team in it. */
export const retrieveSeasonSchedule = (season: number): Promise<SeasonScheduleRow[]> => readSeason<SeasonScheduleRow>('schedule', season,
    'game_id,week,season_type_id,start_date,completed,neutral_site,notes,conference_game,home_id,home_team,home_conference,home_points,away_id,away_team,away_conference,away_points', { fbs_participant: 'true' });

/** Every team's home stadium. One row a team, no season. */
export const retrieveStadiums = (): Promise<{ team_id: number | string; latitude: number | null; longitude: number | null }[]> => readSeason('team_info', null, 'team_id,latitude,longitude');

/** Every FBS team's home stadium, for /stadiums. */
export const retrieveFbsStadiums = (): Promise<StadiumRow[]> => readSeason<StadiumRow>('team_info', null,
    'team_id,school,conference,venue_id,venue_name,city,state,latitude,longitude,elevation,capacity,year_constructed,dome', { classification: 'fbs' });
/** A season's games at FBS teams' homes, with the announced crowds. */
export const retrieveHomeCrowds = (season: number): Promise<HomeGameRow[]> => readSeason<HomeGameRow>('schedule', season,
    'game_id,completed,neutral_site,home_id,venue_id,venue,attendance', { home_division: 'fbs' });

/** Every game of a season between two FBS teams, and where each team plays and its color, for /territory. */
export const retrieveFbsGames = (season: number): Promise<TerritoryGameRow[]> => readSeason<TerritoryGameRow>('schedule', season,
    'game_id,week,season_type_id,start_date,completed,home_id,home_team,home_points,away_id,away_team,away_points', { home_division: 'fbs', away_division: 'fbs' });
export const retrieveTeamPlaces = (): Promise<TerritoryPlaceRow[]> => readSeason<TerritoryPlaceRow>('team_info', null, 'team_id,latitude,longitude,color');

const RECORDS = 'game_id,season,start_date,completed,neutral_site,home_id,home_team,home_points,away_id,away_team,away_points,attendance,venue';
const BOTH_FBS = { home_division: 'fbs', away_division: 'fbs' };
/** The games a record could come from: every bowl and playoff game, or the regular season's above utils/gameRecords.ts's floors. */
export async function retrieveRecordGames(bowls: boolean): Promise<RecordRow[]> {
    const read = (more: Record<string, string>) => readSeason<RecordRow>('schedule', null, RECORDS, { ...BOTH_FBS, season_type_id: bowls ? '3' : '2', ...more });
    if (bowls) return read({});
    return (await Promise.all([read({ home_points__gte: String(POINTS_FLOOR) }), read({ away_points__gte: String(POINTS_FLOOR) }), read({ attendance__gte: String(CROWD_FLOOR) })])).flat();
}

const YARDS: Record<MilestoneStat, string> = { passing: 'passingYards', rushing: 'rushingYards', receiving: 'receivingYards' };
/** One kind of line from every box score of a season. The table keeps ESPN's own column names, as text. */
export async function retrieveYardLines(season: number, stat: MilestoneStat): Promise<MilestoneBoxRow[]> {
    const rows = await readSeason<Omit<MilestoneBoxRow, 'yards'> & Record<string, string | null>>('player_box', season, `athlete_id,athlete_name,team_id,game_id,${YARDS[stat]}`, { category: stat });
    return rows.map((x) => ({ athlete_id: x.athlete_id, athlete_name: x.athlete_name, team_id: x.team_id, game_id: x.game_id, yards: x[YARDS[stat]] }));
}
