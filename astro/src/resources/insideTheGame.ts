/**
 * The Data API reads behind nba.com's Inside the Game numbers ('bball-inside-the-game'), sdv-db's `nba_stats` /
 * `wnba_stats` tables compiled from stats.nba.com's leaders endpoints and www.nba.com's per-game "blueprint" reports
 * (hoopR-nba-stats-data / wehoop-wnba-stats-data, ClaudeCowork notes/2026-12-07-nba-inside-the-game-stats.md):
 * - season, keyed by the stats person / team id: `shot_quality`, `gravity`, `leverage` (qualified players only),
 *   `zone_defense` (every team, `type` defense or offense), `handle_scores` (one row per handle scoring 60+) and
 *   `dunk_scores` (one row per dunk);
 * - per game, by the stats game id (the schedule crosswalk): `game_report_shots` (every shot, with its closest defender
 *   and nba.com's expected FG%), `game_report_spotlights` (one gravity, leverage and defensive player per team) and
 *   `game_report_moments` (the defining moments).
 * The WNBA has shot quality and gravity only. Every number is nba.com's (rule B6): the panels read and format.
 * Only the six NBA season tables have routes (sdv-db #363; they answer 500 until their first nightly after the releases);
 * `SERVED` below holds the game reports and the WNBA reads off.
 *
 * This file is the one place the column names live (the row types and the selects). The season tables' names are the
 * compile's (hoopR-nba-stats-data `models.py`); the game report tables' are sdv-py's `nba_game_report` parser's and may
 * still move before the release. Reads are strict and bounded by the game page's read timeout, so an outage, a stall or
 * a table that does not exist yet (a 500) is the panel's "unavailable" line, never "no rows".
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveProGame } from './impactBox';
import { leagueSource, type BasketballLeague } from '../utils/league';

/** The season products move once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** The season tables' slug for the regular season (the compile's raw file names, as every nba_stats table). */
const REGULAR = 'regular-season';

/** The first season (END year for the NBA, calendar year for the WNBA) nba.com answers each player table for. */
const PLAYER_FIRST: Partial<Record<BasketballLeague, Partial<Record<PlayerTable, number>>>> = {
    nba: { shot_quality: 2026, gravity: 2026, leverage: 2026, handle_scores: 2026, dunk_scores: 2025 },
    wnba: { shot_quality: 2025, gravity: 2025 },
};
/** Team zone defense: the NBA from 2025-26. */
export const ZONE_FIRST_SEASON = 2026;
/** The game reports: the NBA from 2026-27 (preseason included); none for any earlier season or the WNBA. */
export const REPORT_FIRST_SEASON = 2027;

/**
 * Which tables the Data API serves. sdv-db #363 serves the six NBA season tables only (typed from hoopR-nba-stats-data's
 * reshape/inside_the_game.py); the game reports and the WNBA tables have no producer yet, so their panels stay off even
 * with the flag on and spend no read. Turn each on once its route is served (and check its columns against the producer).
 */
export const SERVED: { gameReports: boolean; wnba: boolean } = { gameReports: false, wnba: false };

export type PlayerTable = 'shot_quality' | 'gravity' | 'leverage' | 'handle_scores' | 'dunk_scores';
/** The player tables the league and season have; [] spends no read. */
export const playerTables = (league: BasketballLeague, season: number): PlayerTable[] =>
    league === 'wnba' && !SERVED.wnba ? []
        : Object.entries(PLAYER_FIRST[league] ?? {}).filter(([, first]) => season >= (first as number)).map(([t]) => t as PlayerTable);
/** Whether the team page has anything: zone defense and the three leaders tables share the NBA's 2025-26 start. */
export const hasTeamItg = (league: BasketballLeague, season: number) => league === 'nba' && season >= ZONE_FIRST_SEASON;
/** Whether a game can have a report: an NBA game from 2026-27, once the report tables are served. */
export const hasGameReport = (league: BasketballLeague, season: number | null) => SERVED.gameReports && league === 'nba' && season != null && season >= REPORT_FIRST_SEASON;

interface Who { player_id: number; first_name: string | null; last_name: string | null; team_id: number | null; team_abbreviation: string | null }

/** `shot_quality`: one row per qualified shooter. Shot quality and expected FG% are nba.com's 0-1 fractions. */
export interface ShotQualityRow extends Who {
    fga: number | null;
    fgm: number | null;
    fg_pct: number | null;
    avg_shot_quality: number | null;
    avg_made_shot_quality: number | null;
    avg_missed_shot_quality: number | null;
    fg_pct_above_expected: number | null;
    fg3_pct_above_expected: number | null;
    avg_defender_pressure_score: number | null;
    avg_defender_ball_distance: number | null;
    avg_shot_quality_rank: number | null;
    fg_pct_above_expected_rank: number | null;
}
const SHOT_QUALITY_SELECT = 'player_id,first_name,last_name,team_id,team_abbreviation,fga,fgm,fg_pct,avg_shot_quality,avg_made_shot_quality,avg_missed_shot_quality,fg_pct_above_expected,fg3_pct_above_expected,avg_defender_pressure_score,avg_defender_ball_distance,avg_shot_quality_rank,fg_pct_above_expected_rank';

/** The four gravity splits, as the columns spell them; the overall score is `avg_gravity_score`. */
export const GRAVITY_SPLITS = ['on_ball_perimeter', 'off_ball_perimeter', 'on_ball_interior', 'off_ball_interior'] as const;
/** `gravity`: one row per qualified player; `avg_*` is the per-frame score nba.com ranks by. */
export interface GravityRow extends Who {
    games_played: number | null;
    frames: number | null;
    avg_gravity_score: number | null;
    avg_on_ball_perimeter_gravity_score: number | null;
    avg_off_ball_perimeter_gravity_score: number | null;
    avg_on_ball_interior_gravity_score: number | null;
    avg_off_ball_interior_gravity_score: number | null;
    on_ball_perimeter_frames: number | null;
    off_ball_perimeter_frames: number | null;
    on_ball_interior_frames: number | null;
    off_ball_interior_frames: number | null;
}
const GRAVITY_SELECT = ['player_id,first_name,last_name,team_id,team_abbreviation,games_played,frames,avg_gravity_score',
    ...GRAVITY_SPLITS.flatMap((s) => [`avg_${s}_gravity_score`, `${s}_frames`])].join(',');

/** The leverage components, as the columns spell them, in nba.com's order. */
export const LEVERAGE_PARTS = ['full', 'offense', 'defense', 'shooting', 'creation', 'turnovers', 'rebounds', 'on_ball_def'] as const;
/** `leverage`: one row per qualified player. */
export type LeverageRow = Who & { games_played: number | null } & Record<(typeof LEVERAGE_PARTS)[number], number | null>;
const LEVERAGE_SELECT = `player_id,first_name,last_name,team_id,team_abbreviation,games_played,${LEVERAGE_PARTS.join(',')}`;

/** `handle_scores`: one row per handle (a possession segment) scoring 60 or more, with nba.com's clip. */
export interface HandleRow {
    game_id: string;
    game_date: string | null;
    home_team_abbreviation: string | null;
    away_team_abbreviation: string | null;
    team_id: number | null;
    period: number | null;
    start_game_clock: string | null;
    handle_score: number | null;
    dribbles: number | null;
    total_maneuvers: number | null;
    max_speed: number | null;
    video_med_url: string | null;
}
const HANDLE_SELECT = 'game_id,game_date,home_team_abbreviation,away_team_abbreviation,team_id,period,start_game_clock,handle_score,dribbles,total_maneuvers,max_speed,video_med_url';
/** The player page lists his best handles; the read stops there. */
export const TOP_HANDLES = 10;

/** `dunk_scores`: one row per dunk. */
export interface DunkRow {
    game_id: string;
    game_date: string | null;
    matchup: string | null;
    period: number | null;
    game_clock_time: string | null;
    dunk_score: number | null;
    jump_subscore: number | null;
    power_subscore: number | null;
    style_subscore: number | null;
    defensive_contest_subscore: number | null;
}
const DUNK_SELECT = 'game_id,game_date,matchup,period,game_clock_time,dunk_score,jump_subscore,power_subscore,style_subscore,defensive_contest_subscore';
export const TOP_DUNKS = 10;

/** `zone_defense`: one row per team and `type` ('defense': the team playing zone; 'offense': the team facing one). */
export interface ZoneRow {
    type: string;
    team_id: number;
    gp: number | null;
    poss: number | null;
    poss_zone: number | null;
    pct_poss_zone: number | null;
    pts_per_poss_zone: number | null;
    pts_per_poss_no_zone: number | null;
    fg_pct_zone: number | null;
    fg_pct_no_zone: number | null;
    fg3_pct_zone: number | null;
    fg3_pct_no_zone: number | null;
    pct_tov_zone: number | null;
    pct_tov_no_zone: number | null;
}
const ZONE_SELECT = 'type,team_id,gp,poss,poss_zone,pct_poss_zone,pts_per_poss_zone,pts_per_poss_no_zone,fg_pct_zone,fg_pct_no_zone,fg3_pct_zone,fg3_pct_no_zone,pct_tov_zone,pct_tov_no_zone';

/** `game_report_shots`: every shot of the game, with its shooter, closest defender and expected FG%. */
export interface ReportShotRow {
    period: number | null;
    game_clock: string | null;
    shot_type: string | null;
    shot_made: boolean | null;
    shooter_player_id: number | null;
    shooter_first_name: string | null;
    shooter_last_name: string | null;
    shooter_team_id: number | null;
    shooter_team_abbreviation: string | null;
    defender_player_id: number | null;
    defender_first_name: string | null;
    defender_last_name: string | null;
    contest_distance: number | null;
    shot_distance: number | null;
    exp_fg_pct: number | null;
}
const SHOT_SELECT = 'period,game_clock,shot_type,shot_made,shooter_player_id,shooter_first_name,shooter_last_name,shooter_team_id,shooter_team_abbreviation,defender_player_id,defender_first_name,defender_last_name,contest_distance,shot_distance,exp_fg_pct';
/** A game is ~170 shots (more with overtimes); a read at the cap is a failed read, never a short game. */
const SHOT_LIMIT = 400;

/** `game_report_spotlights`: one row per team and module ('gravity', 'leverage', 'defensive'); each fills its own block. */
export interface SpotlightRow {
    module: string;
    team_id: number | null;
    player_id: number | null;
    player_first_name: string | null;
    player_last_name: string | null;
    summary: string | null;
    gravity_overall: number | null;
    leverage_overall: number | null;
    matchup_player_id: number | null;
    matchup_player_first_name: string | null;
    matchup_player_last_name: string | null;
    matchup_player_points: number | null;
    matchup_fgm: number | null;
    matchup_fga: number | null;
}
const SPOTLIGHT_SELECT = 'module,team_id,player_id,player_first_name,player_last_name,summary,gravity_overall,leverage_overall,matchup_player_id,matchup_player_first_name,matchup_player_last_name,matchup_player_points,matchup_fgm,matchup_fga';

/** `game_report_moments`: the game's defining moments, ranked, each with nba.com's clip. */
export interface MomentRow {
    rank: number | null;
    title: string | null;
    summary: string | null;
    player_id: number | null;
    medium_url: string | null;
}
const MOMENT_SELECT = 'rank,title,summary,player_id,medium_url';

const read = <T>(league: BasketballLeague, table: string, query: Record<string, string>) =>
    retrieveRowsFrom<T>(leagueSource(league), table, query, TTL, true, NBA_READ_TIMEOUT_MS);
/** null when the read failed: each table settles on its own, so one outage keeps the others. */
const soft = <T>(p: Promise<T[]>, what: string): Promise<T[] | null> => p.catch((e: any) => {
    console.error(`ERROR while loading Inside the Game ${what}: ${e}`);
    return null;
});

/** A player's Inside the Game rows; a table the season does not have is absent, a failed read null. */
export interface PlayerItg {
    shotQuality?: ShotQualityRow[] | null;
    gravity?: GravityRow[] | null;
    leverage?: LeverageRow[] | null;
    handles?: HandleRow[] | null;
    dunks?: DunkRow[] | null;
}
const PLAYER_KEY: Record<PlayerTable, keyof PlayerItg> = { shot_quality: 'shotQuality', gravity: 'gravity', leverage: 'leverage', handle_scores: 'handles', dunk_scores: 'dunks' };
const PLAYER_QUERY: Record<PlayerTable, Record<string, string>> = {
    shot_quality: { select: SHOT_QUALITY_SELECT, limit: '5' },
    gravity: { select: GRAVITY_SELECT, limit: '5' },
    leverage: { select: LEVERAGE_SELECT, limit: '5' },
    handle_scores: { select: HANDLE_SELECT, order: '-handle_score', limit: String(TOP_HANDLES) },
    dunk_scores: { select: DUNK_SELECT, order: '-dunk_score', limit: String(TOP_DUNKS) },
};

/** His regular-season rows of every table the league-season has; call only with playerTables non-empty. */
export async function retrievePlayerItg(league: BasketballLeague, season: number, personId: number): Promise<PlayerItg> {
    const tables = playerTables(league, season);
    const rows = await Promise.all(tables.map((t) =>
        soft(read(league, t, { season: String(season), season_type: REGULAR, player_id: String(personId), ...PLAYER_QUERY[t] }), `${league} ${t} for player ${personId}`)));
    return Object.fromEntries(tables.map((t, i) => [PLAYER_KEY[t], rows[i]])) as PlayerItg;
}

/** A team's page: its two zone rows and the league-season's qualified players on it, for the leaders lists. */
export interface TeamItg {
    zone: ZoneRow[] | null;
    shotQuality: ShotQualityRow[] | null;
    gravity: GravityRow[] | null;
    leverage: LeverageRow[] | null;
}
/** A team has at most ~15 qualified players a table; the cap keeps a bad filter from paging. */
const TEAM_LIMIT = '40';

/** The team's regular-season zone rows and its qualified players; call only when hasTeamItg. */
export async function retrieveTeamItg(league: BasketballLeague, season: number, teamId: number): Promise<TeamItg> {
    const q = (select: string, limit = TEAM_LIMIT) => ({ season: String(season), season_type: REGULAR, team_id: String(teamId), select, limit });
    const what = (t: string) => `${league} ${t} for team ${teamId}`;
    const [zone, shotQuality, gravity, leverage] = await Promise.all([
        soft(read<ZoneRow>(league, 'zone_defense', q(ZONE_SELECT, '10')), what('zone_defense')),
        soft(read<ShotQualityRow>(league, 'shot_quality', q(SHOT_QUALITY_SELECT)), what('shot_quality')),
        soft(read<GravityRow>(league, 'gravity', q(GRAVITY_SELECT)), what('gravity')),
        soft(read<LeverageRow>(league, 'leverage', q(LEVERAGE_SELECT)), what('leverage')),
    ]);
    return { zone, shotQuality, gravity, leverage };
}

/** A game's report: the stats game id (null when the crosswalk has no row: nothing read) and its three tables. */
export interface GameItg {
    gameId: string | null;
    shots: ReportShotRow[];
    spotlights: SpotlightRow[];
    moments: MomentRow[];
}

/** One ESPN game's report rows; strict: any failed read throws (the game page's readPanel makes it the panel's null). */
export async function retrieveGameItg(league: BasketballLeague, season: number, espnGameId: string): Promise<GameItg> {
    const x = await retrieveProGame(league, season, espnGameId);
    if (!x) return { gameId: null, shots: [], spotlights: [], moments: [] };
    const q = (select: string, limit: number) => ({ season: String(season), game_id: x.gameId, select, limit: String(limit) });
    const [shots, spotlights, moments] = await Promise.all([
        read<ReportShotRow>(league, 'game_report_shots', q(SHOT_SELECT, SHOT_LIMIT)),
        read<SpotlightRow>(league, 'game_report_spotlights', q(SPOTLIGHT_SELECT, 20)),
        read<MomentRow>(league, 'game_report_moments', { ...q(MOMENT_SELECT, 20), order: 'rank' }),
    ]);
    if (shots.length >= SHOT_LIMIT) throw new Error(`game_report_shots: ${shots.length} rows, at the ${SHOT_LIMIT} cap`);
    return { gameId: x.gameId, shots, spotlights, moments };
}
