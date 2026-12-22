import { contrastRatio, GAME_COLOR_MIN_CONTRAST } from './gameColors';

/** The caption colours the builder already draws in. */
export const CHART_TEXT = { light: '#525252', dark: '#e8e6e3' } as const;

/** Median of the finite values; a team with no value (null) is skipped, never read as 0. */
export function median(values: readonly (number | null | undefined)[]): number | null {
    const v = values.filter((n): n is number => Number.isFinite(n)).toSorted((a, b) => a - b);
    if (v.length === 0) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function finitePoint(point: { x: unknown; y: unknown }): point is { x: number; y: number } {
    return Number.isFinite(point.x) && Number.isFinite(point.y);
}

/**
 * The crosshair: both medians and the team count over the teams that plot (x and y both finite),
 * so a team missing one axis moves neither line.
 */
export function plottedMedians(points: readonly { x: unknown; y: unknown }[]) {
    const plotted = points.filter(finitePoint);
    return { teams: plotted.length, x: median(plotted.map((p) => p.x)), y: median(plotted.map((p) => p.y)) };
}

export interface PlotArea { left: number; right: number; top: number; bottom: number }
/** Text sizes on the v2 chart, in px: the quadrant labels, the two-line axis-flip note, and the MEDIAN labels (smaller on phones). */
export const LABEL_PX = { quadrant: 11, note: 8, line: 6 } as const;

/**
 * Where the v2 chart's text goes inside the plot area, as canvas baselines, so no two labels share a row:
 * the x MEDIAN label on the bottom edge, the bottom quadrant labels above it, the axis-flip note above those,
 * and the top quadrant labels under the top edge. The MEDIAN labels follow their lines but are kept off the
 * quadrant rows and inside the plot.
 */
export function chartLabelLayout(area: PlotArea, viewport: 'xs' | 'sm' | 'md' | 'lg' | 'xl') {
    const median = viewport === 'xs' || viewport === 'sm' ? 9 : 11;
    const row = LABEL_PX.quadrant + LABEL_PX.line;
    const medianX = area.bottom - 5;
    const quadrantBottom = medianX - median - LABEL_PX.line;
    const quadrantTop = area.top + LABEL_PX.quadrant + 2;
    const noteBottom = quadrantBottom - row;
    return {
        median,
        medianX,
        quadrantTop,
        quadrantBottom,
        flipNote: [noteBottom - LABEL_PX.note - 4, noteBottom] as [number, number],
        /** baseline of the y MEDIAN label: just above its line, between the quadrant rows */
        medianY: (linePx: number) => Math.min(Math.max(linePx - 4, quadrantTop + median + LABEL_PX.line), quadrantBottom - row),
        /** centre of the x MEDIAN label: on its line, inside the plot */
        medianXCentre: (linePx: number, textWidth: number) =>
            Math.min(Math.max(linePx, area.left + textWidth / 2 + 4), area.right - textWidth / 2 - 4),
    };
}

/**
 * The dot colour for a team on a theme background: its primary when that reads against the background
 * (WCAG >= GAME_COLOR_MIN_CONTRAST), else its alternate when that does, else the primary (the dot's outline
 * still marks it). Null when the team has no valid colour, so the caller draws the theme colour.
 */
export function dotColor(team: { color?: string | null; alt_color?: string | null } | undefined, background: string): string | null {
    const valid = [team?.color, team?.alt_color].map((c) => /^#?([a-f\d]{6})$/i.exec(String(c ?? '').trim()))
        .filter((m): m is RegExpExecArray => !!m).map((m) => `#${m[1].toLowerCase()}`);
    return valid.find((c) => contrastRatio(c, background) >= GAME_COLOR_MIN_CONTRAST) ?? valid[0] ?? null;
}

export interface LabelCandidate { x: number; y: number; w: number; h: number; r: number }
export interface PlacedLabel { i: number; x: number; y: number; align: 'left' | 'right' | 'center' }
interface Box { l: number; r: number; t: number; b: number }
const overlaps = (a: Box, b: Box) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

/**
 * Name labels for the chart, placed greedily in `order` (most important first): each tries right, left,
 * above and below its mark, and takes the first spot inside `area` that overlaps no placed label and no
 * other mark. A candidate with no free spot gets no label, so two names never print over each other; at
 * most `max` are placed. `x, y` is the text anchor on its baseline, for `align`.
 */
export function placeLabels(cands: readonly LabelCandidate[], order: readonly number[], area: PlotArea, max: number): PlacedLabel[] {
    const placed: Box[] = [];
    const out: PlacedLabel[] = [];
    const marks: Box[] = cands.map((c) => ({ l: c.x - c.r, r: c.x + c.r, t: c.y - c.r, b: c.y + c.r }));
    for (const i of order) {
        if (out.length >= max) break;
        const c = cands[i];
        const gap = c.r + 2;
        const spots: [Box, PlacedLabel][] = [
            [{ l: c.x + gap, r: c.x + gap + c.w, t: c.y - c.h / 2, b: c.y + c.h / 2 }, { i, x: c.x + gap, y: c.y + c.h / 2 - 1, align: 'left' }],
            [{ l: c.x - gap - c.w, r: c.x - gap, t: c.y - c.h / 2, b: c.y + c.h / 2 }, { i, x: c.x - gap, y: c.y + c.h / 2 - 1, align: 'right' }],
            [{ l: c.x - c.w / 2, r: c.x + c.w / 2, t: c.y - gap - c.h, b: c.y - gap }, { i, x: c.x, y: c.y - gap - 1, align: 'center' }],
            [{ l: c.x - c.w / 2, r: c.x + c.w / 2, t: c.y + gap, b: c.y + gap + c.h }, { i, x: c.x, y: c.y + gap + c.h - 1, align: 'center' }],
        ];
        // ponytail: O(labels x marks) per candidate; fine at <= 2000 marks and a dozen labels
        const free = spots.find(([box]) => box.l >= area.left && box.r <= area.right && box.t >= area.top && box.b <= area.bottom
            && !placed.some((p) => overlaps(p, box)) && !marks.some((m, j) => j !== i && overlaps(m, box)));
        if (!free) continue;
        placed.push(free[0]);
        out.push(free[1]);
    }
    return out;
}

/**
 * Which points to try labelling first: those matching the highlight (name or team, case-insensitive), then
 * the rest by how far they sit from the medians, each axis scaled by its spread (the outliers a reader
 * looks for). Points missing an axis are never labelled.
 */
export function labelOrder(points: readonly { x: unknown; y: unknown; name?: string; pos_team?: string }[], highlight = ''): number[] {
    type P = { x: number; y: number; name?: string; pos_team?: string };
    const plotted = points.map((p, i) => ({ p, i }))
        .filter((entry): entry is { p: P; i: number } => finitePoint(entry.p));
    if (plotted.length === 0) return [];
    const mx = median(plotted.map(({ p }) => p.x)) ?? 0;
    const my = median(plotted.map(({ p }) => p.y)) ?? 0;
    const spread = (k: 'x' | 'y') => (Math.max(...plotted.map(({ p }) => p[k])) - Math.min(...plotted.map(({ p }) => p[k]))) || 1;
    const sx = spread('x');
    const sy = spread('y');
    const hl = highlight.trim().toLowerCase();
    const hit = (p: P) => !!hl && [p.name, p.pos_team].some((s) => (s ?? '').toLowerCase().includes(hl));
    const score = (p: P) => Math.hypot((p.x - mx) / sx, (p.y - my) / sy);
    return plotted.toSorted((a, b) => Number(hit(b.p)) - Number(hit(a.p)) || score(b.p) - score(a.p)).map(({ i }) => i);
}
