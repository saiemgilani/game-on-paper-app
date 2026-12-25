/**
 * The lineup finder's filters inside a game (ACC-2026-0463): period, minutes left, score, garbage time and shooting luck. The finder's own
 * rows are whole games, so these come from the team's possession logs ({nba,wnba}_stats.possessions, {mbb,wbb}.ncaa_possessions),
 * mapped as the garbage-time toggle maps them (utils/garbageTime.ts) and added up to the finder's row shape, one lineup in one game.
 *
 * Two differences from the finder's own rows. A possession counts for the five who started it, as in the producer's situational splits;
 * the finder's rows give free throws after a substitution to the five then on the floor. And possessions without five known
 * players are left out. On the NBA's 2025-26 possessions the two agree exactly, by game and five, and points to the team's total.
 */
import { isNcaaDashboards } from '../basketball/dashboards';
import type { Regulation } from '../basketball/config';
import { ncaaPossessions, proPossessions, type SplitPossession } from './garbageTime';
import type { BasketballLeague } from './league';
import type { UsedRow } from './lineupFinder';

/** '1'..'4' a regulation period, 'ot' every overtime. */
export const PERIODS = ['all', '1', '2', '3', '4', 'ot'] as const;
export const LEFT = ['all', '10', '5', '2'] as const;
export const SCORES = ['all', 'close', 'ahead', 'behind', 'up10', 'down10'] as const;
export const GARBAGE = ['all', 'out', 'only'] as const;
export const LUCK = ['made', 'average'] as const;
/** "Within 5" is the league's own clutch margin. */
const CLOSE = 5;

export interface LogFilters { period: (typeof PERIODS)[number]; left: (typeof LEFT)[number]; score: (typeof SCORES)[number]; garbage: (typeof GARBAGE)[number]; luck: (typeof LUCK)[number] }
export const NO_LOG_FILTERS: LogFilters = { period: 'all', left: 'all', score: 'all', garbage: 'all', luck: 'made' };
export const LOG_KEYS = Object.keys(NO_LOG_FILTERS) as (keyof LogFilters)[];

const one = <T extends string>(all: readonly T[], v: string | null): T => all.find((o) => o === v) ?? all[0];
/** College logs hold a possession's points and not its shots, so they have no shooting luck; a season of halves has no third period. */
export function parseLogFilters(q: URLSearchParams, league: BasketballLeague, regulation: Regulation): LogFilters {
    return {
        period: one(periodsOf(regulation), q.get('period')), left: one(LEFT, q.get('left')), score: one(SCORES, q.get('score')),
        garbage: one(GARBAGE, q.get('garbage')), luck: isNcaaDashboards(league) ? 'made' : one(LUCK, q.get('luck')),
    };
}
export const periodsOf = (regulation: Regulation) => PERIODS.filter((p) => p === 'all' || p === 'ot' || Number(p) <= regulation.periods);
export const needsLog = (f: LogFilters): boolean => LOG_KEYS.some((k) => f[k] !== NO_LOG_FILTERS[k]);

/** One row of the team's log, under the finder's game id; the players are the team's own five, whichever side has the ball. */
export type LogRow = Record<string, unknown> & { game_id: string };

/** One possession from the team's side: `margin` is its lead as the possession starts. */
export interface TeamPossession extends SplitPossession { game: string; offenseIsTeam: boolean; margin: number }

/** The team's possessions of a season in order, each with the score as it starts. */
export function teamPossessions(rows: readonly LogRow[], teamId: number, league: BasketballLeague, regulation: Regulation): TeamPossession[] {
    const games = new Map<string, LogRow[]>();
    for (const r of rows) {
        const g = games.get(r.game_id);
        if (g) g.push(r);
        else games.set(r.game_id, [r]);
    }
    return [...games].flatMap(([game, log]) => {
        let margin = 0;
        const of = isNcaaDashboards(league) ? ncaaPossessions(log) : proPossessions(log, regulation.periods, regulation.periodMinutes * 60);
        return of.map((p) => {
            const offenseIsTeam = p.offense === teamId;
            const out = { ...p, game, offenseIsTeam, margin };
            margin += offenseIsTeam ? p.points : -p.points;
            return out;
        });
    });
}

/**
 * Whether a possession is in the filters. "Last 5 minutes" is of regulation, with each overtime's: a possession counts when it is in play
 * at the mark or starts after it, so "last 5" and "within 5" together are the producer's clutch split.
 */
export function keepPossession(p: TeamPossession, f: LogFilters, regulation: Regulation): boolean {
    const overtime = p.period > regulation.periods;
    if (f.period !== 'all' && !(f.period === 'ot' ? overtime : p.period === Number(f.period))) return false;
    if (f.left !== 'all') {
        const mark = 60 * Number(f.left);
        if (p.period < regulation.periods || (p.startClock > mark && p.startClock - p.seconds >= mark)) return false;
    }
    if (f.garbage !== 'all' && p.garbage !== (f.garbage === 'only')) return false;
    switch (f.score) {
        case 'close': return Math.abs(p.margin) <= CLOSE;
        case 'ahead': return p.margin > 0;
        case 'behind': return p.margin < 0;
        case 'up10': return p.margin >= 10;
        case 'down10': return p.margin <= -10;
        default: return true;
    }
}

/** What the other teams made of their threes and free throws against this one all season; null with none taken. */
export function opponentRates(log: readonly TeamPossession[]): { three: number | null; free: number | null } {
    const t = { fg3m: 0, fg3a: 0, ftm: 0, fta: 0 };
    for (const p of log) if (!p.offenseIsTeam && p.counts) for (const k of ['fg3m', 'fg3a', 'ftm', 'fta'] as const) t[k] += p.counts[k];
    return { three: t.fg3a ? t.fg3m / t.fg3a : null, free: t.fta ? t.ftm / t.fta : null };
}

/**
 * The finder's rows from the possessions the filters leave. With `luck` 'average' the points allowed are counted as if opponents had
 * made threes and free throws at their season's rate against the team. The team's own shooting stays as made: across the NBA's 2024-25
 * and 2025-26, a player's on/off offense in half the games says less about the other half with threes evened out (correlations 0.35 and
 * 0.28, against 0.36 and 0.35 as made). On defense it neither helps nor hurts (0.21 and 0.21, against 0.21 and 0.22).
 */
export function rowsFromLog(log: readonly TeamPossession[], f: LogFilters, regulation: Regulation, opponents: ReadonlyMap<string, number | null>): UsedRow[] {
    const rate = f.luck === 'average' ? opponentRates(log) : null;
    const out = new Map<string, UsedRow>();
    for (const p of log) {
        const five = p.offenseIsTeam ? p.off : p.def;
        if (five.length !== 5 || !keepPossession(p, f, regulation)) continue;
        const lineup_id = five.join('-'), key = `${p.game}|${lineup_id}`;
        let r = out.get(key);
        if (!r) {
            r = { game_id: p.game, opp_team_id: opponents.get(p.game) ?? null, lineup_id, player_1: five[0], player_2: five[1], player_3: five[2], player_4: five[3], player_5: five[4], seconds: 0, poss: 0, opp_poss: 0, pts: 0, opp_pts: 0 };
            out.set(key, r);
        }
        r.seconds! += p.seconds;
        if (p.offenseIsTeam) { r.poss! += 1; r.pts! += p.points; continue; }
        const c = p.counts;
        r.opp_poss! += 1;
        r.opp_pts! += rate && c ? p.points + 3 * ((rate.three ?? 0) * c.fg3a - c.fg3m) + (rate.free ?? 0) * c.fta - c.ftm : p.points;
    }
    return [...out.values()];
}
