/**
 * The Data API reads behind the team page's Situations section (BB-G25, behind 'bball-situational'): sdv-db's situational
 * splits (BB-D21, sdv-db #199) in the league's season schema (`nba_stats` / `wnba_stats`, keyed by the stats.nba.com /
 * stats.wnba.com team and player ids; `mbb` / `wbb`, keyed by the ESPN team id and the stats.ncaa.org player id). One
 * situation is one (family, split) row per team, player or five-man unit; every number is the producer's (sdv-py
 * *_situational_*). The game page (BB-G25 review, Q27) reads situational_team_games: the same columns per team-game, both
 * teams; there are no per-game player or five-man rows.
 * The player page reads one player's rows (every split); college first maps his ESPN athlete id to the season's
 * stats.ncaa.org id through ncaa_player_crosswalk (BB-D37).
 * Reads are strict, so an outage is never shown as a team with no possessions.
 */
import { retrieveRows, retrieveRowsFrom } from './sdv';
import { retrieveNcaaNames, type NcaaNameRow } from './lineups';
import type { BasketballLeague } from '../utils/league';
import { isNcaaDashboards } from '../basketball/dashboards';
import { BASKETBALL } from '../basketball/config';
import { PLAYER_MIN_POSS, UNIT_MIN_POSS } from '../utils/situations';
import { COUNT_COLUMNS, type BreakdownRow } from '../utils/possessionBreakdown';

/** The situational tables are rebuilt with the season products (once a day): the season pages' window. */
const TTL = 6 * 60 * 60;
/** A team-season is at most 24 split rows (11 families); the caps keep a bad filter from paging silently. */
const TEAM_LIMIT = '40';
/** A team-season's players in one split: a college or NBA roster is under 30, a traded-in player included. */
const PLAYER_LIMIT = '40';
/** The five-man units listed, most possessions in the situation first. */
export const UNIT_LIMIT = 25;

export interface SituationalRow {
    family: string;
    split: string;
    games: number;
    minutes: number | null;
    poss: number;
    opp_poss: number;
    pts: number;
    opp_pts: number;
    plus_minus: number;
    off_rtg: number | null;
    def_rtg: number | null;
    net_rtg: number | null;
}
const COLS = 'family,split,games,minutes,poss,opp_poss,pts,opp_pts,plus_minus,off_rtg,def_rtg,net_rtg';

/** stats.nba.com ids (numbers) for the pros, stats.ncaa.org ids (text) for college */
export type PlayerSituationalRow = SituationalRow & { player_id: number | string };
export type UnitSituationalRow = SituationalRow & {
    lineup_id: string;
    player_1: number | string | null;
    player_2: number | string | null;
    player_3: number | string | null;
    player_4: number | string | null;
    player_5: number | string | null;
};

export interface SituationalReads {
    /** every split row of the team's (the section shows the situation's and the all row) */
    team: SituationalRow[];
    players: PlayerSituationalRow[];
    units: UnitSituationalRow[];
    /** college only: the team's ncaa_player_box rows; [] for the NBA/WNBA */
    names: NcaaNameRow[];
}

/** The team's split rows, and its players' and units' rows in one situation, most possessions first; college adds names. */
export async function retrieveSituational(league: BasketballLeague, season: number, teamId: number, family: string, split: string): Promise<SituationalReads> {
    const s = String(season);
    const t = String(teamId);
    const one = { season: s, team_id: t, family, split, order: '-poss' };
    const [team, players, units, names] = await Promise.all([
        retrieveRows<SituationalRow>(league, 'situational_team', { season: s, team_id: t, select: COLS, limit: TEAM_LIMIT }, TTL, true),
        retrieveRows<PlayerSituationalRow>(league, 'situational_player', { ...one, poss__gte: String(PLAYER_MIN_POSS), select: `player_id,${COLS}`, limit: PLAYER_LIMIT }, TTL, true),
        retrieveRows<UnitSituationalRow>(league, 'situational_lineup', { ...one, poss__gte: String(UNIT_MIN_POSS), select: `lineup_id,player_1,player_2,player_3,player_4,player_5,${COLS}`, limit: String(UNIT_LIMIT) }, TTL, true),
        retrieveNcaaNames(league, season, teamId),
    ]);
    return { team, players, units, names };
}

/** Every team's rows in one family: two splits a team, under 400 teams in college. */
const LEAGUE_LIMIT = '1000';
const BREAKDOWN_COLS = ['team_id,split,poss,opp_poss,pts,opp_pts', ...COUNT_COLUMNS, ...COUNT_COLUMNS.map((c) => `opp_${c}`)].join(',');

/** Every team's rows behind the possession breakdown ('bball-possession-breakdown'), one read a family. A college season
 *  built before December 2026 has no chance rows, and any season built before it nulls in the shot counts. Strict. */
export async function retrieveLeagueBreakdown(league: BasketballLeague, season: number): Promise<BreakdownRow[]> {
    return (await Promise.all(['all', 'play_type', 'chance'].map((family) => retrieveRows<BreakdownRow>(league, 'situational_team',
        { season: String(season), family, select: BREAKDOWN_COLS, limit: LEAGUE_LIMIT }, TTL, true)))).flat();
}

/** Every team's rows with and without garbage time ('bball-garbage-free'). Strict. */
export async function retrieveLeagueGarbage(league: BasketballLeague, season: number): Promise<BreakdownRow[]> {
    return (await Promise.all([['all', 'all'], ['garbage', 'not_garbage_time']].map(([family, split]) => retrieveRows<BreakdownRow>(league, 'situational_team',
        { season: String(season), family, split, select: BREAKDOWN_COLS, limit: LEAGUE_LIMIT }, TTL, true)))).flat();
}

/** The most used fives read with garbage time in, to find those of the page's list among them. */
const EVERY_UNIT_LIMIT = '60';
export interface GarbageReads { team: SituationalRow[]; players: PlayerSituationalRow[]; everyPlayer: PlayerSituationalRow[]; units: UnitSituationalRow[]; everyUnit: UnitSituationalRow[] }
/** One team's players and fives without garbage time, and the same rows with it, behind the team page's ?garbage=out. Strict. */
export async function retrieveTeamGarbage(league: BasketballLeague, season: number, teamId: number): Promise<GarbageReads> {
    const one = { season: String(season), team_id: String(teamId), order: '-poss' }, all = { ...one, family: 'all', split: 'all' }, out = { ...one, family: 'garbage', split: 'not_garbage_time' };
    const players = (q: Record<string, string>) => retrieveRows<PlayerSituationalRow>(league, 'situational_player', { ...q, poss__gte: String(PLAYER_MIN_POSS), select: `player_id,${COLS}`, limit: PLAYER_LIMIT }, TTL, true);
    const units = (q: Record<string, string>, limit: string) => retrieveRows<UnitSituationalRow>(league, 'situational_lineup', { ...q, poss__gte: String(UNIT_MIN_POSS), select: `lineup_id,player_1,player_2,player_3,player_4,player_5,${COLS}`, limit }, TTL, true);
    const [team, own, everyPlayer, fives, everyUnit] = await Promise.all([
        retrieveRows<SituationalRow>(league, 'situational_team', { season: one.season, team_id: one.team_id, select: COLS, limit: TEAM_LIMIT }, TTL, true),
        players(out), players(all), units(out, String(UNIT_LIMIT)), units(all, EVERY_UNIT_LIMIT),
    ]);
    return { team, players: own, everyPlayer, units: fives, everyUnit };
}

/**
 * One player's split rows with one team in a season (every split over the player minimum), for the player page. The pros'
 * page id is the stats id; college's is the ESPN athlete id, mapped to the season's stats.ncaa.org id first (no pair: no
 * rows). Strict.
 */
export async function retrievePlayerSituational(league: BasketballLeague, season: number, personId: number, teamId: number): Promise<PlayerSituationalRow[]> {
    const s = String(season);
    let playerId = String(personId);
    if (isNcaaDashboards(league)) {
        const pairs = await retrieveRows<{ ncaa_player_id: string }>(league, 'ncaa_player_crosswalk', { season: s, espn_athlete_id: playerId, select: 'ncaa_player_id', limit: '5' }, TTL, true);
        if (!pairs.length) return [];
        playerId = String(pairs[0].ncaa_player_id);
    }
    return retrieveRows<PlayerSituationalRow>(league, 'situational_player', { season: s, team_id: String(teamId), player_id: playerId, poss__gte: String(PLAYER_MIN_POSS), select: `player_id,${COLS}`, limit: TEAM_LIMIT }, TTL, true);
}

/** One game's split rows for both teams: at most ~24 splits each (four quarters and overtimes). */
const GAME_LIMIT = '60';

export interface GameSituationalReads {
    /** each team's split rows in the game; [] when the producer has no row for it */
    home: SituationalRow[];
    away: SituationalRow[];
}

/**
 * One final's situational rows (situational_team_games), split by side. The table is keyed like the season tables: the
 * pros by the stats game and team ids, so the ESPN game id maps through the games schema's schedule_crosswalk first;
 * college by the stats.ncaa.org contest id with ESPN's team ids, so the ESPN game id maps through ncaa_team_box. No pair:
 * no rows (the panel says so). Strict.
 */
export async function retrieveGameSituational(league: BasketballLeague, season: number, espnGameId: string, espnHome: string, espnAway: string): Promise<GameSituationalReads> {
    const s = String(season);
    let gameId: string | null = null;
    let home = espnHome;
    let away = espnAway;
    if (isNcaaDashboards(league)) {
        const box = await retrieveRows<{ contest_id: string | number | null }>(league, 'ncaa_team_box', { season: s, espn_game_id: espnGameId, select: 'contest_id', limit: '4' }, TTL, true);
        gameId = box.find((r) => r.contest_id != null)?.contest_id?.toString() ?? null;
    } else {
        const k = league; // nba_ / wnba_ columns
        const xw = await retrieveRowsFrom<Record<string, string | number | null>>(BASKETBALL[league].gamesSource, 'schedule_crosswalk', { season: s, espn_game_id: espnGameId, select: `${k}_game_id,${k}_home_team_id,${k}_away_team_id`, limit: '2' }, TTL, true);
        const r = xw.find((x) => x[`${k}_game_id`] != null);
        if (r) [gameId, home, away] = [String(r[`${k}_game_id`]), String(r[`${k}_home_team_id`]), String(r[`${k}_away_team_id`])];
    }
    if (!gameId) return { home: [], away: [] };
    const rows = await retrieveRows<SituationalRow & { team_id: number | string }>(league, 'situational_team_games', { season: s, game_id: gameId, select: `team_id,${COLS}`, limit: GAME_LIMIT }, TTL, true);
    return { home: rows.filter((r) => String(r.team_id) === home), away: rows.filter((r) => String(r.team_id) === away) };
}
