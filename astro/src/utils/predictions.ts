/**
 * The model prediction tracker ('prediction-tracker'): the pure half. Every league records the number its own pregame
 * page shows, nothing the site does not show:
 * - football: the GameEssentials number, the Net Adj EPA/play margin (resources/sdv.ts calculatePredictedPointMargin,
 *   home minus away, home edge unless neutral) and its win probability (calculatePredictedWinProb). The NFL's needs the
 *   games behind the weaker team's rating (NFL_PREGAME_PREDICTION) and this season's ratings, as PreGamePage.astro.
 * - basketball: the pregame card's, the game's rated_priors row (resources/pregameProjection.ts: the pros' rated prior,
 *   college's row as published), only when the row's home side is ESPN's (routes/basketball/game.ts readProjection).
 * Neither is stored by the site, so the tracker records it itself: a cron snapshot (resources/predictions.ts) writes each
 * scheduled game's projection BEFORE kickoff and attaches the final score afterwards. A game that has started is never
 * recorded, so nothing here is rebuilt from after-the-fact data, and tracking starts from the first snapshot.
 */
import type { ESPNScheduleEvent } from '../resources/espn';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../resources/sdv';
import { CURRENT_YEAR, METRIC_YEAR } from './constants';
import { isFeatureEnabled, isFeaturePublic, type FeatureState } from './features';
import { LEAGUES, leaguePath } from './league';
import { cleanAbbreviation } from './misc';
import {
    FIRST_TRACKED_SEASON, PREDICTION_LEAGUES, isFootballTracker, latestPredictionSeason, matchesPredictionTeams,
    type FootballTracker, type PredictionLeague, type PredictionRecord,
} from './predictionScores';

export * from './predictionScores';

/** The flag that shows each league's pregame number (null: always shown). The snapshot never records a number the site
 * does not show, so a league whose flag is off records nothing. */
export const PREGAME_FLAG: Record<PredictionLeague, string | null> = {
    cfb: null, nfl: 'nfl-pregame-projection', nba: 'bball-pregame-projection', wnba: 'bball-pregame-projection',
    mbb: 'bball-pregame-projection', wbb: 'bball-pregame-projection',
};
export function pregameShown(league: PredictionLeague, flags: Record<string, FeatureState | undefined>): boolean {
    const f = PREGAME_FLAG[league];
    return f === null || (flags[f] ?? 'off') !== 'off';
}
/**
 * The flags that open a league's tracker page. Basketball's also opens with its own log ('bball-prediction-log'), so the
 * basketball sections do not wait for football's page; every league's needs its pregame number shown (PREGAME_FLAG).
 */
function trackerOpen(league: PredictionLeague, on: (flag: string) => boolean): boolean {
    const pregame = PREGAME_FLAG[league];
    return (on('prediction-tracker') || (!isFootballTracker(league) && on('bball-prediction-log'))) && (pregame === null || on(pregame));
}
export const predictionTrackerEnabled = (league: PredictionLeague, locals: Parameters<typeof isFeatureEnabled>[1]): boolean => trackerOpen(league, (f) => isFeatureEnabled(f, locals));
/** Public, or an admin's override: what the Header lists outside college football. */
export const predictionTrackerPublic = (league: PredictionLeague, locals: Parameters<typeof isFeaturePublic>[1]): boolean => trackerOpen(league, (f) => isFeaturePublic(f, locals));
/** Every 30 minutes: a game's projection is kept fresh up to kickoff and its final is picked up within half an hour. */
const SNAPSHOT_EVERY_MIN = 30;

/** The seasons a league's page offers, newest first: its first tracked season through the league's current one. */
export function trackedSeasons(league: PredictionLeague = 'cfb', now: number = Date.now()): number[] {
    const first = FIRST_TRACKED_SEASON[league];
    const last = latestPredictionSeason(league, now, isFootballTracker(league) ? CURRENT_YEAR : LEAGUES[league].seasons.at(-1)!);
    return Array.from({ length: last - first + 1 }, (_, i) => last - i);
}

/** Each league's page: /predictions (college football), /nfl/predictions, /nba/predictions and so on. */
export const predictionTrackerPath = (league: PredictionLeague) => leaguePath(league, '/predictions');
const TRACKER_PATHS = new Map<string, PredictionLeague>(PREDICTION_LEAGUES.map((l) => [predictionTrackerPath(l), l]));
/** The league whose tracker page `path` is, or null. */
export function predictionTrackerLeague(path: string): PredictionLeague | null {
    return TRACKER_PATHS.get(path.replace(/\/$/, '')) ?? null;
}
export function isPredictionTrackerPath(path: string): boolean {
    return predictionTrackerLeague(path) !== null;
}

/** The pregame page's summary season (PreGamePage.astro): the metric year while the current season has no numbers yet. */
export function summaryYearFor(season: number): number {
    return season === CURRENT_YEAR && CURRENT_YEAR !== METRIC_YEAR ? METRIC_YEAR : season;
}

/** The cron runs the snapshot on these minutes, and only while the flag is not 'off' ('preview' records too, so the page has data when it is promoted). */
export function shouldSnapshot(scheduledMinute: number, flag: FeatureState | undefined): boolean {
    return (flag ?? 'off') !== 'off' && scheduledMinute % SNAPSHOT_EVERY_MIN === 0;
}

// Apply the same identity rules before recording a line and before scoring it.
// Array positions are not a home designation, including on neutral courts.
const sides = (e: ESPNScheduleEvent) => {
    const game = e.competitions?.[0];
    if (!game || e.competitions?.length !== 1 || !/^[1-9][0-9]*$/.test(String(e.id)) || String(game.id) !== String(e.id)
        || !Array.isArray(game.competitors) || game.competitors.length !== 2) return null;
    const home = game.competitors.find(c => c?.homeAway === 'home');
    const away = game.competitors.find(c => c?.homeAway === 'away');
    if (!home || !away || String(home.id) === String(away.id)) return null;
    for (const club of [home, away]) {
        if (!/^[1-9][0-9]*$/.test(String(club.id)) ||
            (club.team?.id != null && String(club.team.id) !== String(club.id))) return null;
    }
    return { home, away };
};

/**
 * The line ESPN lists for a scheduled game, or null. `spread` is the home side's (negative: home favoured) in every league:
 * the same number as `pointSpread.home.close.line` on all 48 priced games of the 2026-12-25 boards. ESPN prices few women's
 * college games, and drops a game's odds once it ends.
 */
function listedLine(e: ESPNScheduleEvent): { spread: number; book: string } | null {
    const odds = (e.competitions?.[0] as { odds?: ({ spread?: unknown; provider?: { name?: string } } | null)[] } | undefined)?.odds ?? [];
    for (const o of odds) if (finite(o?.spread)) return { spread: o.spread, book: String(o.provider?.name ?? '') };
    return null;
}

/** home id, away id, neutral site, game id -> the pregame page's home margin and win probability, or null (no projection shown) */
export type Projector = (home: string, away: string, neutral: boolean, gameId: string) => { margin: number; pHome: number } | null;

const finite = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

/**
 * Football's projection from team id -> the summary season's net_adj_epa (the NFL's with the games behind it,
 * `valid_games`: the slope is set by the weaker rating's, and a team without them gets none, as on the page).
 */
export function epaProjector(league: FootballTracker, ratings: ReadonlyMap<string, number | { net: number; games: number | null }>): Projector {
    const net = (r: number | { net: number } | undefined) => (typeof r === 'number' ? r : r?.net);
    const games = (r: number | { games: number | null } | undefined) => (typeof r === 'object' ? r.games ?? NaN : NaN);
    return (h, a, neutral) => {
        const rh = ratings.get(h), ra = ratings.get(a);
        // PreGamePage.astro: Math.min over both teams' valid_games, so a missing count is no NFL projection
        const margin = calculatePredictedPointMargin(net(ra), net(rh), neutral, league, league === 'nfl' ? Math.min(games(rh), games(ra)) : undefined);
        const pHome = calculatePredictedWinProb(margin, league);
        return finite(margin) && finite(pHome) ? { margin, pHome } : null;
    };
}

/** One game's pregame card numbers from its rated_priors row (the pros' wp_prior_* columns, college's own). */
export interface PriorRow { home: string; away: string | null; margin: number | null; pHome: number | null }
/** Basketball's projection from game id -> its rated_priors row; require the card's home side and numbers, plus the college opponent. */
export function priorProjector(rows: ReadonlyMap<string, PriorRow>, league: Exclude<PredictionLeague, FootballTracker>): Projector {
    const college = league === 'mbb' || league === 'wbb';
    return (h, a, _neutral, gameId) => {
        const r = rows.get(gameId);
        return r && r.home === h && (!college || r.away === a)
            && finite(r.margin) && finite(r.pHome) && r.pHome >= 0 && r.pHome <= 1 ? { margin: r.margin, pHome: r.pHome } : null;
    };
}

/**
 * A scheduled game's projection as the pregame page would show it now, or null: the game has started, is final, its
 * start time has passed, or the page shows no projection for it. `project` is the league's Projector; a plain map is
 * college football's team id -> net_adj_epa only (the NFL needs games played: nflRatingsBySeason; basketball a Projector).
 */
export function buildPrediction(e: ESPNScheduleEvent, league: PredictionLeague, project: Projector | ReadonlyMap<string, number>, now: number): PredictionRecord | null {
    if (typeof project !== 'function' && league !== 'cfb') throw new Error(`buildPrediction: a plain ratings map is college football's only, not ${league}'s`);
    const comp = e.competitions?.[0];
    const status: any = comp?.status ?? e.status;
    const kickoff = Date.parse(e.date ?? comp?.date);
    if (status?.type?.state !== 'pre' || status?.type?.completed === true || !Number.isFinite(kickoff) || now >= kickoff) return null;
    const teams = sides(e);
    if (!teams) return null;
    const { home, away } = teams;
    const neutral = comp?.neutralSite === true;
    const projector = typeof project === 'function' ? project : epaProjector(league as FootballTracker, project);
    const p = projector(String(home.id), String(away.id), neutral, String(e.id));
    if (!p) return null;
    const season = Number(e.season?.year);
    if (!Number.isInteger(season)) return null;
    const football = isFootballTracker(league);
    const line = listedLine(e);
    return {
        v: 1, league, season, seasonType: Number(e.season?.type ?? 2), week: football ? e.week?.number ?? null : null, gameId: String(e.id),
        kickoff: new Date(kickoff).toISOString(),
        home: { id: String(home.id), abbr: cleanAbbreviation(home.team) },
        away: { id: String(away.id), abbr: cleanAbbreviation(away.team) },
        neutral, margin: p.margin, pHome: p.pHome, basis: football ? summaryYearFor(season) : season, at: now,
        ...(line ? { line: { ...line, at: now } } : {}),
    };
}

// A spread is relative to the home team at capture. A new designation needs
// its own quote, even when the book and numeric spread happen to be equal.
function canKeepLine(prior: PredictionRecord, next: PredictionRecord): boolean {
    return prior.league === next.league && prior.season === next.season && prior.seasonType === next.seasonType
        && prior.gameId === next.gameId && matchesPredictionTeams(prior, next.home?.id, next.away?.id)
        && (!prior.line || prior.line.at < Date.parse(next.kickoff));
}

// A line move does not advance the projection timestamp. A key read can lag
// the list on the quote alone, even when its projection is more recent.
export function hasCurrentPredictionLine(listed: PredictionRecord, current: PredictionRecord): boolean {
    const quote = listed.line;
    if (!quote || !canKeepLine(listed, current)) return true;
    const line = current.line;
    return !!line && (line.at > quote.at
        || (line.at === quote.at && line.spread === quote.spread && line.book === quote.book));
}

/**
 * What to store for a game already recorded, or null when nothing changed. An unchanged projection keeps the time it was
 * first recorded. Retain the first read of an unchanged or dropped line only for the same teams and designation.
 */
export function mergePrediction(prior: PredictionRecord, next: PredictionRecord): PredictionRecord | null {
    if (prior.final) return null;
    if (!canKeepLine(prior, next)) return next;
    const same = sameProjection(prior, next);
    const moved = next.line !== undefined && (next.line.spread !== prior.line?.spread || next.line.book !== prior.line.book);
    if (same && !moved) return null;
    const line = moved ? next.line : prior.line;
    return { ...(same ? prior : next), ...(line ? { line } : {}) };
}

/** Same projection and same game details (teams, schedule, week, basis), whatever the line: re-recording it would only move `at`. */
function sameProjection(a: PredictionRecord, b: PredictionRecord): boolean {
    const { at: _a, final: _af, line: _al, ...x } = a;
    const { at: _b, final: _bf, line: _bl, ...y } = b;
    return JSON.stringify(x) === JSON.stringify(y);
}

/** A final must name both original sides explicitly. Never rely on array order here. */
export function canSettlePrediction(record: PredictionRecord, e: ESPNScheduleEvent): boolean {
    const teams = sides(e);
    return !!teams && record.gameId === String(e.id) && record.season === Number(e.season?.year)
        && record.seasonType === Number(e.season?.type) && matchesPredictionTeams(record, teams.home.id, teams.away.id);
}

/** A game that was not played out: ESPN can mark one `completed` with a placeholder score (0-0, 1-0). */
const NOT_PLAYED = /CANCEL|FORFEIT|ABANDON|POSTPONE|SUSPEND/;

/**
 * The final score of a game that was played to the end, or null. Only a `STATUS_FINAL*` status name counts (an
 * overtime final is STATUS_FINAL too); a cancelled, forfeited, abandoned, postponed or suspended game is never
 * settled, whatever `completed` and the score say (resources/espn.ts ESPN_INVALID_GAME_STATUS_NAMES,
 * basketball/hub.ts NOT_NEXT).
 */
export function finalScore(e: ESPNScheduleEvent, league: PredictionLeague): { home: number; away: number } | null {
    const status: any = e.competitions?.[0]?.status ?? e.status;
    const name = String(status?.type?.name ?? '');
    if (status?.type?.completed !== true || !/^STATUS_FINAL/.test(name) || NOT_PLAYED.test(name)) return null;
    const teams = sides(e);
    if (!teams) return null;
    const { home, away } = teams;
    // a missing score is no final, never a 0 (Number(null) and Number('') are 0)
    const num = (v: unknown) => typeof v === 'number' ? v
        : typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v) ? Number(v) : NaN;
    const hs = num(home?.score), as = num(away?.score);
    if (!Number.isSafeInteger(hs) || hs < 0 || !Number.isSafeInteger(as) || as < 0) return null;
    // The college scoreboard can change after the first final. A tie or a
    // contradictory winner must wait for a later poll, before the one KV write.
    if ((league === 'mbb' || league === 'wbb') && (hs === as
        || (home.winner !== undefined && home.winner !== (hs > as))
        || (away.winner !== undefined && away.winner !== (as > hs)))) return null;
    return { home: hs, away: as };
}
