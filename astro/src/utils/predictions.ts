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
import type { FeatureState } from './features';
import { LEAGUES, leaguePath } from './league';
import { cleanAbbreviation } from './misc';

export const PREDICTION_LEAGUES = ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const;
export type PredictionLeague = typeof PREDICTION_LEAGUES[number];
export type FootballTracker = Extract<PredictionLeague, 'cfb' | 'nfl'>;
export const isFootballTracker = (league: PredictionLeague): league is FootballTracker => league === 'cfb' || league === 'nfl';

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
    /** football: the season whose Net Adj EPA/play the projection used (the pregame page's summary season);
     * basketball: the rated_priors season read */
    basis: number
    /** when the projection was recorded, epoch ms; always before kickoff */
    at: number
    final?: { home: number; away: number; at: number }
}

/** Each league's first season with records: the tracker starts from its deploy, never earlier. A season is ESPN's
 * season year: basketball's END year (2027 is 2026-27), a WNBA season its own year (2026's ended before the deploy). */
export const FIRST_TRACKED_SEASON: Record<PredictionLeague, number> = { cfb: 2026, nfl: 2026, nba: 2027, wnba: 2027, mbb: 2027, wbb: 2027 };
/** Basketball's season by the calendar: a WNBA season is its year; the others' END year turns over in September
 * (opening nights are in October and November), so a new season is offered before the config's last known one moves. */
export function basketballSeasonOn(league: Exclude<PredictionLeague, FootballTracker>, now: number): number {
    const d = new Date(now);
    return league === 'wnba' || d.getUTCMonth() < 8 ? d.getUTCFullYear() : d.getUTCFullYear() + 1;
}
/** The seasons a league's page offers, newest first: its first tracked season through the league's current one. */
export function trackedSeasons(league: PredictionLeague = 'cfb', now: number = Date.now()): number[] {
    const first = FIRST_TRACKED_SEASON[league];
    const last = isFootballTracker(league) ? Math.max(first, CURRENT_YEAR)
        : Math.max(first, LEAGUES[league].seasons.at(-1)!, basketballSeasonOn(league, now));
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
export interface PriorRow { home: string; margin: number | null; pHome: number | null }
/** Basketball's projection from game id -> its rated_priors row; none when the row's home side is not ESPN's or a number is missing, as the card. */
export function priorProjector(rows: ReadonlyMap<string, PriorRow>): Projector {
    return (h, _a, _neutral, gameId) => {
        const r = rows.get(gameId);
        return r && r.home === h && finite(r.margin) && finite(r.pHome) ? { margin: r.margin, pHome: r.pHome } : null;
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
    const { home, away } = sides(e);
    if (!home?.id || !away?.id) return null;
    const neutral = comp?.neutralSite === true;
    const projector = typeof project === 'function' ? project : epaProjector(league as FootballTracker, project);
    const p = projector(String(home.id), String(away.id), neutral, String(e.id));
    if (!p) return null;
    const season = Number(e.season?.year);
    if (!Number.isInteger(season)) return null;
    const football = isFootballTracker(league);
    return {
        v: 1, league, season, seasonType: Number(e.season?.type ?? 2), week: football ? e.week?.number ?? null : null, gameId: String(e.id),
        kickoff: new Date(kickoff).toISOString(),
        home: { id: String(home.id), abbr: cleanAbbreviation(home.team) },
        away: { id: String(away.id), abbr: cleanAbbreviation(away.team) },
        neutral, margin: p.margin, pHome: p.pHome, basis: football ? summaryYearFor(season) : season, at: now,
    };
}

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
/** one period's scores: a football week, a basketball month (periodOf) */
export interface WeekRow { seasonType: number; week: number | null; label: string; scored: number; correct: number; decided: number; brier: number }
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
