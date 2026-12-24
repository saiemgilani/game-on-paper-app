/**
 * The Data API reads behind a team's season review ('cfb-season-review'): whole-season tables at one URL a season, so every team's
 * page shares them (resources/playerScores.ts readSeason: strict, timed, held a day). An older season without team rows is an outage.
 */
import { METRIC_YEAR } from '../utils/constants';
import { REVIEW_SUMMARY_COLUMNS, type ReviewExcitementRow, type ReviewLogRow, type ReviewReads, type ReviewReturningRow, type ReviewSummaryRow } from '../utils/seasonReview';
import { readSeason, retrieveListTeams } from './playerScores';

export async function retrieveSeasonReview(season: number): Promise<ReviewReads> {
    const next = season + 1 <= METRIC_YEAR ? season + 1 : null;
    const [log, excitement, summaries, returning, nextTeams] = await Promise.all([
        readSeason<ReviewLogRow>('adv_team_gamelog', season, 'game_id,team_id,EPA_per_play'),
        readSeason<ReviewExcitementRow>('game_excitement', season, 'game_id,gei,lead_changes,gei_rank,gei_n'),
        readSeason<ReviewSummaryRow>('team_summaries', season, ['team_id', ...REVIEW_SUMMARY_COLUMNS].join(',')),
        next === null ? [] : readSeason<ReviewReturningRow>('returning_production', next, 'team_id,off_returning,def_returning,overall_returning,is_estimated'),
        next === null ? [] : retrieveListTeams(next),
    ]);
    // this season's tables fill after its first games; a finished season always has them
    if (next !== null && (!log.length || !excitement.length || !summaries.length)) throw new Error(`a ${season} team table answered without rows`);
    return { log, excitement, summaries, returning, nextTeams };
}
