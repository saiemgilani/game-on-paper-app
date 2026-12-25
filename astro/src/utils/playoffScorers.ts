/**
 * Playoff scorers against the defenses they faced ('bball-playoff-scorers', ACC-2026-0475): one postseason, and every three-year window
 * since 2002. A player's series lines are the producer's box totals (`playoff_series_players`). What a defense allows is its opponents'
 * points per game and true shooting in that regular season (`team_season_rates`), so a good defense met in June is judged on 82 games.
 */

/** The first postseason of `playoff_series_players`. */
export const FIRST_POSTSEASON = 2002;
export const WINDOW_SEASONS = 3;
/** True shooting's count of a free throw, the producer's own (`ts_pct`). */
const FT_WEIGHT = 0.44;
/** A player is listed from this many true shot attempts a game ... */
export const MIN_ATTEMPTS = 5;
/** ... over this many games: one postseason's shortest series, and three postseasons' worth of one each. */
export const MIN_GAMES = 4;
export const WINDOW_MIN_GAMES = 12;

export interface SeriesLine {
    season: number;
    /** "2025-11-25": the season and the two ESPN team ids */
    series_id: string;
    team_id: number;
    athlete_id: number;
    athlete_display_name: string | null;
    games: number;
    min: number;
    pts: number;
    fga: number;
    fta: number;
    ast: number;
    tov: number;
}
export interface DefenseRow {
    season: number;
    /** the league's own id, not ESPN's */
    team_id: number;
    opp_pts: number | null;
    opp_pts_pg: number | null;
    /** opponents' field-goal attempts: the sample of `opp_efg_pct` */
    opp_efg_pct_n: number | null;
    opp_ft_rate: number | null;
}
interface Defense { points: number; ts: number }
/** By season, then ESPN team id. */
export type Defenses = Map<number, { teams: Map<number, Defense>; /** the league's average points a game */ points: number }>;

export interface Scorer {
    id: number;
    name: string;
    /** the ESPN id of his latest team here, and the season he played for it */
    team: number;
    season: number;
    games: number;
    minutes: number;
    /** points a game */
    points: number;
    /** points a game, each series scaled to a defense that allows the league's average */
    adjusted: number;
    ts: number;
    /** what his opponents allowed, weighted by his attempts against each */
    allowed: number;
    /** true shooting minus allowed */
    edge: number;
    /** points a game beyond the same attempts at the allowed rate */
    added: number;
    /** his points per 48 minutes over the points his opponents allow in 48: fair across eras of fast and slow play */
    share: number;
    /** assists and turnovers per 36 minutes */
    assists: number;
    turnovers: number;
}
export const WINDOW_METRICS = ['share', 'edge', 'assists'] as const;
export type WindowMetric = (typeof WINDOW_METRICS)[number];
export interface WindowScorer extends Scorer { /** percentile among every listed window since 2002 */ pct: Record<WindowMetric, number> }

export function defensesOf(rows: readonly DefenseRow[], espnId: (teamId: number, season: number) => number | undefined): Defenses {
    const out: Defenses = new Map(), totals = new Map<number, { points: number; games: number }>();
    for (const r of rows) {
        const id = espnId(Number(r.team_id), Number(r.season));
        const attempts = Number(r.opp_efg_pct_n) * (1 + FT_WEIGHT * Number(r.opp_ft_rate));
        if (id === undefined || r.opp_pts == null || r.opp_pts_pg == null || r.opp_ft_rate == null || !(attempts > 0)) continue;
        const season = out.get(Number(r.season)) ?? { teams: new Map<number, Defense>(), points: 0 }, total = totals.get(Number(r.season)) ?? { points: 0, games: 0 };
        season.teams.set(id, { points: Number(r.opp_pts_pg), ts: Number(r.opp_pts) / (2 * attempts) });
        total.points += Number(r.opp_pts);
        total.games += Number(r.opp_pts) / Number(r.opp_pts_pg);
        out.set(Number(r.season), season);
        totals.set(Number(r.season), total);
    }
    // a team counts by its games: in 2020 they played from 64 to 75
    for (const [s, t] of totals) out.get(s)!.points = t.points / t.games;
    return out;
}

/** The other team of a series id. */
export function opponentOf(line: Pick<SeriesLine, 'series_id' | 'team_id'>): number | undefined {
    const [, a, b] = line.series_id.split('-').map(Number);
    return Number(line.team_id) === a ? b : Number(line.team_id) === b ? a : undefined;
}

/** The players of these lines with enough games and attempts; a player who met a team with no regular-season numbers is left out. */
export function scorers(lines: readonly SeriesLine[], defenses: Defenses, minGames: number): Scorer[] {
    const byPlayer = new Map<number, SeriesLine[]>();
    for (const l of lines) {
        const own = byPlayer.get(Number(l.athlete_id));
        if (own) own.push(l);
        else byPlayer.set(Number(l.athlete_id), [l]);
    }
    return [...byPlayer].flatMap(([id, own]) => {
        const sum = (f: (l: SeriesLine) => number) => own.reduce((n, l) => n + f(l), 0);
        const tsa = (l: SeriesLine) => Number(l.fga) + FT_WEIGHT * Number(l.fta);
        const games = sum((l) => Number(l.games)), minutes = sum((l) => Number(l.min)), attempts = sum(tsa);
        if (games < minGames || attempts < MIN_ATTEMPTS * games || !(minutes > 0)) return [];
        const met = own.map((l) => { const s = defenses.get(Number(l.season)); const d = s?.teams.get(opponentOf(l) ?? NaN); return s && d ? { ...d, league: s.points } : null; });
        if (met.includes(null)) return [];
        const against = (f: (l: SeriesLine, d: Defense & { league: number }) => number) => own.reduce((n, l, i) => n + f(l, met[i]!), 0);
        const points = sum((l) => Number(l.pts)), ts = points / (2 * attempts), allowed = against((l, d) => tsa(l) * d.ts) / attempts;
        const last = own.reduce((a, b) => (Number(b.season) > Number(a.season) ? b : a));
        return [{
            id, name: last.athlete_display_name ?? `#${id}`, team: Number(last.team_id), season: Number(last.season), games, minutes,
            points: points / games, adjusted: against((l, d) => (Number(l.pts) * d.league) / d.points) / games,
            ts, allowed, edge: ts - allowed, added: (points - 2 * attempts * allowed) / games,
            share: points / against((l, d) => (Number(l.min) / 48) * d.points),
            assists: (36 * sum((l) => Number(l.ast))) / minutes, turnovers: (36 * sum((l) => Number(l.tov))) / minutes,
        }];
    });
}

/** Every listed player of the three postseasons ending in `season`, with percentiles among every such window since 2002. */
export function windowScorers(lines: readonly SeriesLine[], defenses: Defenses, season: number): { players: WindowScorer[]; windows: number } {
    const bySeason = new Map<number, SeriesLine[]>();
    for (const l of lines) {
        const own = bySeason.get(Number(l.season));
        if (own) own.push(l);
        else bySeason.set(Number(l.season), [l]);
    }
    // a stretch needs all of its postseasons: two of three would be ranked as if they were three
    const ends = [...bySeason.keys()].filter((s) => Array.from({ length: WINDOW_SEASONS }, (_, i) => s - i).every((y) => bySeason.has(y)));
    const at = (end: number) => scorers(Array.from({ length: WINDOW_SEASONS }, (_, i) => bySeason.get(end - i) ?? []).flat(), defenses, WINDOW_MIN_GAMES);
    const all = ends.flatMap(at);
    const sorted = Object.fromEntries(WINDOW_METRICS.map((m) => [m, all.map((w) => w[m]).sort((a, b) => a - b)])) as Record<WindowMetric, number[]>;
    const pct = (m: WindowMetric, v: number) => { const list = sorted[m]; return (100 * list.filter((x) => x < v).length) / Math.max(1, list.length - 1); };
    return { players: ends.includes(season) ? at(season).map((w) => ({ ...w, pct: Object.fromEntries(WINDOW_METRICS.map((m) => [m, pct(m, w[m])])) as Record<WindowMetric, number> })) : [], windows: all.length };
}
