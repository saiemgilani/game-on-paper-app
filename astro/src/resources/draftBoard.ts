/** The Data API reads behind the draft page ('bball-draft-board', ACC-2026-0465): ESPN's draft lists and the college box plus-minus. All strict. */
import { BASKETBALL } from '../basketball/config';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';
import type { DraftLeague, DraftRow, ValueRow } from '../utils/draftBoard';
import { leagueSource } from '../utils/league';

/** A table answering with no rows is being loaded, or its draft is still to come: that answer is kept a minute. */
const kept = (seconds: number) => (body: { data: unknown[] }) => (body.data.length ? seconds : 60);
/** About 4,600 players a season reach 50 minutes. */
const LIMIT = 10000;
/** The lightest last season of any drafted player since 2006 is 53 minutes (Michael Porter Jr.). */
const MIN_MINUTES = 50;

/** The pro draft a college league's players go to: every pick of the drafts from one year to another. */
export const retrieveDrafts = async (league: DraftLeague, from: number, to: number): Promise<DraftRow[]> =>
    (await retrieveRowsFrom<DraftRow>(BASKETBALL[league === 'mbb' ? 'nba' : 'wnba'].gamesSource, 'draft', { season__gte: String(from), season__lte: String(to), select: 'season,round,overall_pick,athlete_uid,athlete_full_name,athlete_height,athlete_position_abbreviation,college_id,college_name,team_abbreviation,team_display_name', limit: '500' }, kept(6 * 60 * 60), true, NBA_READ_TIMEOUT_MS)).map((r) => ({ ...r, season: Number(r.season), overall_pick: Number(r.overall_pick), round: Number(r.round) }));

export async function retrievePlayerValues(league: DraftLeague, season: number, finished: boolean): Promise<ValueRow[]> {
    const rows = await retrieveRowsFrom<ValueRow>(leagueSource(league), 'player_value', { season: String(season), min__gte: String(MIN_MINUTES), select: 'player_id,player,season,team_id,min,box_obpm,box_dbpm,box_bpm', limit: String(LIMIT) }, kept((finished ? 24 : 6) * 60 * 60), true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= LIMIT) throw new Error(`${league} player_value ${season} filled its ${LIMIT}-row limit`);
    return rows.map((r) => ({ ...r, season: Number(r.season) }));
}
