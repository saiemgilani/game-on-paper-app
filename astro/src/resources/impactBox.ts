/**
 * The Data API reads behind the game page's Impact box and Lineups used (BB-G1, behind 'bball-impact-box'): sdv-db's
 * game_player_impact and game_lineups_used (BB-D6, sdv-db #193) in the league's season schema. The pro tables are keyed
 * by stats.nba.com / stats.wnba.com ids (game, team, player), so the ESPN game is first mapped through the games
 * schema's schedule_crosswalk and the names come from the stats box; college tables are keyed by the stats.ncaa.org
 * contest and player ids with ESPN team ids, so ncaa_player_box (filtered by the ESPN game id) gives the contest id and
 * the names in one read. Player links: a pro's stats id is his player page's id; a college player's page is keyed by
 * his ESPN athlete id, so each side's ncaa_player_crosswalk pairs (BB-D37, by ESPN team and season) map the
 * stats.ncaa.org ids, and a player with no pair stays unlinked. A player page exists only for a player in the season's
 * shot_season_players (the page's own 404 check), so that list, one season-wide read cached across every game page,
 * drops the link of a player with no shots all season. Every minute, possession, point, +/- and rating is the
 * producer's (sdv-py nba_impact_rows / ncaa_impact_rows); the box reads, orders and formats. Reads are strict: an outage is never shown as
 * a game with no impact rows.
 */
import { retrieveRowsFrom } from './sdv';
import { PUBLICATION_RETRY_SECONDS } from './sdv/publication';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, leagueSource, type BasketballLeague } from '../utils/league';
import { shareGameRead } from './shareGameRead';

/** The tables are rebuilt once a day (16:00 UTC season products): the season pages' window. */
const TTL = 6 * 60 * 60;
/** A game is at most ~40 players a side between both box reads; the cap keeps a bad filter from paging silently. */
const PLAYER_LIMIT = '80';
/** "Lineups used": each team's five most-used units, by time on court; the rest sit behind "All lineups". */
export const TOP_UNITS = 5;
/** Every unit a side used (a game's sides run ~15-25; the cap keeps a bad filter from paging silently). */
export const UNIT_LIMIT = '100';
/** The season's shooters (shot_season_players, ~5k rows in college), the read helper's cap; reaching it is a truncation. */
const PAGE_LIMIT = '50000';

/** One player's on-court totals in one game; ratings are per 100 possessions, `_n` the possessions behind them. */
export interface ImpactRow {
    team_id: number;
    player_id: number | string;
    minutes: number | null;
    poss: number | null;
    opp_poss: number | null;
    pts: number | null;
    opp_pts: number | null;
    plus_minus: number | null;
    off_rtg: number | null;
    def_rtg: number | null;
    net_rtg: number | null;
}
const IMPACT_SELECT = 'team_id,player_id,minutes,poss,opp_poss,pts,opp_pts,plus_minus,off_rtg,def_rtg,net_rtg';

/** One five-man unit's totals in one game; `player_1..5` are the impact rows' player ids. */
export interface LineupRow extends Omit<ImpactRow, 'player_id'> {
    lineup_id: string;
    player_1: number | string;
    player_2: number | string;
    player_3: number | string;
    player_4: number | string;
    player_5: number | string;
}
const LINEUP_SELECT = 'team_id,lineup_id,player_1,player_2,player_3,player_4,player_5,minutes,poss,opp_poss,pts,opp_pts,plus_minus,off_rtg,def_rtg,net_rtg';

/** A player's name, keyed by the impact tables' player id. */
export interface ImpactName { player_id: string; name: string }

export interface ImpactBoxReads {
    /** the producer's game id (stats.nba.com / stats.wnba.com game id, stats.ncaa.org contest id); null when unmapped */
    gameId: string | null;
    /** the season tables' team id of each ESPN side (stats ids for the pros, the ESPN id in college) */
    teams: { home: number; away: number } | null;
    players: ImpactRow[];
    /** each side's units, most minutes first */
    lineups: { home: LineupRow[]; away: LineupRow[] };
    names: ImpactName[];
    /** college: stats.ncaa.org player id -> ESPN athlete id (the player page's id); null for the pros, whose ids are the page's */
    pageIds: Map<string, string> | null;
    /** the player page ids the season has a page for (shot_season_players' person ids); a player outside it is unlinked */
    pages: Set<string>;
    /** BB-G37 ('bball-ingame-lineups'): every 1- to 5-man unit and each player's on/off; null when its reads failed, absent with the flag off */
    inGame?: InGameReads | null;
}

/**
 * One 1- to 5-man unit's game (sdv-db game_units, BB-D32): summed over every stretch its players were all on the floor,
 * whoever the rest were. Rates are fractions, ratings per 100 possessions.
 */
export interface UnitRow {
    team_id: number;
    n_players: number;
    /** the unit's player ids, sorted and joined with '-' */
    lineup_id: string;
    player_1: number | string;
    player_2: number | string | null;
    player_3: number | string | null;
    player_4: number | string | null;
    player_5: number | string | null;
    minutes: number | null;
    seconds: number;
    poss: number;
    opp_poss: number;
    pts: number;
    opp_pts: number;
    plus_minus: number | null;
    off_rtg: number | null;
    def_rtg: number | null;
    net_rtg: number | null;
    efg_pct: number | null;
    opp_efg_pct: number | null;
    tov_pct: number | null;
    opp_tov_pct: number | null;
    orb_pct: number | null;
    opp_orb_pct: number | null;
    fg3_rate: number | null;
    opp_fg3_rate: number | null;
    rim_rate: number | null;
    opp_rim_rate: number | null;
}
const UNIT_SELECT = 'team_id,n_players,lineup_id,player_1,player_2,player_3,player_4,player_5,minutes,seconds,poss,opp_poss,pts,opp_pts,plus_minus,'
    + 'off_rtg,def_rtg,net_rtg,efg_pct,opp_efg_pct,tov_pct,opp_tov_pct,orb_pct,opp_orb_pct,fg3_rate,opp_fg3_rate,rim_rate,opp_rim_rate';
/** ~250 units a side (every 1- to 5-man subset that shared the floor); at the cap the read is a failure, never a short table */
export const GAME_UNIT_LIMIT = 3000;

/** One player's game with him on the floor (`_on`) and the rest of his team's game (`_off`): sdv-db game_on_off (BB-D32). */
export interface OnOffRow {
    team_id: number;
    player_id: number | string;
    minutes_on: number | null; minutes_off: number | null;
    poss_on: number; opp_poss_on: number; poss_off: number; opp_poss_off: number;
    pts_on: number; opp_pts_on: number; pts_off: number; opp_pts_off: number;
    plus_minus_on: number | null; plus_minus_off: number | null;
    off_rtg_on: number | null; off_rtg_off: number | null;
    def_rtg_on: number | null; def_rtg_off: number | null;
    net_rtg_on: number | null; net_rtg_off: number | null;
    off_rtg_diff: number | null; def_rtg_diff: number | null; net_rtg_diff: number | null;
}
const ON_OFF_SELECT = 'team_id,player_id,minutes_on,minutes_off,poss_on,opp_poss_on,poss_off,opp_poss_off,pts_on,opp_pts_on,pts_off,opp_pts_off,'
    + 'plus_minus_on,plus_minus_off,off_rtg_on,off_rtg_off,def_rtg_on,def_rtg_off,net_rtg_on,net_rtg_off,off_rtg_diff,def_rtg_diff,net_rtg_diff';

/** A team's season net rating (sdv-db team_season_rates, split `all`, BB-D3): the in-game units' reference line. */
interface SeasonNetRow { team_id: number; games: number | null; net_rtg: number | null }
/** One row a team (~365 in college); a read at the cap is truncated, so it fails */
const SEASON_RATES_LIMIT = 1000;

export interface InGameReads { units: UnitRow[]; onOff: OnOffRow[]; season: SeasonNetRow[] }

/**
 * BB-G37's reads for a mapped game (the producer's game id): every unit and every player's on/off, season-filtered
 * and capped, in the impact tables' id space (so the impact box's names apply), and the season's team net ratings (the
 * same id space: the stats id for the pros, the ESPN id in college). Empty for a season BB-D32 has not built.
 * Throws on a failed read or a read at its cap.
 */
export async function retrieveInGameLineups(league: BasketballLeague, season: number, gameId: string): Promise<InGameReads> {
    const read = <T>(table: string, q: Record<string, string>) => retrieveRowsFrom<T>(leagueSource(league), table, { season: String(season), ...q }, TTL, true, NBA_READ_TIMEOUT_MS);
    const [units, onOff, rates] = await Promise.all([
        read<UnitRow>('game_units', { game_id: gameId, select: UNIT_SELECT, limit: String(GAME_UNIT_LIMIT) }),
        read<OnOffRow>('game_on_off', { game_id: gameId, select: ON_OFF_SELECT, limit: PLAYER_LIMIT }),
        read<SeasonNetRow>('team_season_rates', { split: 'all', select: 'team_id,games,net_rtg', limit: String(SEASON_RATES_LIMIT) }),
    ]);
    if (units.length >= GAME_UNIT_LIMIT) throw new Error(`game_units for ${gameId} hit the ${GAME_UNIT_LIMIT}-row cap`);
    if (rates.length >= SEASON_RATES_LIMIT) throw new Error(`team_season_rates hit the ${SEASON_RATES_LIMIT}-row cap`);
    return { units, onOff, season: rates };
}

/** No producer rows for the game (not mapped, or not built yet). */
export const EMPTY_IMPACT: ImpactBoxReads = { gameId: null, teams: null, players: [], lineups: { home: [], away: [] }, names: [], pageIds: null, pages: new Set() };

interface ProCrosswalk { [k: string]: string | number | null }
interface ProName { person_id: number; first_name: string | null; family_name: string | null; name_i: string | null }
// Impact, EPV and stints all resolve the contest from this same box.
export const retrieveCollegeBox = shareGameRead((league: BasketballLeague, season: number, espnGameId: string) =>
    retrieveRowsFrom<NcaaName>(leagueSource(league), 'ncaa_player_box',
        { season: String(season), espn_game_id: espnGameId, select: 'contest_id,player_id,clean_name,player', limit: PLAYER_LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS).then(rows => {
        const id = rows[0]?.contest_id;
        if (rows.length && (!positiveId(id) || rows.some(row => String(row.contest_id) !== String(id)))) {
            throw new Error('Inconsistent NCAA contest in player box');
        }
        return rows;
    }));

interface NcaaPair { ncaa_player_id: string | null; espn_athlete_id: number | string | null }
// A second team can return the same pairing. Conflicting athlete IDs are unsafe in either order.
export function collegePageIds(sides: NcaaPair[][]): Map<string, string> {
    const ids = new Map<string, string>();
    const ambiguous = new Set<string>();
    for (const { ncaa_player_id: id, espn_athlete_id: athlete } of sides.flat()) {
        if (!id || !positiveId(athlete)) continue;
        const key = String(id);
        if (ids.has(key) && ids.get(key) !== String(athlete)) ambiguous.add(key);
        ids.set(key, String(athlete));
    }
    for (const key of ambiguous) ids.delete(key);
    return ids;
}

interface NcaaName { contest_id: string; player_id: string | null; clean_name: string | null; player: string | null }

/** "ANGELO.BRIZZI" (the stats.ncaa.org box's raw name) as "Angelo Brizzi", for a row with no clean name. */
export const titleCase = (raw: string) => raw.replace(/[._]+/g, ' ').toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()).trim();

/**
 * An ESPN NBA / WNBA game's stats.nba.com / stats.wnba.com game and team ids, from the games schema's schedule_crosswalk;
 * null when the crosswalk has no row. One capped, season-filtered read, shared by every game page panel that reads the
 * stats schema (the Impact box, BB-G28's Game flow and six more). They all ask at once, so one request's panels share the
 * read under way: on a cold cache each sent its own, and a Worker holds only six connections open, so the copies made
 * every other panel's read wait. Shared within the request only: a Worker may not await another request's I/O.
 */
const retrieveProMapping = shareGameRead(readProGame);

/** Stints and game reports have their own team sources. Keep the valid
 * game ID usable while the same shared read retries the team mapping. */
export async function retrieveProGameId(league: BasketballLeague, season: number, espnGameId: string): Promise<string | null> {
    return (await retrieveProMapping(league, season, espnGameId))?.gameId ?? null;
}

export async function retrieveProGame(league: BasketballLeague, season: number, espnGameId: string): Promise<ProGame | null> {
    const mapping = await retrieveProMapping(league, season, espnGameId);
    if (!mapping) return null;
    if (!mapping.teams) throw new Error('Invalid team mapping for pro game');
    return { gameId: mapping.gameId, teams: mapping.teams };
}

interface ProGame { gameId: string; teams: { home: number; away: number } }

export function validBoxTeams(home: number, away: number): boolean {
    return home !== away && Number.isSafeInteger(home) && home > 0 && Number.isSafeInteger(away) && away > 0;
}

// Use the same decoder for cache duration and all game sections. A game
// number can start with zeroes; never convert it to the team's numeric ID type.
function positiveId(value: unknown): value is string | number {
    return (typeof value === 'string' || typeof value === 'number') && /^[0-9]+$/.test(String(value))
        && Number.isSafeInteger(Number(value)) && Number(value) > 0;
}

function proMapping(row: ProCrosswalk | undefined, prefix: string) {
    const id = row?.[prefix + '_game_id'];
    if (!positiveId(id)) return null;
    const home = row?.[prefix + '_home_team_id'];
    const away = row?.[prefix + '_away_team_id'];
    const teams = positiveId(home) && positiveId(away) && validBoxTeams(Number(home), Number(away))
        ? { home: Number(home), away: Number(away) } : null;
    return { gameId: String(id), teams };
}

async function readProGame(league: BasketballLeague, season: number, espnGameId: string) {
    const p = league; // the crosswalk's prefix: nba_game_id / wnba_game_id
    const [x] = await retrieveRowsFrom<ProCrosswalk>(BASKETBALL[league].gamesSource, 'schedule_crosswalk',
        { season: String(season), espn_game_id: espnGameId, select: `${p}_game_id,${p}_home_team_id,${p}_away_team_id`, limit: '1' },
        // The split page can retry in a minute only if its game ID can too.
        ({ data: [row] }) => proMapping(row, p)?.teams ? TTL : PUBLICATION_RETRY_SECONDS, true, NBA_READ_TIMEOUT_MS);
    return proMapping(x, p);
}

/**
 * A pro game's player names from the stats box, keyed by the stats person id: one capped read, shared (same query, same
 * cache entry) by the Impact box and BB-G26's EPV box.
 */
export const retrieveProNames = shareGameRead(readProNames);
async function readProNames(league: BasketballLeague, season: number, gameId: string): Promise<ImpactName[]> {
    const rows = await retrieveRowsFrom<ProName>(leagueSource(league), 'player_box',
        { season: String(season), game_id: gameId, select: 'person_id,first_name,family_name,name_i', limit: PLAYER_LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
    return rows.map((r) => ({ player_id: String(r.person_id), name: [r.first_name, r.family_name].filter(Boolean).join(' ') || String(r.name_i ?? r.person_id) }));
}

/**
 * The producer's per-player game line (game_player_impact) for one season-schema game id: each player's minutes, points
 * and possessions while on. One capped, season-filtered read, shared (same query, same cache entry) by the Impact box and
 * BB-G36's shift chart, whose MIN reads it.
 */
export const retrieveGamePlayerImpact = shareGameRead(readGamePlayerImpact);
function readGamePlayerImpact(league: BasketballLeague, season: number, gameId: string): Promise<ImpactRow[]> {
    return retrieveRowsFrom<ImpactRow>(leagueSource(league), 'game_player_impact', { season: String(season), game_id: gameId, select: IMPACT_SELECT, limit: PLAYER_LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
}

/**
 * The reads for one ESPN game, two rounds, strict. `homeId` / `awayId` are the ESPN team ids. The pros: the crosswalk,
 * then the impact rows, the stats box's names, each side's units and the season's player pages; college: the stats.ncaa.org
 * box (contest id and names), then the impact rows, each side's units, each side's crosswalk pairs and the season's player
 * pages (the player links).
 */
export async function retrieveImpactBox(league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number, inGame = false): Promise<ImpactBoxReads> {
    const s = String(season);
    // the season schema (nba_stats / wnba_stats / mbb / wbb), every read season-filtered and capped, failing fast like the game's own reads
    const read = <T>(table: string, q: Record<string, string>) => retrieveRowsFrom<T>(leagueSource(league), table, { season: s, ...q }, TTL, true, NBA_READ_TIMEOUT_MS);
    let gameId: string;
    let teams: { home: number; away: number };
    let namesRead: Promise<ImpactName[]>;
    let pageIdsRead: Promise<Map<string, string> | null> = Promise.resolve(null);
    if (PRO_LEAGUES.includes(league)) {
        const x = await retrieveProGame(league, season, espnGameId);
        if (!x) return EMPTY_IMPACT;
        ({ gameId, teams } = x);
        namesRead = retrieveProNames(league, season, gameId);
    } else {
        if (!validBoxTeams(homeId, awayId)) throw new Error('Invalid college game sides');
        const box = await retrieveCollegeBox(league, season, espnGameId);
        if (!box[0]?.contest_id) return EMPTY_IMPACT;
        gameId = String(box[0].contest_id);
        teams = { home: homeId, away: awayId };
        // a non-D1 opponent's players carry no stats.ncaa.org id (and have no impact rows)
        namesRead = Promise.resolve(box.filter((r) => r.player_id).map((r) => ({ player_id: String(r.player_id), name: r.clean_name || titleCase(String(r.player ?? r.player_id)) })));
        // each side's matched pairs (a non-D1 side has none); the bigint espn_athlete_id and text ncaa_player_id as strings
        const pairs = (teamId: number) => read<NcaaPair>('ncaa_player_crosswalk', { espn_team_id: String(teamId), select: 'ncaa_player_id,espn_athlete_id', limit: PLAYER_LIMIT });
        pageIdsRead = Promise.all([pairs(homeId), pairs(awayId)]).then(collegePageIds);
    }
    const units = (teamId: number) => read<LineupRow>('game_lineups_used', { game_id: gameId, team_id: String(teamId), select: LINEUP_SELECT, order: '-seconds', limit: UNIT_LIMIT });
    const pagesRead = read<{ person_id: number | string }>('shot_season_players', { select: 'person_id', limit: PAGE_LIMIT }).then((rows) => {
        if (rows.length >= Number(PAGE_LIMIT)) throw new Error(`shot_season_players reached the ${PAGE_LIMIT}-row cap: the read is truncated`);
        return new Set(rows.map((r) => String(r.person_id)));
    });
    // BB-G37's reads ride the same round; their failure is their own section's (null), never the impact box's
    const inGameRead = inGame ? retrieveInGameLineups(league, season, gameId).catch((e: any) => {
        console.error(`ERROR while loading the ${league} in-game lineups for game ${espnGameId}: ${e}, ${e?.stack}`);
        return null;
    }) : undefined;
    const [players, home, away, nameRows, pageIds, pages, inGameRows] = await Promise.all([
        retrieveGamePlayerImpact(league, season, gameId),
        units(teams.home),
        units(teams.away),
        namesRead,
        pageIdsRead,
        pagesRead,
        inGameRead,
    ]);
    return { gameId, teams, players, lineups: { home, away }, names: nameRows, pageIds, pages, ...(inGameRows !== undefined ? { inGame: inGameRows } : {}) };
}
