// Data API reads for one NBA game (the ESPN-keyed `nba` schema) and the processor call.
import { shareGameRead } from './shareGameRead';
import { retrieveRowsFrom } from './sdv';
import { requestProcessor, ProcessorError, processorVersion } from './python';
import { liveCopyOn, sharedLiveCopy } from './liveCopy';
import { BASKETBALL } from '../basketball/config';
import { LEAGUES, PRO_LEAGUES, type BasketballLeague } from '../utils/league';
import { isTrue, type DataApiGameRows, type NbaProcessorPayload } from './nbaGame';

const YEAR = 60 * 60 * 24 * 365;
const HOUR = 60 * 60;
/** Data API reads fail fast so a slow warehouse degrades the page instead of hanging it. */
export const NBA_READ_TIMEOUT_MS = 8000;
/** A live game's processing can take seconds. */
export const NBA_PROCESSOR_TIMEOUT_MS = 25000;
const SEL = {
    schedule: 'id,date,status_type_name,status_type_completed,status_period,status_display_clock,status_type_detail,venue_full_name,season,format_regulation_periods,home_id,home_abbreviation,home_display_name,home_location,home_name,home_color,home_alternate_color,home_logo,home_score,home_winner,home_linescores,home_records,away_id,away_abbreviation,away_display_name,away_location,away_name,away_color,away_alternate_color,away_logo,away_score,away_winner,away_linescores,away_records',
    pbp: 'id,game_play_number,order_index,period_number,clock_display_value,start_game_seconds_remaining,home_score,away_score,team_id,text,type_text,scoring_play,score_value,shooting_play,athlete_id_1,athlete_id_2,home_team_spread,game_spread_available',
    team_box: 'team_id,team_score,field_goals_made,field_goals_attempted,three_point_field_goals_made,three_point_field_goals_attempted,free_throws_made,free_throws_attempted,offensive_rebounds,defensive_rebounds,total_rebounds,assists,steals,blocks,turnovers,team_turnovers,total_turnovers,fouls,fast_break_points,points_in_paint,largest_lead',
    player_box: 'athlete_id,athlete_display_name,athlete_short_name,athlete_headshot_href,athlete_position_abbreviation,athlete_jersey,team_id,minutes,field_goals_made,field_goals_attempted,three_point_field_goals_made,three_point_field_goals_attempted,free_throws_made,free_throws_attempted,offensive_rebounds,defensive_rebounds,rebounds,assists,steals,blocks,turnovers,fouls,plus_minus,points,starter,ejected,did_not_play,reason',
    play_wp: 'game_play_number,home_win_prob,wp_delta,wp_regime,prior_source,pregame_home_prob,x_legacy,y_legacy',
    game_team_rates: 'team_id,efg_pct,tov_pct,orb_pct,ft_rate,possessions,off_rtg,def_rtg,pace,total_turnovers,game_minutes',
    game_player_rates: 'athlete_id,team_id,ts_pct,usg_pct',
    game_excitement: 'gei,lead_changes,max_swing_pts,completed',
} as const;

/** College box scores carry no plus-minus and no DNP reason at the source (hoopR-mbb-data player_box), so a college read leaves both out. */
export const playerBoxSelect = (league: BasketballLeague): string =>
    PRO_LEAGUES.includes(league) ? SEL.player_box : SEL.player_box.split(',').filter((c) => c !== 'plus_minus' && c !== 'reason').join(',');

/** Every column a game's reads ask for: a kept copy read with other columns is not used (resources/basketballPack.ts). */
export const gameColumns = (league: BasketballLeague): string => JSON.stringify({ ...SEL, player_box: playerBoxSelect(league) });

type Row = Record<string, any>;

/** Ids reach a URL and a cache key: refuse anything but an ESPN-sized number before either exists. */
function assertGameId(id: string, league: BasketballLeague): void {
    if (!/^\d{6,12}$/.test(String(id))) throw new Error(`invalid ${LEAGUES[league].shortName} game id: ${JSON.stringify(id)}`);
}

/** A finished game's schedule row never changes (a year); anything else is re-read hourly. The row says. */
const scheduleTTL = (content: any) => (isTrue(content?.data?.[0]?.status_type_completed) ? YEAR : HOUR);

// retrieveNbaSchedule and retrieveNbaGameRows read the schedule through this one function: same query,
// same cache key, same TTL rule, so neither can pin the other's entry at a different lifetime.
const readSchedule = shareGameRead((id: string, league: BasketballLeague, keep: 0 | 1) =>
    retrieveRowsFrom<Row>(BASKETBALL[league].gamesSource, 'schedule', { id, select: SEL.schedule, limit: '1' }, keep ? scheduleTTL : 0, true, NBA_READ_TIMEOUT_MS));

export async function retrieveNbaSchedule(id: string, league: BasketballLeague): Promise<Row | null> {
    assertGameId(id, league);
    return (await readSchedule(id, league, 1))[0] ?? null;
}

/**
 * All seven tables for a completed game, in parallel, strict (a failed read rejects the whole thing).
 * `keep` false: the rows are not written to KV. The bulk builder's reads go to R2 instead (resources/basketballPack.ts), and
 * seven year-long KV entries for each of a few hundred thousand old games would be paid for and never read.
 */
export async function retrieveNbaGameRows(id: string, league: BasketballLeague, keep = true): Promise<DataApiGameRows> {
    assertGameId(id, league);
    const q = (extra: Record<string, string> = {}) => ({ game_id: id, limit: '5000', ...extra });
    const get = (table: keyof typeof SEL, query: Record<string, string>) =>
        retrieveRowsFrom<Row>(BASKETBALL[league].gamesSource, table, query, keep ? YEAR : 0, true, NBA_READ_TIMEOUT_MS);
    const [schedule, pbp, team_box, player_box, play_wp, game_team_rates, game_player_rates] = await Promise.all([
        readSchedule(id, league, keep ? 1 : 0),
        get('pbp', q({ select: SEL.pbp, order: 'game_play_number' })),
        get('team_box', q({ select: SEL.team_box })),
        get('player_box', q({ select: playerBoxSelect(league) })),
        get('play_wp', q({ select: SEL.play_wp, order: 'game_play_number' })),
        get('game_team_rates', q({ select: SEL.game_team_rates })),
        get('game_player_rates', q({ select: SEL.game_player_rates })),
    ]);
    return { schedule, pbp, team_box, player_box, play_wp, game_team_rates, game_player_rates };
}

/**
 * sdv-db writes game_excitement in the same build as play_wp, but a season whose excitement step failed has no row: a
 * read without a row the page draws a GEI from (fromDataApi + drawsGei: lead changes, an index, taken to the result) is
 * re-read hourly; such a row is held a year as the game's other tables are.
 */
const excitementTTL = (content: any) => {
    const r = content?.data?.[0];
    return r?.lead_changes != null && r.gei != null && isTrue(r.completed) ? YEAR : HOUR;
};

/**
 * 'bball-gei': an ingested final's `{lg}.game_excitement` rows ([] = none), read apart from the seven game tables and only
 * where the flag is on. Decorative, so it never fails the page: a failed read is logged and answers null.
 */
export async function retrieveGameExcitement(id: string, league: BasketballLeague, keep = true): Promise<Row[] | null> {
    try {
        assertGameId(id, league);
        return await retrieveRowsFrom<Row>(BASKETBALL[league].gamesSource, 'game_excitement', { game_id: id, select: SEL.game_excitement, limit: '1' }, keep ? excitementTTL : 0, true, NBA_READ_TIMEOUT_MS);
    } catch (e: any) {
        console.error(`${league} game ${id}: game_excitement read failed: ${e?.message ?? e}`);
        return null;
    }
}

/**
 * The processor's payload; a non-2xx (404 = not started / no plays, 5xx = degraded) or a timeout throws `ProcessorError`.
 * `source` only ever arrives from an admin's `?source=` on the 'source-switch' path (routes/basketball/game.ts). It reaches
 * the cache key as well as the URL (requestProcessor), so two feeds' payloads for one game never share an entry.
 * `live`: ESPN calls the game in progress, so with 'live-shared-copy' on (and no `source`) it is read through the shared
 * live copy (resources/liveCopy.ts), its refresh past the edge cache; a refresh that failed serves the last copy, which
 * the page holds for its live TTL (unmarked: the basketball page has no older-copy mark). A `source` read keeps its edge
 * entry but still counts against the box's live cap.
 */
export async function retrieveNbaProcessedGame(id: string, cacheTTL: number, league: BasketballLeague, source?: string, live = false): Promise<NbaProcessorPayload> {
    assertGameId(id, league);
    const query = source ? `source=${encodeURIComponent(source)}` : '';
    const path = `${league}/${id}/process`;
    const capped = live && liveCopyOn();
    const got = capped && !source
        ? await sharedLiveCopy(league, id, cacheTTL, processorVersion(league), (shared) => requestProcessor(path, shared ? 0 : cacheTTL, '', NBA_PROCESSOR_TIMEOUT_MS, 1, true))
        : { text: await requestProcessor(path, cacheTTL, query, NBA_PROCESSOR_TIMEOUT_MS, 1, capped), keep: async () => {} };
    const json = JSON.parse(got.text);
    if (json?.status === 'bad' || !Array.isArray(json?.plays)) throw new ProcessorError(502, `processor: ${json?.message ?? 'no plays'} for ${id}`);
    if (json.plays.length) await got.keep(); // shared only once it has plays
    return json as NbaProcessorPayload;
}
