/**
 * "Where the numbers disagreed" (roadmap TFD-7, behind 'disagreed-results'): a CFB week's finals in which the team
 * with the higher Deserved Win % lost.
 *
 * The rows are the Data API's `cfb.paper_index_games` (cfbfastR-cfb-data stage 67): one row per team per scored game,
 * with the producer's `paper_share` (the team's Deserved Win %, the two teams' adding up to 1), `won` and the season's
 * `paper_index_span`. Nothing is computed here but the selection: a team row with `won` false and `paper_share`
 * above one half. Names and scores come from the page's own ESPN events, so the list covers exactly the games the
 * page shows; a final the producer did not score (fewer than 20 scrimmage snaps a side, a tie) is not in it.
 */
import type { ESPNScheduleEvent } from './espn';
import { retrieveRows } from './sdv';

const TTL = 60 * 60 * 6;

export interface PaperIndexGameRow {
    game_id: number;
    team_id: number;
    won: boolean;
    paper_share: number;
    opp_share: number;
    paper_index_span: string | null;
}

export interface DisagreedGame {
    game_id: string;
    loser: { name: string; abbreviation: string; score: string; share: number };
    winner: { name: string; abbreviation: string; score: string; share: number };
}

/** The week's rows; strict, so an outage throws instead of reading as a week with no disagreements. */
export function retrievePaperIndexWeek(season: number, seasontype: number, week: number): Promise<PaperIndexGameRow[]> {
    return retrieveRows<PaperIndexGameRow>('cfb', 'paper_index_games', {
        season: String(season), week: String(week), season_type: String(seasontype),
        select: 'game_id,team_id,won,paper_share,opp_share,paper_index_span', limit: '1000',
    }, TTL, true);
}

/** The page's completed games whose loser had the higher Deserved Win %, the widest gap first. */
export function disagreedGames(events: readonly ESPNScheduleEvent[], rows: readonly PaperIndexGameRow[]): DisagreedGame[] {
    const out: (DisagreedGame & { gap: number })[] = [];
    for (const e of events) {
        if (e.status?.type?.completed !== true) continue;
        const loserRow = rows.find((r) => String(r.game_id) === String(e.id) && r.won === false && r.paper_share > 0.5);
        if (!loserRow) continue;
        const comps = e.competitions?.[0]?.competitors ?? [];
        const lc = comps.find((c) => String(c.id) === String(loserRow.team_id));
        const wc = comps.find((c) => String(c.id) !== String(loserRow.team_id));
        // the producer's loser must be the page's loser too; a disagreement on who won is no row at all
        if (!lc || !wc || lc.winner === true || Number(lc.score) >= Number(wc.score)) continue;
        out.push({
            game_id: String(e.id),
            loser: { name: lc.team.shortDisplayName || lc.team.displayName, abbreviation: lc.team.abbreviation, score: String(lc.score), share: loserRow.paper_share },
            winner: { name: wc.team.shortDisplayName || wc.team.displayName, abbreviation: wc.team.abbreviation, score: String(wc.score), share: loserRow.opp_share },
            gap: loserRow.paper_share - loserRow.opp_share,
        });
    }
    return out.sort((a, b) => b.gap - a.gap || a.game_id.localeCompare(b.game_id)).map(({ gap: _gap, ...g }) => g);
}
