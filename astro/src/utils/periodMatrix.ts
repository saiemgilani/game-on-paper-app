/**
 * G1 ('quarter-heat-matrix'): the Team Stats "By period" matrix. One row per team per metric
 * (PERIOD_MATRIX_ROWS), one column per window the payload carries (Q1-Q4, OT when played, both halves, the game).
 *
 * Each cell is shaded by how that team did against its opponent in that window, never against a season percentile
 * table: a window's box against full-game distributions is a category error (python's span_box.py says so). For
 * metric m, team t and window w the margin is d = value(t, w) - value(opponent, w) (sign flipped for a
 * lower-is-better row), scaled by the row's widest |d| across the windows. The better side's class is
 * generateColorRampValue(0.5 + |d| / (2 * maxAbs), 1) and the other side gets its mirror (level 9 - n), so the two
 * cells of a window always read as one margin: green ahead, purple behind, levels 4-5 unshaded. A missing value prints
 * a dash, and its window is unshaded on both sides.
 */
import { PERIOD_MATRIX_ROWS, type PeriodMatrixRowSpec } from './constants';
import { generateColorRampValue, numberOrNull, offenseYardsPerPlay, roundNumber } from './misc';

/** The windows in column order; `ot` only when the payload carries it. */
const COLUMN_ORDER = ['q1', 'q2', 'q3', 'q4', 'ot', 'h1', 'h2', 'all'] as const;
const COLUMN_LABELS: Record<string, string> = {
    q1: 'Q1', q2: 'Q2', q3: 'Q3', q4: 'Q4', ot: 'OT', h1: '1st half', h2: '2nd half', all: 'Game',
};

export interface PeriodMatrixCell {
    span: string;
    value: number | null;
    /** the cell as printed: a number, a whole percentage, or an em dash */
    text: string;
    /** a hulk-bg-level-* class, or null for an unshaded cell */
    shade: string | null;
}
export interface PeriodMatrixRow {
    key: string;
    label: string;
    teamId: string;
    cells: PeriodMatrixCell[];
}
export interface PeriodMatrix {
    columns: { key: string; label: string }[];
    rows: PeriodMatrixRow[];
}

type Box = Record<string, any[] | undefined>;

/** The team's row of a window's section, matched by id as a string (the payload's ids are numbers, the page's strings). */
function teamRow(box: Box | undefined, spec: PeriodMatrixRowSpec, teamId: string): Record<string, any> | undefined {
    const rows = box?.[spec.section];
    return Array.isArray(rows) ? rows.find((r) => r && String(r[spec.teamKey]) === teamId) : undefined;
}

function metricValue(row: Record<string, any> | undefined, spec: PeriodMatrixRowSpec): number | null {
    if (!row) return null;
    const field = spec.key.slice(spec.section.length + 1);
    // the Team Stats table's Yards/Play (offenseYardsPerPlay): null, not 0, for a team with no scrimmage play
    if (field === 'yards_per_play') return offenseYardsPerPlay(row);
    return numberOrNull(row[field]);
}

/** Whether any window's rows carry the metric at all: a metric this payload predates is left out, not zero-filled. */
function carried(spans: Record<string, Box>, spec: PeriodMatrixRowSpec): boolean {
    const field = spec.key.slice(spec.section.length + 1);
    return Object.values(spans).some((box) => (box?.[spec.section] ?? []).some((r: any) => r && field in r));
}

/** The shade of one side's margin `d`, against the row's widest margin `maxAbs`. */
export function marginShade(d: number | null, maxAbs: number): string | null {
    if (d === null || !(maxAbs > 0) || d === 0) return null;
    const level = generateColorRampValue(0.5 + Math.abs(d) / (2 * maxAbs), 1);
    if (!level) return null;
    if (d > 0) return level;
    const n = Number(level.slice('hulk-bg-level-'.length));
    return `hulk-bg-level-${9 - n}`;
}

function formatCell(v: number | null, spec: PeriodMatrixRowSpec): string {
    if (v === null) return '—';
    return spec.format === 'rate' ? `${roundNumber(v * 100, 2, 0)}%` : roundNumber(v, 2, 2);
}

/**
 * The matrix for a game's windows (`advBoxScoreSpans`, the whole game under `all`) and its two teams, away first.
 * `rows` is two entries per metric, in `order`'s team order.
 */
export function periodMatrix(
    spans: Record<string, Box> | null | undefined,
    order: (string | number)[],
    specs: PeriodMatrixRowSpec[] = PERIOD_MATRIX_ROWS,
): PeriodMatrix {
    const windows = spans ?? {};
    const columns = COLUMN_ORDER.filter((k) => windows[k]).map((key) => ({ key, label: COLUMN_LABELS[key] }));
    const teams = order.map(String);
    const rows: PeriodMatrixRow[] = [];
    if (teams.length !== 2) return { columns, rows };
    for (const spec of specs) {
        if (!carried(windows, spec)) continue;
        // values[t][c]: team t's value in column c
        const values = teams.map((t) => columns.map((c) => metricValue(teamRow(windows[c.key], spec, t), spec)));
        const sign = spec.lowerIsBetter ? -1 : 1;
        // margins[t][c]: team t over its opponent, null when either side is missing
        const margins = teams.map((_, t) => columns.map((_, c) => {
            const mine = values[t][c], theirs = values[1 - t][c];
            return mine === null || theirs === null ? null : sign * (mine - theirs);
        }));
        const maxAbs = Math.max(0, ...margins[0].map((d) => (d === null ? 0 : Math.abs(d))));
        teams.forEach((teamId, t) => {
            rows.push({
                key: spec.key,
                label: spec.label,
                teamId,
                cells: columns.map((c, i) => ({
                    span: c.key,
                    value: values[t][i],
                    text: formatCell(values[t][i], spec),
                    shade: marginShade(margins[t][i], maxAbs),
                })),
            });
        });
    }
    return { columns, rows };
}

/** True when the matrix says more than the Game column: at least one quarter and one metric. */
export function hasPeriods(m: PeriodMatrix): boolean {
    return m.rows.length > 0 && m.columns.some((c) => /^q\d$/.test(c.key));
}
