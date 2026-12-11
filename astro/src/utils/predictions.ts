/**
 * The model prediction tracker ('prediction-tracker'): the pure half. College football only: the NFL projection
 * (NFL_PREGAME_PREDICTION, behind 'nfl-pregame-projection') needs each team's games played, which the tracker does not
 * read, so it records no NFL game. The site's pregame projection is the pregame
 * page's GameEssentials number: the Net Adj EPA/play margin (resources/sdv.ts calculatePredictedPointMargin, home
 * minus away, home edge unless neutral) and its win probability (calculatePredictedWinProb). It is computed at render
 * and was never stored, so the tracker records it itself: a cron snapshot (resources/predictions.ts) writes each
 * scheduled game's projection BEFORE kickoff and attaches the final score afterwards. A game that has started is never
 * recorded, so nothing here is rebuilt from after-the-fact data, and tracking starts from the first snapshot.
 */
import type { ESPNScheduleEvent } from '../resources/espn';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../resources/sdv';
import { CURRENT_YEAR, METRIC_YEAR } from './constants';
import type { FeatureState } from './features';
import { cleanAbbreviation } from './misc';

export const PREDICTION_LEAGUES = ['cfb'] as const;
export type PredictionLeague = typeof PREDICTION_LEAGUES[number];
/** Every 30 minutes: a game's projection is kept fresh up to kickoff and its final is picked up within half an hour. */
export const SNAPSHOT_EVERY_MIN = 30;

export interface PredictionRecord {
    v: 1
    league: PredictionLeague
    season: number
    seasonType: number
    week: number | null
    gameId: string
    /** ESPN's scheduled start, ISO; on a settled record, the final event's start */
    kickoff: string
    /** the start the projection was recorded against, when the final event's differs (a corrected schedule) */
    recordedKickoff?: string
    home: { id: string; abbr: string }
    away: { id: string; abbr: string }
    neutral: boolean
    /** projected home margin in points (home minus away) */
    margin: number
    /** projected home win probability, 0-1 */
    pHome: number
    /** the season whose Net Adj EPA/play the projection used (the pregame page's summary season) */
    basis: number
    /** when the projection was recorded, epoch ms; always before kickoff */
    at: number
    final?: { home: number; away: number; at: number }
}

/** The first season with records: the tracker starts from its deploy, never earlier. */
export const FIRST_TRACKED_SEASON = 2026;
/** The seasons the page offers, newest first. */
export function trackedSeasons(): number[] {
    return Array.from({ length: Math.max(1, CURRENT_YEAR - FIRST_TRACKED_SEASON + 1) }, (_, i) => CURRENT_YEAR - i);
}

/** The tracker's page: /predictions (college football). */
export function isPredictionTrackerPath(path: string): boolean {
    return path.replace(/\/$/, '') === '/predictions';
}

/** `pred:v1:<league>:<season>:<game id>` in the SESSION KV, the record in the key's metadata (one list reads a season). */
export const predictionPrefix = (league: string, season: number) => `pred:v1:${league}:${season}:`;
export const predictionKey = (league: string, season: number, gameId: string) => `${predictionPrefix(league, season)}${gameId}`;

/** The pregame page's summary season (PreGamePage.astro): the metric year while the current season has no numbers yet. */
export function summaryYearFor(season: number): number {
    return season === CURRENT_YEAR && CURRENT_YEAR !== METRIC_YEAR ? METRIC_YEAR : season;
}

/** The cron runs the snapshot on these minutes, and only while the flag is not 'off' ('preview' records too, so the page has data when it is promoted). */
export function shouldSnapshot(scheduledMinute: number, flag: FeatureState | undefined): boolean {
    return (flag ?? 'off') !== 'off' && scheduledMinute % SNAPSHOT_EVERY_MIN === 0;
}

const sides = (e: ESPNScheduleEvent) => {
    const comps = e.competitions?.[0]?.competitors ?? [];
    const home = comps.find((c: any) => c.homeAway === 'home') ?? comps[0];
    const away = comps.find((c: any) => c.homeAway === 'away') ?? comps[1];
    return { home, away };
};

/**
 * A scheduled game's projection as the pregame page would show it now, or null: the game has started, is final, its
 * start time has passed, or either team has no Net Adj EPA/play (the page shows no projection then either).
 * `netAdjEpa` is team id -> the summary season's net_adj_epa.
 */
export function buildPrediction(e: ESPNScheduleEvent, league: PredictionLeague, netAdjEpa: ReadonlyMap<string, number>, now: number): PredictionRecord | null {
    const comp = e.competitions?.[0];
    const status: any = comp?.status ?? e.status;
    const kickoff = Date.parse(e.date ?? comp?.date);
    if (status?.type?.state !== 'pre' || status?.type?.completed === true || !Number.isFinite(kickoff) || now >= kickoff) return null;
    const { home, away } = sides(e);
    if (!home?.id || !away?.id) return null;
    const h = netAdjEpa.get(String(home.id)), a = netAdjEpa.get(String(away.id));
    const neutral = comp?.neutralSite === true;
    const margin = calculatePredictedPointMargin(a, h, neutral, league);
    const pHome = calculatePredictedWinProb(margin, league);
    if (margin == null || pHome == null || !Number.isFinite(margin) || !Number.isFinite(pHome)) return null;
    const season = Number(e.season?.year);
    if (!Number.isInteger(season)) return null;
    return {
        v: 1, league, season, seasonType: Number(e.season?.type ?? 2), week: e.week?.number ?? null, gameId: String(e.id),
        kickoff: new Date(kickoff).toISOString(),
        home: { id: String(home.id), abbr: cleanAbbreviation(home.team) },
        away: { id: String(away.id), abbr: cleanAbbreviation(away.team) },
        neutral, margin, pHome, basis: summaryYearFor(season), at: now,
    };
}

/** Same projection and same game details (teams, schedule, week, basis): re-recording it would only move `at`. */
export function sameProjection(a: PredictionRecord, b: PredictionRecord): boolean {
    const { at: _a, final: _af, ...x } = a;
    const { at: _b, final: _bf, ...y } = b;
    return JSON.stringify(x) === JSON.stringify(y);
}

/** A game that was not played out: ESPN can mark one `completed` with a placeholder score (0-0, 1-0). */
const NOT_PLAYED = /CANCEL|FORFEIT|ABANDON|POSTPONE|SUSPEND/;

/**
 * The final score of a game that was played to the end, or null. Only a `STATUS_FINAL*` status name counts (an
 * overtime final is STATUS_FINAL too); a cancelled, forfeited, abandoned, postponed or suspended game is never
 * settled, whatever `completed` and the score say (resources/espn.ts ESPN_INVALID_GAME_STATUS_NAMES,
 * basketball/hub.ts NOT_NEXT).
 */
export function finalScore(e: ESPNScheduleEvent): { home: number; away: number } | null {
    const status: any = e.competitions?.[0]?.status ?? e.status;
    const name = String(status?.type?.name ?? '');
    if (status?.type?.completed !== true || !/^STATUS_FINAL/.test(name) || NOT_PLAYED.test(name)) return null;
    const { home, away } = sides(e);
    // a missing score is no final, never a 0 (Number(null) and Number('') are 0)
    const num = (v: unknown) => (v === null || v === undefined || String(v).trim() === '' ? NaN : Number(v));
    const hs = num(home?.score), as = num(away?.score);
    return Number.isFinite(hs) && Number.isFinite(as) ? { home: hs, away: as } : null;
}

/**
 * Who the projection picked, from the margin's sign: 'home', 'away', or null for an exactly even margin. Never from
 * `pHome`: calculateNormCdf(0) (utils/misc.ts) is an approximation that reads 0.4999998, not 0.5, so an even margin
 * would look like an away pick.
 */
export function projectedWinner(r: Pick<PredictionRecord, 'margin'>): 'home' | 'away' | null {
    return r.margin > 0 ? 'home' : r.margin < 0 ? 'away' : null;
}

/** The guard every score passes: recorded strictly before the scheduled start. */
export function isLeakFree(r: PredictionRecord): boolean {
    const k = Date.parse(r.kickoff);
    return Number.isFinite(k) && Number.isFinite(r.at) && r.at < k;
}

// ---- scoring ----

export interface CalibrationBin { label: string; lo: number; hi: number; n: number; predicted: number | null; observed: number | null }
export interface WeekRow { seasonType: number; week: number | null; scored: number; correct: number; decided: number; brier: number }
export interface PredictionScore {
    /** final and leak-free: what every number below is over */
    scored: number
    /** recorded, not final yet */
    pending: number
    /** final but recorded at or after kickoff (never happens by construction; counted, never scored) */
    excluded: number
    /** scored games that were not ties and had a projected winner (not exactly 50%) */
    decided: number
    /** decided games the projected winner won */
    correct: number
    accuracy: number | null
    /** mean squared error of the home win probability (a tie counts as 0.5); lower is better, 0.25 is a coin flip */
    brier: number | null
    /** mean absolute error of the projected margin, points */
    marginMae: number | null
    calibration: CalibrationBin[]
    byWeek: WeekRow[]
}

const BIN_EDGES = [0.5, 0.6, 0.7, 0.8, 0.9, 1.0];

export function scorePredictions(records: readonly PredictionRecord[]): PredictionScore {
    let pending = 0, excluded = 0, decided = 0, correct = 0, brierSum = 0, maeSum = 0;
    const scoredRows: PredictionRecord[] = [];
    for (const r of records) {
        if (!r.final) { pending++; continue; }
        if (!isLeakFree(r)) { excluded++; continue; }
        scoredRows.push(r);
    }
    const bins = BIN_EDGES.slice(0, -1).map((lo, i) => ({ lo, hi: BIN_EDGES[i + 1], n: 0, pSum: 0, wins: 0 }));
    const weeks = new Map<string, WeekRow & { brierSum: number }>();
    for (const r of scoredRows) {
        const diff = r.final!.home - r.final!.away;
        const y = diff > 0 ? 1 : diff < 0 ? 0 : 0.5;
        const b = (r.pHome - y) ** 2;
        brierSum += b;
        maeSum += Math.abs(r.margin - diff);
        // an exactly even projection names no winner: like a tie, it is in the Brier score and out of the rest
        const pick = projectedWinner(r);
        const favHome = pick === null ? null : pick === 'home';
        const won = diff === 0 || favHome === null ? null : (favHome ? diff > 0 : diff < 0);
        if (won !== null) {
            decided++;
            if (won) correct++;
            const pFav = favHome ? r.pHome : 1 - r.pHome;
            const bin = bins.find((x, i) => pFav >= x.lo && (pFav < x.hi || i === bins.length - 1));
            if (bin) { bin.n++; bin.pSum += pFav; bin.wins += won ? 1 : 0; }
        }
        const wk = `${r.seasonType}:${r.week ?? ''}`;
        const row = weeks.get(wk) ?? { seasonType: r.seasonType, week: r.week, scored: 0, correct: 0, decided: 0, brier: 0, brierSum: 0 };
        row.scored++;
        row.brierSum += b;
        if (won !== null) { row.decided++; if (won) row.correct++; }
        weeks.set(wk, row);
    }
    const n = scoredRows.length;
    return {
        scored: n, pending, excluded, decided, correct,
        accuracy: decided ? correct / decided : null,
        brier: n ? brierSum / n : null,
        marginMae: n ? maeSum / n : null,
        calibration: bins.map((x) => ({
            label: `${Math.round(x.lo * 100)}-${Math.round(x.hi * 100)}%`, lo: x.lo, hi: x.hi, n: x.n,
            predicted: x.n ? x.pSum / x.n : null, observed: x.n ? x.wins / x.n : null,
        })),
        byWeek: [...weeks.values()]
            .sort((a, b) => a.seasonType - b.seasonType || (a.week ?? 0) - (b.week ?? 0))
            .map(({ brierSum: s, ...w }) => ({ ...w, brier: s / w.scored })),
    };
}
