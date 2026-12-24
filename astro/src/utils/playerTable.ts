/**
 * The player table ('bball-player-table', ACC-2026-0512): any of these stats side by side for one to three NBA or WNBA seasons, as the
 * number, its percentile, or how many standard deviations it sits from the average, among the players past the minutes floor
 * that season. Every number is the producer's or a plain rate of its totals (per 36 minutes); nothing is modeled here.
 */
import type { SortDir } from '../nba/table';

export const MAX_METRICS = 10;
export const MAX_SEASONS = 3;
export const ROWS_SHOWN = 100;

/** The Data API rows a metric reads: only the tables of the metrics chosen are asked for (resources/playerTable.ts). */
export type Source = 'advanced' | 'base' | 'zones' | 'impact';
export type SourceRow = Record<string, number | string | null | undefined>;
export type Fmt = 'pct' | 'pct100' | 'dec' | 'signed';
export interface Metric { key: string; label: string; hover: string; group: string; source: Source; cols: string[]; value: (r: SourceRow) => number | null; fmt: Fmt; /** false: less is better */ high: boolean }

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const over = (a: unknown, b: unknown, times = 1) => { const [x, y] = [n(a), n(b)]; return x === null || !y ? null : (times * x) / y; };
const per36 = (key: string, label: string, what: string, col: string, high = true): Metric =>
    ({ key, label, hover: `${what} per 36 minutes`, group: 'Per 36 minutes', source: 'base', cols: [col, 'min'], value: (r) => over(r[col], r.min, 36), fmt: 'dec', high });
const rate = (key: string, label: string, hover: string, group: string, source: Source, col: string, fmt: Fmt = 'pct', high = true): Metric =>
    ({ key, label, hover, group, source, cols: [col], value: (r) => n(r[col]), fmt, high });

export const METRICS: readonly Metric[] = [
    per36('pts', 'PTS', 'Points', 'pts'), per36('reb', 'REB', 'Rebounds', 'reb'), per36('ast', 'AST', 'Assists', 'ast'), per36('stl', 'STL', 'Steals', 'stl'),
    per36('blk', 'BLK', 'Blocks', 'blk'), per36('tov', 'TOV', 'Turnovers', 'tov', false), per36('fga', 'FGA', 'Field-goal attempts', 'fga'),
    per36('fg3a', '3PA', 'Three-point attempts', 'fg3_a'), per36('fta', 'FTA', 'Free-throw attempts', 'fta'),
    rate('ts', 'TS%', 'True shooting percentage', 'Shooting', 'advanced', 'ts_pct'), rate('efg', 'eFG%', 'Effective field-goal percentage', 'Shooting', 'advanced', 'efg_pct'),
    rate('fg3', '3P%', 'Three-point percentage', 'Shooting', 'base', 'fg3_pct'), rate('ft', 'FT%', 'Free-throw percentage', 'Shooting', 'base', 'ft_pct'),
    { key: 'fg3r', label: '3PA rate', hover: 'Three-point attempts per field-goal attempt', group: 'Shooting', source: 'base', cols: ['fg3_a', 'fga'], value: (r) => over(r.fg3_a, r.fga), fmt: 'pct', high: true },
    { key: 'rim', label: 'Rim FG%', hover: 'Field-goal percentage at the rim', group: 'Shooting', source: 'zones', cols: ['rim_fgm', 'rim_fga'], value: (r) => over(r.rim_fgm, r.rim_fga), fmt: 'pct', high: true },
    { key: 'rimr', label: 'Rim rate', hover: 'Share of field-goal attempts at the rim', group: 'Shooting', source: 'zones', cols: ['rim_fga', 'fga'], value: (r) => over(r.rim_fga, r.fga), fmt: 'pct', high: true },
    { key: 'mid', label: 'Mid FG%', hover: 'Field-goal percentage from mid-range', group: 'Shooting', source: 'zones', cols: ['mid_fgm', 'mid_fga'], value: (r) => over(r.mid_fgm, r.mid_fga), fmt: 'pct', high: true },
    rate('usg', 'USG%', "Share of the team's plays used while on the floor", 'Role', 'advanced', 'usg_pct'), rate('astp', 'AST%', "Share of teammates' baskets assisted while on the floor", 'Role', 'advanced', 'ast_pct'),
    rate('tovp', 'TOV%', 'Turnovers per 100 plays used', 'Role', 'advanced', 'tm_tov_pct', 'dec', false), rate('orb', 'ORB%', 'Share of offensive rebounds taken while on the floor', 'Role', 'advanced', 'oreb_pct'),
    rate('drb', 'DRB%', 'Share of defensive rebounds taken while on the floor', 'Role', 'advanced', 'dreb_pct'),
    rate('net', 'On-court net', "The team's net rating with the player on the floor", 'Impact', 'advanced', 'net_rating', 'signed'),
    rate('bpm', 'BPM', 'Box plus-minus, points per 100 possessions', 'Impact', 'impact', 'bpm', 'signed'), rate('obpm', 'OBPM', 'Offensive box plus-minus', 'Impact', 'impact', 'obpm', 'signed'),
    rate('dbpm', 'DBPM', 'Defensive box plus-minus', 'Impact', 'impact', 'dbpm', 'signed'), rate('rapm', 'RAPM', 'Regularized adjusted plus-minus, this season alone', 'Impact', 'impact', 'reml_rapm', 'signed'),
    rate('war', 'WAR', 'Wins above replacement', 'Impact', 'impact', 'war', 'dec'),
];
const byKey = new Map(METRICS.map((m) => [m.key, m]));
const DEFAULT_METRICS = ['pts', 'reb', 'ast', 'ts', 'usg', 'bpm'];

/** `change` (ACC-2026-0519): this season minus the one before, for players past the floor in both. */
export const SHOW = ['value', 'pct', 'z', 'change'] as const;
export const FLOORS = ['0', '250', '500', '1000', '1500'] as const;
export const AGES = ['all', 'u23', '23-26', '27-30', '31+'] as const;
export const HEIGHTS = ['all', 'small', 'wing', 'forward', 'big'] as const;
/** Inches at which each height band starts, about a quarter of the league in each (2025-26: quartiles at 76, 78, 81 and 70, 73, 75). */
const BANDS = { nba: [76, 79, 82], wnba: [70, 73, 76] } as const;
export type TableLeague = keyof typeof BANDS;

export interface TableControls { metrics: string[]; show: (typeof SHOW)[number]; floor: number; team: string | null; role: string | null; age: (typeof AGES)[number]; height: (typeof HEIGHTS)[number]; sort: string; dir: SortDir }

const one = <T extends string>(all: readonly T[], v: string | null, otherwise: T): T => all.find((o) => o === v) ?? otherwise;
export function parseTableControls(q: URLSearchParams, league: TableLeague, inSeason: boolean): TableControls {
    const asked = [...new Set((q.get('stats') ?? '').split(','))].filter((k) => byKey.has(k)).slice(0, MAX_METRICS);
    const metrics = asked.length ? asked : DEFAULT_METRICS;
    const sort = q.get('sort');
    return {
        metrics, show: one(SHOW, q.get('show'), 'value'), floor: Number(one(FLOORS, q.get('min'), inSeason || league === 'wnba' ? '250' : '1000')),
        team: q.get('team') || null, role: q.get('role') || null, age: one(AGES, q.get('age'), 'all'), height: one(HEIGHTS, q.get('height'), 'all'),
        sort: sort === 'min' || (sort && metrics.includes(sort)) ? sort : metrics[0], dir: q.get('dir') === 'asc' ? 'asc' : 'desc',
    };
}
/** ?seasons=: up to three of the league's, newest first; none is the current one. */
export function parseSeasons(raw: string | null, listed: readonly number[]): number[] {
    const asked = [...new Set((raw ?? '').split(',').map(Number))].filter((s) => listed.includes(s)).sort((a, b) => b - a).slice(0, MAX_SEASONS);
    return asked.length ? asked : [listed[listed.length - 1]];
}
export const metricOf = (key: string): Metric => byKey.get(key)!;

export interface SeasonTables { season: number; advanced: SourceRow[]; base: SourceRow[]; zones: SourceRow[]; impact: SourceRow[]; roles: SourceRow[]; bio: SourceRow[] }
export interface Cell { value: number | null; pct: number | null; z: number | null }
export interface TableRow { id: number; name: string; team: string; season: number; minutes: number; cells: Record<string, Cell> }

const inAge = (age: number | null, band: TableControls['age']) => band === 'all' || (age !== null && (band === 'u23' ? age < 23 : band === '23-26' ? age >= 23 && age <= 26 : band === '27-30' ? age >= 27 && age <= 30 : age >= 31));
const inHeight = (h: number | null, band: TableControls['height'], [a, b, c]: readonly [number, number, number]) =>
    band === 'all' || (h !== null && (band === 'small' ? h < a : band === 'wing' ? h >= a && h < b : band === 'forward' ? h >= b && h < c : h >= c));

/** The shot zones come one row a team, so a traded player's counts are added up; every other table has one row a player. */
export function addedUp(rows: readonly SourceRow[], key: 'player_id' | 'season' = 'player_id'): Map<number, SourceRow> {
    const out = new Map<number, SourceRow>();
    for (const r of rows) {
        const id = Number(r[key]), had = out.get(id);
        out.set(id, had ? Object.fromEntries(Object.keys(r).map((k) => [k, k === 'player_id' || k === 'season' ? r[k] : (n(had[k]) ?? 0) + (n(r[k]) ?? 0)])) : r);
    }
    return out;
}

/** One season's rows: percentiles (100 is best, ties share their middle) and z-scores (positive is better) among everyone past the floor, before the other filters. */
function seasonRows(t: SeasonTables, c: TableControls, league: TableLeague, before?: SeasonTables): TableRow[] {
    const index = (rows: SourceRow[]) => new Map(rows.map((r) => [Number(r.player_id), r]));
    const sources = (s: SeasonTables): Record<Source, Map<number, SourceRow>> => ({ advanced: index(s.advanced), base: index(s.base), zones: addedUp(s.zones), impact: index(s.impact) });
    const from = sources(t), was = before && sources(before);
    const played = (r: SourceRow | undefined) => (n(r?.min) ?? 0) * (n(r?.gp) ?? 0);
    const read = (m: Metric, id: number) => {
        const row = from[m.source].get(id), old = was?.[m.source].get(id), now = row ? m.value(row) : null, then = old ? m.value(old) : null;
        return !was ? now : now === null || then === null ? null : now - then;
    };
    const roles = index(t.roles), bio = index(t.bio);
    // the advanced table's minutes are a game's, whatever its per_mode says; times games they are the season's
    const pool = t.advanced.map((r) => ({ r, id: Number(r.player_id), minutes: played(r) })).filter((p) => p.minutes > 0 && p.minutes >= c.floor && (!was || played(was.advanced.get(p.id)) >= Math.max(c.floor, 1)));
    const cells = new Map<number, Record<string, Cell>>(pool.map((p) => [p.id, {}]));
    for (const key of c.metrics) {
        const m = byKey.get(key)!;
        const values = new Map(pool.map((p) => [p.id, read(m, p.id)] as const));
        const known = [...values.values()].filter((v): v is number => v !== null).sort((a, b) => a - b);
        const mean = known.reduce((s, v) => s + v, 0) / known.length, sd = Math.sqrt(known.reduce((s, v) => s + (v - mean) ** 2, 0) / known.length);
        for (const [id, value] of values) {
            if (value === null) { cells.get(id)![key] = { value, pct: null, z: null }; continue; }
            const below = known.findIndex((v) => v >= value), upTo = known.findLastIndex((v) => v <= value) + 1;
            const share = known.length > 1 ? ((below + upTo - 1) / 2 / (known.length - 1)) * 100 : null;
            const z = sd > 0 ? (value - mean) / sd : null;
            cells.get(id)![key] = { value, pct: share === null ? null : m.high ? share : 100 - share, z: z === null ? null : m.high ? z : -z };
        }
    }
    return pool.filter(({ r, id }) => (c.team === null || r.team_abbreviation === c.team) && (c.role === null || roles.get(id)?.off_archetype === c.role)
        && inAge(n(r.age), c.age) && inHeight(n(bio.get(id)?.player_height_inches), c.height, BANDS[league]))
        .map(({ r, id, minutes }) => ({ id, name: String(r.player_name ?? `#${id}`), team: String(r.team_abbreviation ?? ''), season: t.season, minutes, cells: cells.get(id)! }));
}

/** Every season's rows in the order asked: by the column as shown (value, percentile or z), a missing number last either way. */
export function playerTable(tables: readonly SeasonTables[], c: TableControls, league: TableLeague, before: readonly SeasonTables[] = []): TableRow[] {
    const shown = c.show === 'change' ? 'value' : c.show;
    const at = (r: TableRow) => (c.sort === 'min' ? r.minutes : r.cells[c.sort][shown]);
    const sign = c.dir === 'asc' ? 1 : -1;
    const rows = tables.flatMap((t) => { const old = before.find((b) => b.season === t.season - 1); return c.show === 'change' && !old ? [] : seasonRows(t, c, league, c.show === 'change' ? old : undefined); });
    return rows.sort((a, b) => {
        const [x, y] = [at(a), at(b)];
        if (x === null || y === null) return x === y ? b.minutes - a.minutes : x === null ? 1 : -1;
        return sign * (x - y) || b.minutes - a.minutes || a.id - b.id;
    });
}

export const heightLabel = (band: TableControls['height'], league: TableLeague): string => {
    const [a, b, c] = BANDS[league].map((v) => `${Math.floor(v / 12)}'${v % 12}"`), under = (v: number) => `${Math.floor((v - 1) / 12)}'${(v - 1) % 12}"`;
    return { all: 'Any height', small: `Under ${a}`, wing: `${a} to ${under(BANDS[league][1])}`, forward: `${b} to ${under(BANDS[league][2])}`, big: `${c} and up` }[band];
};
