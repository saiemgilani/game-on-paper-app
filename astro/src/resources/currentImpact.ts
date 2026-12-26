/**
 * The Data API read behind the player page's Season impact / Current impact rows (BB-G56, behind 'bball-current-impact';
 * the WNBA's behind 'wnba-current-impact', NM-0407): the games schema's `current_impact` (BB-D39; the WNBA's at SDs fit
 * on WNBA seasons), one row per player per `as_of` date (opening night, then every 7 days, and in the season being
 * played the day after the latest game; the producer may add that last game day itself, so never assume the dates are a
 * week apart), keyed by the stats.nba.com / stats.wnba.com person id. Current impact is his expected impact as of that date, from games before it; the
 * page reads the season's latest `as_of` row. Season impact (BB-D38's `reml_rapm` trio) rides on the `player_impact` row
 * the Impact panel already reads (resources/playerImpact.ts). Every number is the producer's (rule B6).
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import { boardChecks } from './sdv/rowChecks';

/** The ratings move once a day at most: the season pages' window is plenty, and the read's cache key carries the ingest stamp. */
const TTL = 6 * 60 * 60;
/** The first season BB-D38 / BB-D39 build: 2006-07 for the NBA, 2007 for the WNBA (both `season` 2007). */
export const CURRENT_IMPACT_FIRST_SEASON = 2007;

/** Whether the league and season have the two ratings at all: the NBA and the WNBA from 2007. Anything else spends no read. */
export const hasCurrentImpact = (league: BasketballLeague, season: number) => (league === 'nba' || league === 'wnba') && season >= CURRENT_IMPACT_FIRST_SEASON;

/** The flag that shows them: the WNBA has its own (NM-0407), so it can stay in preview while the NBA's moves on. */
export const currentImpactFlag = (league: BasketballLeague) => (league === 'wnba' ? 'wnba-current-impact' : 'bball-current-impact');

export interface CurrentImpactRow {
    player_id: number;
    season: number;
    /** the rating's date: it uses only games before it */
    as_of: string;
    o_current_impact: number | null;
    d_current_impact: number | null;
    current_impact: number | null;
    o_prior: number | null;
    d_prior: number | null;
    /** this season's possessions before `as_of` (0 on opening night) */
    off_poss: number | null;
    def_poss: number | null;
    /** his last game before `as_of`, possibly last season's */
    last_game_date: string | null;
    /** about how much of the net rating is still the box prior: 1 before his first game, toward 0 as games accumulate */
    prior_weight?: number | null;
}

/** His latest `as_of` row of the season (none before the season's first build). Call only when hasCurrentImpact. */
export function retrieveCurrentImpact(league: BasketballLeague, season: number, personId: number): Promise<CurrentImpactRow[]> {
    return retrieveRowsFrom<CurrentImpactRow>(BASKETBALL[league].gamesSource, 'current_impact',
        { season: String(season), player_id: String(personId), order: '-as_of', limit: '1' }, TTL, true, NBA_READ_TIMEOUT_MS);
}

/** The players' names and teams The Daily prints, from the season's `player_impact` rows (every rated player who has played). */
interface RatedPlayer { player_id: number; player_name: string | null; team_abbreviation: string | null; teams: string | null }
export interface ImpactUpdate {
    /** the latest rating date, and the one before it; null when the season has none, or only opening night's */
    asOf: string | null;
    previous: string | null;
    now: CurrentImpactRow[];
    before: CurrentImpactRow[];
    players: RatedPlayer[];
}
/** Over a season's players (582 in 2025-26): a read that fills it may have dropped some. */
const UPDATE_CAP = 2000;

/** Every player's rating on the season's latest day ('bball-lineup-sum'), or null before the first. Strict. Call only when hasCurrentImpact. */
export async function retrieveLatestImpact(league: BasketballLeague, season: number): Promise<{ asOf: string; rows: CurrentImpactRow[] } | null> {
    const asOf = (await retrieveRowsFrom<{ as_of: string }>(BASKETBALL[league].gamesSource, 'current_impact',
        { season: String(season), select: 'as_of', order: '-as_of', limit: '1' }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.latest))[0]?.as_of;
    if (!asOf) return null;
    return { asOf, rows: await retrieveImpactOn(league, season, asOf) };
}

/**
 * The season's last two rating dates, every player on each (The Daily, 'bball-daily'). Strict: any failed read throws, since
 * half an update would read as nobody having moved. Call only when hasCurrentImpact.
 */
export async function retrieveImpactUpdate(league: BasketballLeague, season: number): Promise<ImpactUpdate> {
    const day = async (q: Record<string, string>) => (await retrieveRowsFrom<{ as_of: string }>(BASKETBALL[league].gamesSource, 'current_impact',
        { season: String(season), ...q, select: 'as_of', order: '-as_of', limit: '1' }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.latest))[0]?.as_of ?? null;
    const asOf = await day({});
    const previous = asOf ? await day({ as_of__lt: asOf }) : null;
    if (!asOf || !previous) return { asOf, previous, now: [], before: [], players: [] };
    const [now, before, players] = await Promise.all([
        retrieveImpactOn(league, season, asOf), retrieveImpactOn(league, season, previous), retrieveRatedPlayers(league, season),
    ]);
    return { asOf, previous, now, before, players };
}

/** Every player's rating on one rating date, busiest first. Strict. */
export async function retrieveImpactOn(league: BasketballLeague, season: number, asOf: string): Promise<CurrentImpactRow[]> {
    const rows = await retrieveRowsFrom<CurrentImpactRow>(BASKETBALL[league].gamesSource, 'current_impact',
        { season: String(season), as_of: asOf, order: '-off_poss', limit: String(UPDATE_CAP) }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.current(asOf));
    if (rows.length >= UPDATE_CAP) throw new Error(`${league} current_impact on ${asOf} filled its ${UPDATE_CAP}-row limit`);
    return rows;
}

/** The players whose own rows are read for a season's dates; the API lists no distinct values. */
const DATE_PLAYERS = 5;
/**
 * A season's rating dates, oldest first ('bball-past-ratings'): the dates of its five busiest players together, which are every date of every
 * season from 2007 through December 2026, NBA and WNBA. `latest` is the season's latest day (retrieveLatestImpact), busiest first. Strict.
 */
export async function retrieveImpactDates(league: BasketballLeague, season: number, latest: readonly CurrentImpactRow[]): Promise<string[]> {
    const lists = await Promise.all(latest.slice(0, DATE_PLAYERS).map((p) => retrieveRowsFrom<{ as_of: string }>(BASKETBALL[league].gamesSource, 'current_impact',
        { season: String(season), player_id: String(p.player_id), select: 'as_of', order: 'as_of', limit: '400' }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.latest)));
    return [...new Set(lists.flat().map((r) => r.as_of))].sort();
}

/** A season's named players: everyone rated who has played in it. */
export const retrieveRatedPlayers = (league: BasketballLeague, season: number): Promise<RatedPlayer[]> =>
    retrieveRowsFrom<RatedPlayer>(BASKETBALL[league].gamesSource, 'player_impact',
        { season: String(season), season_type: 'Regular Season', select: 'player_id,player_name,team_abbreviation,teams', limit: String(UPDATE_CAP) }, TTL, true, NBA_READ_TIMEOUT_MS, boardChecks.players);
