/**
 * "Where the numbers disagreed" (roadmap TFD-7, behind 'disagreed-results'): a CFB week's finals in which a team with
 * a Deserved Win % of at least MIN_LOSER_SHARE lost.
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
import { LEAGUES, leagueSource, nflPostseasonWeeks, nflRegularSeasonWeeks, type League } from '../utils/league';
import { isFeatureEnabled } from '../utils/features';
import { AVAILABLE_SEASONS, CURRENT_YEAR, NFL_DESERVED_WINS_FIRST_SEASON } from '../utils/constants';

const TTL = 60 * 60 * 6;
/**
 * The smallest losing share listed (M-LUCK review B2): a deliberately conservative, symmetric cut. The fit's holdout
 * calibration (python/tests/fixtures/paper_index_oracle.json, provenance.calibration: P(home won) binned by the home
 * share, 1,902 games, refit 2026-12-14) misses in its near-even bins in both directions: home teams win more than
 * predicted in 0.4-0.5 (0.45 -> 0.52, n=63) and less in 0.5-0.6 (0.55 -> 0.52, n=46), each within about 1.2 standard
 * errors. So a loser at 0.50-0.59 is often no disagreement at all; with bins this small, the site lists none rather
 * than a one-sided rule. From the 0.6-0.7 bin on, home teams win at least as often as predicted (0.65 -> 0.69, 0.75 ->
 * 0.83, 0.85 -> 0.89), so a 60% loser is a real disagreement. Must stay at or above 0.505, or a printed loser could
 * round to 50-50 (a test pins this).
 *
 * The NFL fit's holdout (sdv-py tests/fixtures/paper_index/paper_index_oracle_nfl.json, 2022-2025) misses most in its
 * 0.5-0.6 bin too, the other way (0.56 -> 0.49, n=72); from 0.6 on its teams win at least as often as predicted (0.65 ->
 * 0.69, 0.76 -> 0.90, 0.85 -> 0.87), so a 60% loser is as much a disagreement there and the NFL keeps the same cut.
 */
export const MIN_LOSER_SHARE = 0.6;
/** the week route waits on this read before the page is sent (routes/week.ts loadWeek), so a slow API delays the page by at most this */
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

/**
 * The last week of each season type with Paper Index rows. cfb.paper_index_games 2004-2026 (read 2026-12-04): the
 * regular season (type 2) runs from week 1 to 15 or 16, and every postseason game (type 3, bowls and the playoff alike)
 * is week 1. ESPN folds a "week 0" into week 1, so no week 0 exists. The regular season keeps one week of room for a
 * calendar change. Types 4 and 5 hold a stray game or two in a few seasons, on week pages the site never links. A week
 * URL outside these is not read.
 */
export const MAX_PAPER_INDEX_WEEK: Readonly<Record<2 | 3, number>> = { 2: 17, 3: 1 };
/**
 * nfl.paper_index_games (read 2026-12-10): the regular season runs to week 17 (18 from 2021) and ESPN restarts the
 * postseason at week 1 (wild card); the Super Bowl is week 4 before 2009 and 5 after a Pro Bowl week 4 from 2009 to 2025,
 * and the Pro Bowl week has no rows (utils/league.ts nflRegularSeasonWeeks / nflPostseasonWeeks). The NFL section
 * starts in 2008, the first season of the unbroken fully scored run (constants.ts NFL_DESERVED_WINS_FIRST_SEASON).
 */
function nflPaperIndexWeek(season: number, seasontype: number, week: number): boolean {
    if (seasontype === 2) return week <= nflRegularSeasonWeeks(season);
    const round = nflPostseasonWeeks(season)[week - 1];
    return round !== undefined && round !== 'Pro Bowl';
}

/**
 * Whether a week URL names a week that can have Paper Index rows: a listed season or the one after it (so a season
 * the producer has started is read before CURRENT_YEAR moves), type 2 (CFB weeks 1-17, NFL the season's 17 or 18) or 3
 * (CFB week 1, NFL the postseason's rounds but the Pro Bowl), NFL from NFL_DESERVED_WINS_FIRST_SEASON. Any other season, type or week in a URL would be a distinct cache key and
 * a distinct Data API read, so it is never read.
 */
export function paperIndexWeekReadable(season: number, seasontype: number, week: number, league: League = 'cfb'): boolean {
    const nfl = league === 'nfl';
    const seasons = nfl ? LEAGUES.nfl.seasons.filter((s) => s >= NFL_DESERVED_WINS_FIRST_SEASON) : AVAILABLE_SEASONS;
    return (seasons.includes(season) || season === CURRENT_YEAR + 1) && (seasontype === 2 || seasontype === 3)
        && Number.isInteger(week) && week >= 1 && (nfl ? nflPaperIndexWeek(season, seasontype, week) : week <= MAX_PAPER_INDEX_WEEK[seasontype]);
}

/** Whether a league's week pages carry the section: 'disagreed-results' (CFB) or 'nfl-disagreed-results'; no other league has the table. */
export function disagreedResultsOn(league: League | undefined, locals: Parameters<typeof isFeatureEnabled>[1]): boolean {
    return league === 'cfb' ? isFeatureEnabled('disagreed-results', locals) : league === 'nfl' && isFeatureEnabled('nfl-disagreed-results', locals);
}

/**
 * The week's rows; strict, so an outage or a timeout throws (the section then shows nothing). A week that cannot exist
 * (paperIndexWeekReadable) has no rows and is not read.
 */
export function retrievePaperIndexWeek(season: number, seasontype: number, week: number, league: League = 'cfb'): Promise<PaperIndexGameRow[]> {
    if (!paperIndexWeekReadable(season, seasontype, week, league)) return Promise.resolve([]);
    return retrieveRowsFrom<PaperIndexGameRow>(leagueSource(league), 'paper_index_games', {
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

/** The page's completed games whose loser had a Deserved Win % of at least MIN_LOSER_SHARE, the widest gap first. */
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
