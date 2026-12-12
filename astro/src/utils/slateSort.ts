// TFD-3 'slate-sorts': the CFB scoreboard's sort orders and its "red zone now" strip (the NFL's: 'nfl-slate-sorts').
// Pure: the page passes the slate (already in the scoreboard's live-first order) and the season's net_adj_epa by team
// id; the NFL's with each team's valid_games, which set its fit's slope (resources/predictions.ts nflRatingsBySeason).
import type { ESPNScheduleEvent } from '../resources/espn';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../resources/sdv';
import type { League } from './league';
import { cleanAbbreviation } from './misc';

export const SLATE_SORTS = [
    ['live', 'Live first'],
    ['margin', 'Closest projected margin'],
    ['wp', 'Closest win %'],
    ['quality', 'Game quality'],
] as const;
export type SlateSort = typeof SLATE_SORTS[number][0];

/** `?sort=`; anything else is the default, the scoreboard's own live-first order. */
export function parseSlateSort(value: string | null | undefined): SlateSort {
    return SLATE_SORTS.some(([k]) => k === value) ? value as SlateSort : 'live';
}

export type SlateMetrics = {
    /** Projected home margin (points), from both teams' current net adjusted EPA (for a game already played, ratings that include it). */
    margin: number | null
    /** Projected home win probability, 0-1, from the same ratings. */
    pHome: number | null
    /** Home win probability now: ESPN's live number for a game in progress, else the projection; null once final. */
    pHomeNow: number | null
    /** Game quality, 0-100 (qualityIndex), from the same ratings. */
    quality: number | null
}

const sides = (e: ESPNScheduleEvent) => {
    const comps = e.competitions?.[0]?.competitors ?? [];
    return { home: comps.find((c) => c.homeAway === 'home'), away: comps.find((c) => c.homeAway === 'away') };
};

/**
 * Game quality, 0-100: how good both teams are and how even the game is, together.
 * strength = the mean of the two teams' percentile ranks of net adjusted EPA in the season's pool (0 = the worst rated
 * team, 1 = the best); closeness = 1 - |2p - 1| for the projected home win probability p (1 at a toss-up, 0 at a lock).
 * quality = 100 * sqrt(strength * closeness): the geometric mean, so a lopsided game between two good teams and an even
 * game between two bad ones both score low. Null when a team is unrated or the pool has fewer than two teams.
 */
export function qualityIndex(homeRating: number | undefined, awayRating: number | undefined, pHome: number | null, pool: readonly number[]): number | null {
    if (homeRating == null || awayRating == null || pHome == null || !Number.isFinite(pHome) || pool.length < 2) return null;
    const pct = (v: number) => pool.filter((x) => x < v).length / (pool.length - 1);
    // a rating from outside the pool (it never is on the page) would still land in 0-1: below the worst is 0, above the best 1
    const strength = (pct(homeRating) + pct(awayRating)) / 2;
    const closeness = 1 - Math.abs(2 * pHome - 1);
    return Math.round(100 * Math.sqrt(strength * closeness));
}

export type SlateRating = number | { net: number; games: number | null };
const netOf = (r: SlateRating | undefined) => (typeof r === 'number' ? r : r?.net);
const gamesOf = (r: SlateRating | undefined) => (typeof r === 'object' ? r.games : null);

export function slateMetrics(e: ESPNScheduleEvent, ratings: ReadonlyMap<string, SlateRating>, league: League): SlateMetrics {
    const { home, away } = sides(e);
    const comp = e.competitions?.[0];
    const rh = home ? ratings.get(String(home.id)) : undefined;
    const ra = away ? ratings.get(String(away.id)) : undefined;
    const h = netOf(rh), a = netOf(ra);
    // the NFL's slope follows the fewer games of the two, as its pregame page (utils/predictions.ts epaProjector)
    const gh = gamesOf(rh), ga = gamesOf(ra);
    const gamesPlayed = league === 'nfl' ? (gh == null || ga == null ? null : Math.min(gh, ga)) : undefined;
    const margin = calculatePredictedPointMargin(a, h, comp?.neutralSite === true, league, gamesPlayed);
    const pHome = calculatePredictedWinProb(margin, league);
    const status: any = comp?.status ?? e.status;
    const state = status?.type?.state;
    // ESPN's live number, the one the scoreboard card already shows (GameSituation.astro); a missing or null one is no number
    const raw = comp?.situation?.lastPlay?.probability?.homeWinPercentage;
    const live = typeof raw === 'number' && raw >= 0 && raw <= 1 ? raw : null;
    const pHomeNow = status?.type?.completed === true || state === 'post' ? null
        : state === 'in' ? (live ?? pHome)
        : pHome;
    const pool = [...ratings.values()].map((r) => netOf(r)!);
    return { margin, pHome, pHomeNow, quality: qualityIndex(h, a, pHome, pool) };
}

/**
 * The slate in the chosen order. 'live' is the order it came in. The others rank by one number and keep the incoming
 * order among equals; a game without that number (an unrated team; for 'wp', a final) goes after every game with one.
 */
export function sortSlate(games: readonly ESPNScheduleEvent[], sort: SlateSort, metrics: ReadonlyMap<string, SlateMetrics>): ESPNScheduleEvent[] {
    if (sort === 'live') return [...games];
    const key = (e: ESPNScheduleEvent): number | null => {
        const m = metrics.get(String(e.id));
        if (!m) return null;
        if (sort === 'margin') return m.margin == null ? null : Math.abs(m.margin);
        if (sort === 'wp') return m.pHomeNow == null ? null : Math.abs(m.pHomeNow - 0.5);
        return m.quality == null ? null : -m.quality; // higher quality first
    };
    return games.map((e, i) => ({ e, i, k: key(e) }))
        .sort((x, y) => (x.k == null ? 1 : 0) - (y.k == null ? 1 : 0) || (x.k ?? 0) - (y.k ?? 0) || x.i - y.i)
        .map((x) => x.e);
}

export type RedZoneGame = { id: string, offense: string, text: string | null }

/** Games in progress with the ball inside the 20 right now, by ESPN's own situation, in slate order. */
export function redZoneNow(games: readonly ESPNScheduleEvent[]): RedZoneGame[] {
    const out: RedZoneGame[] = [];
    for (const e of games) {
        const comp = e.competitions?.[0];
        const status: any = comp?.status ?? e.status;
        // halftime is 'in' too, and can keep the flag from the half's last play
        if (status?.type?.state !== 'in' || status?.type?.name === 'STATUS_HALFTIME' || comp?.situation?.isRedZone !== true) continue;
        const ballId = String(comp.situation.lastPlay?.end?.team?.id ?? '');
        const team = comp.competitors?.find((c) => String(c.id) === ballId)?.team;
        if (!team) continue;
        const text = typeof comp.situation.downDistanceText === 'string' && comp.situation.downDistanceText ? comp.situation.downDistanceText : null;
        out.push({ id: String(e.id), offense: cleanAbbreviation(team), text });
    }
    return out;
}
