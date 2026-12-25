/**
 * The career chart by career game or by date ('bball-career-chart', ACC-2026-0518): a stat as the average of a player's last 25 regular-season
 * games, or their Current impact on each of its dates, and the games their team played without them.
 */
import { careerStats } from './careerChart';
import type { Metric, SourceRow } from './playerTable';

/** Games in the rolling average, and how often a point is drawn: every fifth game and each season's last. */
export const WINDOW = 25;
const EVERY = 5;
export const DEFAULT_GAME_STAT = 'pts';
/** The table's rows on the career-game axis. */
export const TABLE_EVERY = 100;

/** Current impact, the only one of these that is not a box score stat: its own table (resources/currentImpact.ts), and Plus's. */
export const CURRENT: Metric = { key: 'now', label: 'Current impact', hover: 'Expected points added per 100 possessions as of that date, from the games before it', group: 'Impact', source: 'impact', cols: [], value: (r) => (typeof r.current_impact === 'number' ? r.current_impact : null), fmt: 'signed', high: true };

const TOTALS = ['min', 'pts', 'reb', 'ast', 'stl', 'blk', 'tov', 'fgm', 'fga', 'fg3m', 'fg3a', 'ftm', 'fta'] as const;
type Totals = Record<(typeof TOTALS)[number], number>;
export const LOG_COLS = ['season', 'team_id', 'game_id', 'game_date', ...TOTALS];
export interface LogGame { season: number; team: number; id: string; date: string; totals: Totals }
export interface TeamGame { season: number; id: string; date: string }

/** The player table's columns from a sum of box scores, so its own stat definitions apply unchanged. */
const asRow = (t: Totals): SourceRow => {
    const over = (a: number, b: number) => (b > 0 ? a / b : null);
    return { ...t, fg3_a: t.fg3a, fg3_pct: over(t.fg3m, t.fg3a), ft_pct: over(t.ftm, t.fta), efg_pct: over(t.fgm + 0.5 * t.fg3m, t.fga), ts_pct: over(t.pts, 2 * (t.fga + 0.44 * t.fta)) };
};
const GAME_COLS = Object.keys(asRow(Object.fromEntries(TOTALS.map((k) => [k, 1])) as Totals));
/** The stats a run of box scores can give: the rest (usage, plus-minus, shot zones) are season numbers only. */
export const gameStats = (current: boolean): Metric[] => [...careerStats(false).filter((m) => m.cols.every((c) => GAME_COLS.includes(c))), ...(current ? [CURRENT] : [])];
export const parseGameStat = (raw: string | null, current: boolean): Metric => { const all = gameStats(current); return all.find((m) => m.key === raw) ?? all.find((m) => m.key === DEFAULT_GAME_STAT)!; };

/** The WNBA's log columns are text. One row a game he played in, oldest first. */
export function logGames(rows: readonly SourceRow[]): LogGame[] {
    const games = new Map(rows.map((r): [string, LogGame] => [String(r.game_id), {
        season: Number(r.season), team: Number(r.team_id), id: String(r.game_id), date: String(r.game_date).slice(0, 10),
        totals: Object.fromEntries(TOTALS.map((k) => [k, Number(r[k] ?? 0)])) as Totals,
    }]));
    return [...games.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

const DAY = 864e5;
/** A date as a decimal year, so whole years are round ticks. */
export function yearOf(date: string): number {
    const t = Date.parse(`${date}T00:00:00Z`), y = new Date(t).getUTCFullYear(), start = Date.UTC(y, 0, 1);
    return y + (t - start) / DAY / ((Date.UTC(y + 1, 0, 1) - start) / DAY);
}

export interface Stint { team: number; season: number; /** null: from the season's start, or to its end */ from: string | null; to: string | null }
/**
 * When a player was a team's: the whole season with one team; after a trade, the first team until his last game for it, the last from his first,
 * and any between from first to last. What falls between two teams is neither's.
 */
export function stints(log: readonly LogGame[]): Stint[] {
    const seasons = new Map<number, Map<number, { from: string; to: string }>>();
    for (const g of log) {
        const teams = seasons.get(g.season) ?? seasons.set(g.season, new Map()).get(g.season)!, had = teams.get(g.team);
        teams.set(g.team, { from: had?.from ?? g.date, to: g.date });
    }
    return [...seasons].flatMap(([season, teams]) => [...teams].map(([team, t], i, all) => ({ team, season, from: i === 0 ? null : t.from, to: i === all.length - 1 ? null : t.to })));
}

/** Games in a row the team played without him. `after`: his career games by then. */
export interface Absence { from: string; to: string; games: number; after: number }
export function absences(log: readonly LogGame[], teamGames: ReadonlyMap<number, readonly TeamGame[]>): Absence[] {
    const played = new Set(log.map((g) => g.id)), out: Absence[] = [];
    let last = '';
    const missed = stints(log).flatMap((s) => (teamGames.get(s.team) ?? []).filter((g) => g.season === s.season && !played.has(g.id) && (s.from === null || g.date > s.from) && (s.to === null || g.date < s.to))
        .map((g) => ({ ...g, team: s.team }))).sort((a, b) => a.date.localeCompare(b.date));
    let after = 0;
    for (const g of missed) {
        while (after < log.length && log[after].date < g.date) after++;
        const run = `${after}|${g.season}`, open = out.at(-1);
        if (open && run === last) { open.to = g.date; open.games++; } else out.push({ from: g.date, to: g.date, games: 1, after });
        last = run;
    }
    return out;
}

export interface GamePoint { x: number; value: number; season: number; date: string; game: number }
export interface GameLine { id: string; points: GamePoint[]; games: number; absences: Absence[]; missed: number }
export interface GameRows { id: string; log: LogGame[]; teamGames: ReadonlyMap<number, readonly TeamGame[]>; /** Current impact's rows, when it is the stat */ current: SourceRow[] }

export function gameLine({ id, log, teamGames, current }: GameRows, metric: Metric, align: 'game' | 'date'): GameLine {
    const x = (game: number, date: string) => (align === 'game' ? game : yearOf(date));
    const points: GamePoint[] = [];
    const add = (value: number | null, season: number, date: string, game: number) => { if (value !== null && Number.isFinite(value)) points.push({ x: x(game, date), value, season, date, game }); };
    if (metric.key === CURRENT.key) {
        let game = 0;
        for (const r of [...current].sort((a, b) => String(a.as_of).localeCompare(String(b.as_of)))) {
            const date = String(r.as_of).slice(0, 10);
            while (game < log.length && log[game].date < date) game++;
            const value = metric.value(r), open = points.at(-1);
            // a week without a game keeps its place on the game axis: the latest rating there stands
            if (align === 'game' && open?.game === game && value !== null) points.pop();
            add(value, Number(r.season), date, game);
        }
    } else {
        const sum = Object.fromEntries(TOTALS.map((k) => [k, 0])) as Totals;
        log.forEach((g, i) => {
            for (const k of TOTALS) sum[k] += g.totals[k] - (i >= WINDOW ? log[i - WINDOW].totals[k] : 0);
            const game = i + 1;
            if (game >= WINDOW && (game % EVERY === 0 || log[i + 1]?.season !== g.season)) add(metric.value(asRow(sum)), g.season, g.date, game);
        });
    }
    const out = absences(log, teamGames);
    return { id, points, games: log.length, absences: out, missed: out.reduce((n, a) => n + a.games, 0) };
}

/** The last point by a career game he has reached, for the table's row. */
export const byGameNumber = (l: GameLine, game: number): GamePoint | undefined => (l.games < game ? undefined : l.points.findLast((p) => p.game <= game));

/** By date, a line breaks at every summer; by career game it runs on. */
export function segments(points: readonly GamePoint[], align: 'game' | 'date'): GamePoint[][] {
    if (align === 'game') return points.length ? [[...points]] : [];
    return [...points.reduce((m, p) => m.set(p.season, [...(m.get(p.season) ?? []), p]), new Map<number, GamePoint[]>()).values()];
}
