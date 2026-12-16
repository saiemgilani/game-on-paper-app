/**
 * The Data API reads behind the 2-for-1 card and play marker (BB-G62, behind 'bball-two-for-one'), NBA and WNBA: the stats
 * possession log (`{nba,wnba}_stats.possessions`, the table the garbage-time toggle reads) with sportsdataverse-py's
 * `add_two_for_one_flags` columns (BB-D44): `two_for_one` (went / held / other, null outside the 33-46 second window),
 * `change_clock`, `first_shot_clock`, `extra_possession`, `sequence_net` and `margin_at_change`.
 *
 * The API answers 400 "unknown select column(s)" to columns its table does not have yet (the WNBA's, until sdv-db reloads
 * `wnba_stats.possessions` from the 2026-12-11 release), and a season loaded before the columns existed has them null: both
 * are "no data", so the card and the marker stay hidden. Any other failure, another 400 included, throws.
 *
 * Neither read filters garbage time or the late margin: the card and the marker drop those with one rule (utils/twoForOne.ts isChoice).
 */
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, leagueSource, type BasketballLeague } from '../utils/league';
import type { GameFlaggedRow, SeasonChoiceRow } from '../utils/twoForOne';
import { retrieveProGame } from './impactBox';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';

/** The season pages' window. */
const TTL = 6 * 60 * 60;
/** A full NBA regular season has ~3,700 went and held possessions; the cap keeps a bad filter from paging silently. */
export const SEASON_LIMIT = 10_000;
/** A game has at most a few flagged possessions a period. */
export const GAME_LIMIT = 100;
const SEASON_SELECT = 'game_id,offense_team_id,period,two_for_one,change_clock,extra_possession,sequence_net,margin_at_change,is_garbage_time';
const GAME_SELECT = 'offense_team_id,period,two_for_one,first_shot_clock,margin_at_change,is_garbage_time';

/** The possession log has the 2-for-1 columns for these leagues only (a 24-second shot clock). */
export const hasTwoForOne = (league: BasketballLeague) => PRO_LEAGUES.includes(league);

/** The API's answer for a table loaded before the 2-for-1 columns: they are named in its list of unknown columns. */
const NO_COLUMNS = /unknown select column\(s\) \[[^\]]*'two_for_one'/;

async function read<T>(league: BasketballLeague, query: Record<string, string>, limit: number): Promise<T[] | 'pending'> {
    let rows: T[];
    try {
        rows = await retrieveRowsFrom<T>(leagueSource(league), 'possessions', { ...query, limit: String(limit) }, TTL, true, NBA_READ_TIMEOUT_MS);
    } catch (e: any) {
        if (e?.status === 400 && NO_COLUMNS.test(String(e.message))) return 'pending';
        throw e;
    }
    // a read cut at the cap would rate part of the season: a failed read, never a short one
    if (rows.length >= limit) throw new Error(`possessions: ${rows.length} rows, at the ${limit} cap`);
    return rows;
}

/**
 * The league's regular-season went and held possessions: one read shared by every team page of the
 * season (the team's line and the league's come from the same rows). `two_for_one__ne=other` never matches a null.
 */
export const retrieveTwoForOneSeason = (league: BasketballLeague, season: number) => read<SeasonChoiceRow>(league, {
    season: String(season), game_id__like: `${BASKETBALL[league].regularGameIdPrefix}%`, two_for_one__ne: 'other', select: SEASON_SELECT,
}, SEASON_LIMIT);

export interface TwoForOneGame {
    /** the log's team id of each ESPN side; null when the crosswalk has no row for the game */
    teams: { home: number; away: number } | null;
    /** every flagged possession (went, held and other, garbage time too), so none at all means the game's log is not loaded yet */
    rows: GameFlaggedRow[];
}

/** One ESPN game's flagged possessions. */
export async function retrieveTwoForOneGame(league: BasketballLeague, season: number, espnGameId: string): Promise<TwoForOneGame> {
    const x = await retrieveProGame(league, season, espnGameId);
    if (!x) return { teams: null, rows: [] };
    const rows = await read<GameFlaggedRow>(league, { season: String(season), game_id: x.gameId, two_for_one__isnull: 'false', select: GAME_SELECT }, GAME_LIMIT);
    return { teams: x.teams, rows: rows === 'pending' ? [] : rows };
}
