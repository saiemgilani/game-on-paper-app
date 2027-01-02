// Shared by the Worker and the read-only qualification CLI. Keep this module
// independent of Worker bindings, config and game projection services.
export const PREDICTION_LEAGUES = ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const;
export type PredictionLeague = typeof PREDICTION_LEAGUES[number];
export type FootballTracker = Extract<PredictionLeague, 'cfb' | 'nfl'>;
export const isFootballTracker = (league: PredictionLeague): league is FootballTracker => league === 'cfb' || league === 'nfl';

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
    /** football: the season whose Net Adj EPA/play the projection used (the pregame page's summary season);
     * basketball: the rated_priors season read */
    basis: number
    /** when the projection was recorded, epoch ms; always before kickoff */
    at: number
    /** the market line on ESPN's scoreboard at the snapshot (none listed: absent): the home spread (negative: home favoured),
     * its book, and when the snapshot first read that number, epoch ms. A later number replaces it until the start. */
    line?: { spread: number; book: string; at: number }
    final?: { home: number; away: number; at: number }
}

/** Scores are relative to the home and away slots at capture. Never infer a swap. */
export function matchesPredictionTeams(record: PredictionRecord, home: unknown, away: unknown): boolean {
    const matches = (id: unknown, expected?: string) =>
        (typeof id === 'string' || Number.isSafeInteger(id)) && String(id) === expected && /^[1-9]\d*$/.test(String(id));
    return matches(home, record.home?.id) && matches(away, record.away?.id) && record.home.id !== record.away.id;
}

// One complete, season-scoped schedule for the tracker and the independent
// qualification check. Never fetch individual games from private tracker IDs.
const COLLEGE_FINAL_LIMIT = 10_000;
export function collegeFinalQuery(season: number) {
    return {
        season: String(season),
        select: 'season,id,season_type,status_type_completed,status_type_name,home_score,away_score,home_id,away_id',
        limit: String(COLLEGE_FINAL_LIMIT), status_type_completed: 'true',
    };
}

type CollegeSchedule = { data: Record<string, unknown>[]; count?: number; next?: unknown };
type CollegeHold = 'unavailable' | 'missing' | 'reversed' | 'score' | 'unverified';
export interface CollegeReview { held: Map<string, CollegeHold>; unavailable: boolean }

function collegeFinalIndex(schedule: CollegeSchedule | null, season: number) {
    if (!schedule || !Array.isArray(schedule.data) || schedule.data.length >= COLLEGE_FINAL_LIMIT
        || schedule.count !== schedule.data.length || schedule.next !== null) return null;
    const rows = new Map<string, Record<string, unknown>>();
    for (const row of schedule.data) {
        if (row?.season !== season || !Number.isSafeInteger(row.id) || Number(row.id) <= 0 || rows.has(String(row.id))) return null;
        rows.set(String(row.id), row);
    }
    return rows;
}

function validPoints(score: unknown): score is number {
    return typeof score === 'number' && Number.isSafeInteger(score) && score >= 0;
}

/** Read-only. Preserve every pregame projection. A missing, reversed or disputed final cannot determine a winner. */
export function reviewCollegeFinals(records: PredictionRecord[], league: 'mbb' | 'wbb', season: number, schedule: CollegeSchedule | null) {
    const rows = collegeFinalIndex(schedule, season);
    const held = new Map<string, CollegeHold>();
    const checked = records.map(record => {
        if (!record.final) return record;
        const row = rows?.get(record.gameId);
        const { final, ...projection } = record;
        // Describe only what this schedule shows. A reversal does not prove
        // that the scores were swapped or that either result is correct.
        let reason: CollegeHold = 'unverified';
        if (!rows) reason = 'unavailable';
        else if (!row) reason = 'missing';
        else if (record.league === league && record.season === season
            && row.status_type_completed === true && row.status_type_name === 'STATUS_FINAL'
            && [1, 2, 3].includes(record.seasonType) && row.season_type === record.seasonType
            && Number.isSafeInteger(final.at) && final.at >= Date.parse(record.kickoff)) {
            if (matchesPredictionTeams(record, row.away_id, row.home_id)) reason = 'reversed';
            else if (matchesPredictionTeams(record, row.home_id, row.away_id)
                && validPoints(final.home) && validPoints(final.away)
                && validPoints(row.home_score) && validPoints(row.away_score)) {
                if (final.home !== row.home_score || final.away !== row.away_score) reason = 'score';
                else if (final.home !== final.away) return record;
            }
        }
        held.set(record.gameId, reason);
        return projection;
    });
    return { records: checked, review: { held, unavailable: rows === null } };
}

/** Each league's first season with records: the tracker starts from its deploy, never earlier. A season is ESPN's
 * season year: basketball's END year (2027 is 2026-27), a WNBA season its own year (2026's ended before the deploy). */
export const FIRST_TRACKED_SEASON: Record<PredictionLeague, number> = { cfb: 2026, nfl: 2026, nba: 2027, wnba: 2027, mbb: 2027, wbb: 2027 };

/** Basketball's season by the calendar: a WNBA season is its year; the others' END year turns over in September
 * (opening nights are in October and November), so a new season is offered before the config's last known one moves. */
function basketballSeasonOn(league: Exclude<PredictionLeague, FootballTracker>, now: number): number {
    const d = new Date(now);
    return league === 'wnba' || d.getUTCMonth() < 8 ? d.getUTCFullYear() : d.getUTCFullYear() + 1;
}

/** Football uses the build's season. Basketball may advance ahead of its latest published season. */
export function latestPredictionSeason(league: PredictionLeague, now: number, latest: number): number {
    const calendar = isFootballTracker(league) ? latest : basketballSeasonOn(league, now);
    return Math.max(FIRST_TRACKED_SEASON[league], latest, calendar);
}

/** `pred:v1:<league>:<season>:<game id>` in the SESSION KV, the record in the key's metadata (one list reads a season). */
export const predictionPrefix = (league: string, season: number) => `pred:v1:${league}:${season}:`;
export const predictionKey = (league: string, season: number, gameId: string) => `${predictionPrefix(league, season)}${gameId}`;

/** Basketball has no weeks: its records group by the month of the start, Eastern (the scoreboard's day). */
const monthOf = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(iso)).reduce((o, p) => ({ ...o, [p.type]: p.value }), {} as Record<string, string>);
/** The period a record is grouped under: a sortable key and its label ("Week 14", "Post 1"; "Dec 2026"). */
export function periodOf(r: Pick<PredictionRecord, 'league' | 'seasonType' | 'week' | 'kickoff'>): { key: string; label: string } {
    if (isFootballTracker(r.league)) {
        const label = r.seasonType === 3 ? (r.week != null ? `Post ${r.week}` : 'Post') : r.week != null ? `Week ${r.week}` : '';
        return { key: `${r.seasonType}:${r.week == null ? '' : String(r.week).padStart(3, '0')}`, label };
    }
    const m = monthOf(r.kickoff);
    const label = new Date(Date.UTC(Number(m.year), Number(m.month) - 1, 15)).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    return { key: `${m.year}-${m.month}`, label };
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

/** The record's own line, when it was read before the start it settled against (the projection's own rule, isLeakFree). */
export function savedSpread(r: Pick<PredictionRecord, 'kickoff' | 'line'>): number | null {
    return r.line && r.line.at < Date.parse(r.kickoff) ? r.line.spread : null;
}

// ---- scoring ----

interface CalibrationBin { label: string; lo: number; hi: number; n: number; predicted: number | null; observed: number | null }
/** one period's scores: a football week, a basketball month (periodOf) */
interface WeekRow { seasonType: number; week: number | null; label: string; scored: number; correct: number; decided: number; brier: number }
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
    const weeks = new Map<string, WeekRow & { brierSum: number; key: string }>();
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
        const { key: wk, label } = periodOf(r);
        const row = weeks.get(wk) ?? { seasonType: r.seasonType, week: r.week, label, key: wk, scored: 0, correct: 0, decided: 0, brier: 0, brierSum: 0 };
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
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
            .map(({ brierSum: s, key: _k, ...w }) => ({ ...w, brier: s / w.scored })),
    };
}

// A margin pick can disagree with the probability favorite. Keep such picks
// distinct from ties and even projections, without changing tracker scoring.
export function calibrationSummary(score: PredictionScore) {
    const bins = score.calibration.filter((bin): bin is CalibrationBin & { observed: number; predicted: number } => bin.n > 0 && bin.observed !== null && bin.predicted !== null);
    const n = bins.reduce((sum, bin) => sum + bin.n, 0);
    const gap = bins.reduce((sum, bin) => sum + bin.n * Math.abs(bin.observed - bin.predicted), 0);
    return {
        decisions: score.decided, noDecision: score.scored - score.decided,
        binned: n, unbinned: score.decided - n, weightedAbsoluteGap: n ? gap / n : null,
        bins: bins.map(({ label, n, predicted, observed }) => {
            // Wilson 95% interval for the observed win rate of favorites.
            const z = 1.959963984540054;
            const denom = 1 + z * z / n;
            const center = (observed + z * z / (2 * n)) / denom;
            const half = z * Math.sqrt(observed * (1 - observed) / n + z * z / (4 * n * n)) / denom;
            return { label, n, predicted, observed,
                interval: [Math.max(0, center - half), Math.min(1, center + half)] };
        }),
    };
}
