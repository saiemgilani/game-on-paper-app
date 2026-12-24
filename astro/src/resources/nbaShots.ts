/**
 * The Data API reads behind the basketball dashboards: per-subject shots (`nba_stats` / `wnba_stats` `shots`, or
 * the college `shot_rows`), the three derived tables sdv-db rebuilds nightly (the league-wide numbers), and for
 * college leagues the coverage and conference reference rows. Every read goes through `requestSDV` (KV-cached,
 * stamp-keyed) with `strict`, so a route can tell an outage (503) from an empty table (404).
 */
import { retrieveRows, retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { isNcaaDashboards, shotsTable } from '../basketball/dashboards';
import { leagueSource, type BasketballLeague } from '../utils/league';

/** League-wide rows are good for the ingest cadence; a subject's rows follow the football player page. */
const SEASON_TTL = 6 * 60 * 60;
export const SUBJECT_TTL = 60 * 60;
/** The API's cap; every season-level read asks for it so no row is silently dropped. */
const LIMIT = '50000';

/** Regular season only: `<prefix>%` on game_id where the league's ids carry one (stats.nba.com '002'). Key order is the cache key's. */
export const regularOnly = (league: BasketballLeague): Record<string, string> => {
    const p = BASKETBALL[league].regularGameIdPrefix;
    return p ? { game_id__like: `${p}%` } : {};
};

/** retrieveRows, but a page that hit the cap is truncated data behind a 200: fail loud (the routes' 503). */
async function read<T>(...args: Parameters<typeof retrieveRows>): Promise<T[]> {
    const rows = (await retrieveRows(...args)) as T[];
    if (rows.length >= Number(LIMIT)) throw new Error(`${args[1]} reached the ${LIMIT}-row cap: the read is truncated`);
    return rows;
}

export interface LeagueContextRow {
    season: number;
    kind: string;
    key1: number | null;
    key2: number | null;
    attempts: number;
    makes: number;
    fg3a: number;
    fg3m: number;
    /** plan #3 (R3): placeholder shots counted in this row's attempts but in no location aggregate; WNBA total rows only */
    placeholder_shots?: number | null;
}

export interface SeasonPlayerRow {
    season: number;
    person_id: number;
    player_name: string;
    team_id: number;
    team_tricode: string;
    attempts: number;
    makes: number;
    fg3a: number;
    fg3m: number;
    ra_attempts: number;
    ra_makes: number;
    mid_attempts: number;
    mid_makes: number;
    is_primary: boolean;
    n_teams: number;
    has_stats: boolean;
    gp: number | null;
    min_pg: number | null;
    fga_total: number | null;
    fg_pct: number | null;
    efg_pct: number | null;
    ts_pct: number | null;
    usg_pct: number | null;
    pie: number | null;
    pts_pg: number | null;
    fga_pg: number | null;
    min_total: number | null;
    headshot_href: string | null;
    /**
     * The season's shooting percentages and the producer's ranks of them (sdv-db#225): the same on every team row of a
     * player. `<m>_n` is the attempts behind `<m>`; `<m>_rank` (fractional for ties) and `<m>_pct` are null under the
     * producer's attempt minimum. Optional: rows read before #225 have none.
     */
    fg3_pct?: number | null;
    ft_pct?: number | null;
    fg_pct_n?: number | null;
    efg_pct_n?: number | null;
    fg3_pct_n?: number | null;
    ft_pct_n?: number | null;
    fg_pct_rank?: number | null;
    fg_pct_pct?: number | null;
    efg_pct_rank?: number | null;
    efg_pct_pct?: number | null;
    fg3_pct_rank?: number | null;
    fg3_pct_pct?: number | null;
    ft_pct_rank?: number | null;
    ft_pct_pct?: number | null;
}

export interface PlayerGameRow {
    season: number;
    person_id: number;
    game_id: string;
    team_id: number;
    team_tricode: string;
    attempts: number;
    makes: number;
    fg3a: number;
    fg3m: number;
    game_date: string | null;
    opponent_id: number | null;
    opponent: string | null;
    venue: 'home' | 'away' | 'neutral' | null;
    win: boolean | null;
}

/** The six columns the charts read (blazing's ShotLite), straight from nba_stats.shots. */
export interface ShotApiRow {
    game_id: string;
    x_legacy: number;
    y_legacy: number;
    shot_distance: number;
    shot_value: number;
    shot_result: 'Made' | 'Missed';
    /** the pros only, and only for a `timed` read ('bball-shot-views') */
    period?: number;
    clock?: string;
    team_id?: number;
}

export function retrieveLeagueContextRows(season: number, league: BasketballLeague): Promise<LeagueContextRow[]> {
    return read<LeagueContextRow>(league, 'shot_league_context', { season: String(season), limit: LIMIT }, SEASON_TTL, true);
}

/** sdv-db #221 `shot_team_context`: one row per (season, team_id, kind, key1, key2), the shooting team's squares and line. */
export interface TeamContextRow extends LeagueContextRow {
    team_id: number;
    /** college only: the team_group_seasons conference ('mbb:sec') */
    conference_id: string | null;
    /** kind='square': the ZONES index most of the square's attempts fall in */
    zone: number | null;
}

/** Every team's squares and line for the season in one read; a college league reads one conference (a D-I season is over the cap). */
export function retrieveTeamContextRows(season: number, league: BasketballLeague, conferenceId?: string): Promise<TeamContextRow[]> {
    return read<TeamContextRow>(league, 'shot_team_context', { season: String(season), ...(conferenceId ? { conference_id: conferenceId } : {}), limit: LIMIT }, SEASON_TTL, true);
}

export function retrieveSeasonPlayerRows(season: number, league: BasketballLeague): Promise<SeasonPlayerRow[]> {
    return read<SeasonPlayerRow>(league, 'shot_season_players', { season: String(season), limit: LIMIT }, SEASON_TTL, true);
}

/** `timed` adds when each shot was taken and for whom; college's table has neither the period nor the clock. */
const shotSelect = (league: BasketballLeague, timed: boolean): string =>
    `game_id,x_legacy,y_legacy,shot_distance,shot_value,shot_result${timed && !isNcaaDashboards(league) ? ',period,clock,team_id' : ''}`;

/** Regular season only (the league's game_id prefix, 002 for the NBA), the lite columns only. */
export function retrievePlayerShots(season: number, personId: number, league: BasketballLeague, timed = false): Promise<ShotApiRow[]> {
    return read<ShotApiRow>(league, shotsTable(league), {
        season: String(season), person_id: String(personId), ...regularOnly(league),
        select: shotSelect(league, timed), limit: LIMIT,
    }, SUBJECT_TTL, true);
}

/** A team's regular-season shots, the lite columns only (the team page's dashboard and line). */
export function retrieveTeamShots(season: number, teamId: number, league: BasketballLeague, timed = false): Promise<ShotApiRow[]> {
    return read<ShotApiRow>(league, shotsTable(league), {
        season: String(season), team_id: String(teamId), ...regularOnly(league),
        select: shotSelect(league, timed), limit: LIMIT,
    }, SUBJECT_TTL, true);
}

export function retrievePlayerGameRows(season: number, personId: number, league: BasketballLeague): Promise<PlayerGameRow[]> {
    return read<PlayerGameRow>(league, 'shot_player_games', { season: String(season), person_id: String(personId), limit: LIMIT }, SUBJECT_TTL, true);
}

/** Every player's game rows for the season (the NBA leaders page's input; ~25k rows, under the cap), or from `since` on (a college league's restricted read, D26). */
export function retrieveSeasonPlayerGameRows(season: number, league: BasketballLeague, since?: string): Promise<PlayerGameRow[]> {
    return read<PlayerGameRow>(league, 'shot_player_games', { season: String(season), ...(since ? { game_date__gte: since } : {}), limit: LIMIT }, SEASON_TTL, true);
}

/** The season's latest player-game date (YYYY-MM-DD), one row; null for a season with none. */
export async function retrieveLatestGameDate(season: number, league: BasketballLeague): Promise<string | null> {
    const rows = await read<{ game_date: string | null }>(league, 'shot_player_games', { season: String(season), select: 'game_date', order: '-game_date', limit: '1' }, SEASON_TTL, true);
    return rows[0]?.game_date ?? null;
}

/** Every season he took a regular-season shot in, ascending (the season picker). */
export async function retrievePlayerSeasons(personId: number, league: BasketballLeague): Promise<number[]> {
    const rows = await read<{ season: number }>(league, 'shot_season_players', { person_id: String(personId), select: 'season', limit: LIMIT }, SEASON_TTL, true);
    return [...new Set(rows.map((r) => Number(r.season)))].sort((a, b) => a - b);
}

/**
 * His listed position that season, for the player compare's `TEAM · POS` line (ACC-2026-0380); null when no source lists one.
 * The pros: every `rosters` row of his (stats.nba.com / stats.wnba.com team rosters, a row per team-season, `G`, `F-C`),
 * the season's row else his nearest season's, since the table can trail a mid-season move (Jaden Ivey has 2023-2025
 * rows and no 2026 one, checked 2026-12-14). College: that season's ESPN `player_box` rows (`G`, `F`, `C`; every game of
 * his, so a blank row cannot hide the rest), since the ESPN `rosters` table starts in 2025 and the shot data in 2019.
 * A player with no row reads 200 and none, never a 404 (checked 2026-12-14).
 * Bounded by the game page's read timeout, as the Value reads are (playerWar.ts): a stalled read is a failed one, never a
 * compare page that waits on it.
 * ponytail: no bound on how far the pros' nearest season may be; positions rarely move, add one if a stale label shows.
 */
export async function retrievePlayerPosition(season: number, personId: number, league: BasketballLeague): Promise<string | null> {
    const get = <T>(table: string, query: Record<string, string>) =>
        retrieveRowsFrom<T>(leagueSource(league), table, query, SEASON_TTL, true, NBA_READ_TIMEOUT_MS);
    if (BASKETBALL[league].statsLeagueId !== null) {
        const rows = await get<{ season: number; position: string | null }>('rosters', { player_id: String(personId), select: 'season,position', limit: '200' });
        return nearestPosition(rows.map((r) => ({ season: Number(r.season), position: r.position })), season);
    }
    const rows = await get<{ athlete_position_abbreviation: string | null }>('player_box', {
        season: String(season), athlete_id: String(personId), select: 'athlete_position_abbreviation', limit: '100',
    });
    return nearestPosition(rows.map((r) => ({ season, position: r.athlete_position_abbreviation })), season);
}

/** The listed position of the season nearest `season` (the season itself first, then the earlier of two as near); blanks skipped. */
export function nearestPosition(rows: { season: number; position: string | null | undefined }[], season: number): string | null {
    const listed = rows.map((r) => ({ season: r.season, position: (r.position ?? '').trim() })).filter((r) => r.position !== '');
    listed.sort((a, b) => Math.abs(a.season - season) - Math.abs(b.season - season) || a.season - b.season);
    return listed[0]?.position ?? null;
}

/** One row per season of a college league's coverage table (plan #7's shot_coverage): the numbers of the D24/D29 note. */
export interface CoverageRow {
    season: number;
    source_shots: number;
    d1_shots: number;
    placed_shots: number;
    attributed_shots: number;
    placed_share: number;
    attributed_share: number;
    meets_floor: boolean | string;
}

/** Every season's coverage row (eight rows for 2019-2026): the note on every college dashboard page. */
export function retrieveCoverageRows(league: BasketballLeague): Promise<CoverageRow[]> {
    return read<CoverageRow>(league, 'shot_coverage', { limit: LIMIT }, SEASON_TTL, true);
}

/** sdv-reference-data's team -> conference rows (text ids) and the conference names, in the league schema (END-year seasons). */
export interface TeamGroupRow { team_id: string; conference_id: string }
export interface GroupRow { group_id: string; short_name: string }

/** The season's conference of every D-I team and the conferences' names (the teams index groups by them). `timeoutMs` aborts each read. */
export async function retrieveConferenceRows(season: number, league: BasketballLeague, timeoutMs?: number): Promise<{ teams: TeamGroupRow[]; groups: GroupRow[] }> {
    const [teams, groups] = await Promise.all([
        read<TeamGroupRow>(league, 'team_group_seasons', { season: String(season), select: 'team_id,conference_id', limit: LIMIT }, SEASON_TTL, true, undefined, timeoutMs),
        read<GroupRow>(league, 'group_seasons', { season: String(season), level: 'conference', select: 'group_id,short_name', limit: LIMIT }, SEASON_TTL, true, undefined, timeoutMs),
    ]);
    return { teams, groups };
}

/** D47's game half: one row per game of the season, its two ESPN team ids (integer columns of `<lg>.schedule`; ~6,300 a men's season). */
export interface ScheduleTeamRow { home_id: number | string | null; away_id: number | string | null }
export function retrieveScheduleTeamRows(season: number, league: BasketballLeague): Promise<ScheduleTeamRow[]> {
    return read<ScheduleTeamRow>(league, 'schedule', { season: String(season), select: 'home_id,away_id', limit: LIMIT }, SEASON_TTL, true);
}
