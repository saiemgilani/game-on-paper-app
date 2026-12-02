/**
 * "Where the numbers disagreed" (roadmap TFD-7, behind 'disagreed-results'): a CFB week's finals in which the team
 * with the higher Deserved Win % lost.
 *
 * The rows are the Data API's `cfb.paper_index_games` (cfbfastR-cfb-data stage 67): one row per team per scored game,
 * with the producer's `paper_share` (the team's Deserved Win %, the two teams' adding up to 1), `won` and the season's
 * `paper_index_span`. The site picks the rows (a team with `won` false and `paper_share` of at least MIN_LOSER_SHARE), orders them
 * by the producer's two shares and formats them; it computes no share. Names and scores come from the page's own ESPN
 * events, so the list covers the page's games only; a final the producer has not scored (under 20 scrimmage snaps a
 * side, or not yet built) is not in it.
 *
 * These are the published season values. The game page computes its own Deserved Win % live from the play-by-play it
 * processes, so the two can differ (2026 week 13: by 0 to 14 points on the nine listed games, none flipping sides).
 */
import type { ESPNCompetitor, ESPNScheduleEvent } from './espn';
import { retrieveRowsFrom } from './sdv';
import { leagueSource } from '../utils/league';

const TTL = 60 * 60 * 6;
/**
 * The smallest losing share listed (M-LUCK review B2). The fit's holdout calibration (game-on-paper-app
 * python/tests/fixtures/paper_index_oracle.json, provenance.calibration, P(home won) over 1,894 games) is off by 10-15
 * points in its near-even bins (predicted 0.45 -> observed 0.60, n=40; 0.54 -> 0.64, n=45) and within about 4 from 0.6
 * up (0.65 -> 0.69, 0.75 -> 0.78). Below 0.60 a "disagreement" is within the model's own error, so it is not listed.
 */
export const MIN_LOSER_SHARE = 0.6;
/** the read sits in the week page's render: a slow API costs the section, never the page */
const TIMEOUT_MS = 2500;

export interface PaperIndexGameRow {
    game_id: number | string;
    team_id: number | string;
    won: boolean;
    paper_share: number;
    opp_share: number;
    paper_index_span: string | null;
}

export interface DisagreedSide { name: string; abbreviation: string; score: string; pct: string }
export interface DisagreedGame { game_id: string; loser: DisagreedSide; winner: DisagreedSide }

/** The week's rows; strict, so an outage or a timeout throws (the section then shows nothing). */
export function retrievePaperIndexWeek(season: number, seasontype: number, week: number): Promise<PaperIndexGameRow[]> {
    return retrieveRowsFrom<PaperIndexGameRow>(leagueSource('cfb'), 'paper_index_games', {
        season: String(season), week: String(week), season_type: String(seasontype),
        select: 'game_id,team_id,won,paper_share,opp_share,paper_index_span', limit: '1000',
    }, TTL, true, TIMEOUT_MS);
}

/**
 * The two printed percents, as the game page's Deserved Win % meter prints them: the home side's share rounded to a
 * whole percent and clamped to 1-99, the away side its complement (a listed loser is at least 60%, so never a tie).
 */
function percents(loserShare: number, loserHome: boolean): { loser: string; winner: string } {
    const homeShare = loserHome ? loserShare : 1 - loserShare;
    const home = Math.min(99, Math.max(1, Math.round(homeShare * 100)));
    const loser = loserHome ? home : 100 - home;
    return { loser: String(loser), winner: String(100 - loser) };
}

const finite = (c: ESPNCompetitor) => c.score !== undefined && c.score !== null && String(c.score) !== '' && Number.isFinite(Number(c.score));
const side = (c: ESPNCompetitor, pct: string): DisagreedSide =>
    ({ name: c.team.shortDisplayName || c.team.displayName, abbreviation: c.team.abbreviation, score: String(c.score), pct });

/** The page's completed games whose loser had the higher Deserved Win %, the widest gap first. */
export function disagreedGames(events: readonly ESPNScheduleEvent[], rows: readonly PaperIndexGameRow[]): DisagreedGame[] {
    const losers = new Map<string, PaperIndexGameRow>();
    for (const r of rows) if (r.won === false && r.paper_share >= MIN_LOSER_SHARE) losers.set(String(r.game_id), r);
    const out: (DisagreedGame & { gap: number })[] = [];
    for (const e of events) {
        if (e.status?.type?.completed !== true) continue;
        const r = losers.get(String(e.id));
        if (!r) continue;
        const comps = e.competitions?.[0]?.competitors ?? [];
        const lc = comps.find((c) => String(c.id) === String(r.team_id));
        const wc = comps.find((c) => String(c.id) !== String(r.team_id));
        // the producer's loser must be the page's loser too, on real scores: any disagreement on who won is no row
        if (!lc || !wc || !finite(lc) || !finite(wc) || lc.winner === true || Number(lc.score) >= Number(wc.score)) continue;
        const pct = percents(r.paper_share, lc.homeAway === 'home');
        out.push({ game_id: String(e.id), loser: side(lc, pct.loser), winner: side(wc, pct.winner), gap: r.paper_share - r.opp_share });
    }
    return out.sort((a, b) => b.gap - a.gap || a.game_id.localeCompare(b.game_id)).map(({ gap: _gap, ...g }) => g);
}
