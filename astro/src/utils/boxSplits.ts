/**
 * The game page's player box for one period or with garbage time left out (ACC-2026-0227, 'bball-box-splits'), from the
 * producer's rows as published. `?period=2` picks a period; without one, `?garbage=out` (the garbage-time toggle's own
 * parameter) leaves garbage time out here too. Only TS% is worked out here: the split's points over its own attempts.
 */
import { BASKETBALL, regulationFor } from '../basketball/config';
import type { BasketballLeague } from './league';
import type { NbaPlayerRow } from '../resources/nbaGame';
import { orderPlayers } from '../nba/data/game';

/** One `game_player_box_splits` row, mapped (resources/boxSplits.ts). */
export interface BoxSplitRow {
    team_id: number | string; player_id: number | string
    family: 'period' | 'garbage' | string; split: string; period: number | null
    seconds: number
    points: number; fgm: number; fga: number; fg3m: number; fg3a: number; ftm: number; fta: number
    reb: number; ast: number; stl: number; blk: number; tov: number; pf: number
    side: 'home' | 'away'
    /** the ESPN athlete id; null when the crosswalk cannot map him */
    espn: string | null
    /** the producer's own name for him (college only) */
    name: string | null
}

/** A period's number, 'out' for garbage time left out, null for the whole game. */
export type BoxSplitPick = number | 'out' | null;
export interface BoxSplitLine extends BoxSplitRow { label: string; short: string; position: string | null; ts_pct: number | null }
export interface BoxSplitView {
    /** the periods with rows, in order */
    periods: number[]
    /** minutes of garbage time; null when the game has none, or some of it is not classified (no such choice then) */
    garbageMinutes: number | null
    pick: BoxSplitPick
    lines: { away: BoxSplitLine[]; home: BoxSplitLine[] } | null
}

export const PERIOD_PARAM = 'period';

/** What the address asks for. Anything but a period's number is no period. */
export function pickFrom(params: URLSearchParams, garbageParam: string): BoxSplitPick {
    const p = params.get(PERIOD_PARAM);
    if (p && /^[1-9]\d?$/.test(p)) return Number(p);
    return params.get(garbageParam) === 'out' ? 'out' : null;
}

const COUNTS = ['seconds', 'points', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta', 'reb', 'ast', 'stl', 'blk', 'tov', 'pf'] as const;
const sum = (rows: readonly BoxSplitRow[], key: (typeof COUNTS)[number]) => rows.reduce((t, r) => t + r[key], 0);

// A game-wide total can hide opposite corrections on two different players.
// Keep the period choices when only the garbage split fails reconciliation.
function playerTotalsMatch(rows: readonly BoxSplitRow[]): boolean {
    const players = new Map<string, { periods: BoxSplitRow[]; splits: BoxSplitRow[] }>();
    for (const row of rows) {
        const id = row.team_id + '/' + row.player_id;
        const player = players.get(id) ?? { periods: [], splits: [] };
        if (row.family === 'period') player.periods.push(row);
        else if (row.family === 'garbage') player.splits.push(row);
        players.set(id, player);
    }
    return [...players.values()].every(({ periods, splits }) =>
        COUNTS.every(k => Math.abs(sum(periods, k) - sum(splits, k)) < 1));
}

export function splitClock(league: BasketballLeague, season: number | null, regulation?: number, periods = 0) {
    const rule = regulationFor(league, season, regulation);
    return { regulation: rule.periods, requiredPeriods: Math.max(rule.periods, periods),
        periodMinutes: rule.periodMinutes, overtimeMinutes: BASKETBALL[league].overtimeMinutes };
}

/** A period may publish for one team first. Keep the other periods usable during the retry. */
export function splitCoverage(rows: readonly Pick<BoxSplitRow, 'team_id' | 'player_id' | 'family' | 'period' | 'seconds'>[], clock: ReturnType<typeof splitClock>) {
    // One dropped player can leave both teams represented. The published
    // stints use the same game clock on each side, including overtime.
    const length = (period: number) => 60 * (period <= clock.regulation ? clock.periodMinutes : clock.overtimeMinutes);
    const overrun = new Set<number>();
    const playerSeconds = new Map<string, number>();
    const teams = new Map<number, Map<string, number>>();
    for (const row of rows) {
        if (row.family !== 'period' || row.period == null) continue;
        // The producer keys rows by team as well as player. A player
        // credited on both sides still has only one period's worth of time.
        const player = row.period + '/' + row.player_id;
        const elapsed = (playerSeconds.get(player) ?? 0) + row.seconds;
        playerSeconds.set(player, elapsed);
        if (elapsed - length(row.period) >= 1) overrun.add(row.period);
        const seconds = teams.get(row.period) ?? new Map<string, number>();
        const id = String(row.team_id);
        seconds.set(id, (seconds.get(id) ?? 0) + row.seconds);
        teams.set(row.period, seconds);
    }
    const periods = [...teams.keys()].filter(p => {
        const sides = teams.get(p)!;
        // Equal totals can still be short when both sides lose a row.
        const expected = 5 * length(p);
        return !overrun.has(p) && sides.size === 2 && [...sides.values()].every(total => Math.abs(total - expected) < 1);
    }).sort((a, b) => a - b);
    const pending = periods.length < clock.requiredPeriods || periods.length !== teams.size || periods.some((p, i) => p !== i + 1);
    return { periods, pending };
}

/** Without a two-sided period there is no choice to offer. An unavailable pick shows the whole game. */
export function boxSplitView(rows: readonly BoxSplitRow[], players: Record<'home' | 'away', NbaPlayerRow[]>, asked: BoxSplitPick, clock: ReturnType<typeof splitClock>): BoxSplitView | undefined {
    const byPeriod = rows.filter((r) => r.family === 'period' && r.period != null);
    const { periods, pending } = splitCoverage(byPeriod, clock);
    if (!periods.length) return undefined;
    const kept = rows.filter((r) => r.split === 'not_garbage_time'), garbage = rows.filter((r) => r.split === 'garbage_time');
    const left = sum(garbage, 'seconds');
    // an action with no flag is in neither row: some total then falls short of the periods, and "out" would leave out more than garbage time
    const whole = COUNTS.every((k) => Math.abs(sum(kept, k) + sum(garbage, k) - sum(byPeriod, k)) < 1);
    const garbageMinutes = !pending && left > 0 && whole && playerTotalsMatch(rows) ? left / 600 : null; // ten players on the floor
    const pick = typeof asked === 'number' ? (periods.includes(asked) ? asked : null) : asked === 'out' && garbageMinutes != null ? asked : null;
    if (pick == null) return { periods, garbageMinutes, pick, lines: null };
    const of = pick === 'out' ? kept : byPeriod.filter((r) => Number(r.period) === pick);
    const side = (s: 'home' | 'away') => lines(of.filter((r) => r.side === s && played(r)), players[s]);
    return { periods, garbageMinutes, pick, lines: { away: side('away'), home: side('home') } };
}

/** On the floor, or with something in the box (a technical from the bench). */
const played = (r: BoxSplitRow) => r.seconds > 0 || [r.points, r.fga, r.fta, r.reb, r.ast, r.stl, r.blk, r.tov, r.pf].some((v) => v > 0);

/** The whole-game box's order (starters, then the bench), so a row stays where it was; players the box cannot name come last. */
function lines(rows: BoxSplitRow[], players: NbaPlayerRow[]): BoxSplitLine[] {
    const { starters, bench, dnp } = orderPlayers(players);
    const order = [...starters, ...bench, ...dnp];
    const at = new Map(order.map((p, i) => [String(p.athlete_id), i]));
    const place = (r: BoxSplitRow) => (r.espn != null ? at.get(r.espn) : undefined) ?? order.length;
    return [...rows].sort((a, b) => place(a) - place(b) || b.seconds - a.seconds).map((r) => {
        const p = order[place(r)];
        const label = p?.name ?? r.name ?? 'Name not matched';
        const attempts = 2 * (r.fga + 0.44 * r.fta);
        return { ...r, label, short: p?.short_name ?? label, position: p?.position ?? null, ts_pct: attempts > 0 ? r.points / attempts : null };
    });
}
