/**
 * Chart Builder v2 ('chart-builder-v2'): the pure parts, tested without a
 * canvas. `components/charts/ChartBuilder.svelte` draws; this decides.
 */
import { SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS } from './constants';
import { leaguePath, type League } from './league';
import { generateCategoryForMetric, generateSubCategoryForMetric, generateTeamMetricTitle, metricHasBetterSide, shouldInvertSortForMetric } from './misc';
import { PREVIEW_PATH_PREFIX } from './preview';
import { METRICS, resolveMetric } from '../resources/metricRegistry';

/** The caption colours the builder already draws in. */
export const CHART_TEXT = { light: '#525252', dark: '#e8e6e3' } as const;

export type MarkMode = 'logos' | 'dots';

/** 'metric-registry' (F13): the bases an offense wants low, from the registry (adds start_position).
 *  turnovers is not registered, so it is carried over from misc.ts's list. */
export const REGISTRY_WANTS_LOW = [...Object.values(METRICS).filter((m) => m.polarity === 'lower').map((m) => m.key), 'turnovers'];

/**
 * Which registry label a title uses: `label` (the full name: chart title, table, tooltip, summary),
 * `short` (the builder's metric menus) or `axis` (the chart's axis titles).
 */
export type TitleVariant = 'label' | 'short' | 'axis';
const SIDE_WORD = { off: 'Off', def: 'Def', margin: 'Net' } as const;

/**
 * A column's title; with `registry` ('metric-registry') the registry's label first, else today's.
 * `variant` picks the registry's `short` or `axis` label instead; a column the registry does not
 * resolve, a suffixed one (_rank), an empty label, and the axis label of a pass / rush column (the
 * registry's axis text is the base metric's, with no phase in it) fall back to the full title.
 * Without `registry` every variant is today's title.
 */
export function metricTitle(metric: string, registry = false, variant: TitleVariant = 'label'): string {
    const title = generateTeamMetricTitle(metric, registry ? resolveMetric : undefined);
    if (!registry || variant === 'label') return title;
    const r = resolveMetric(metric);
    if (!r || r.suffix) return title;
    const text = variant === 'short' ? r.short : (r.phase ? '' : r.axis);
    if (!text) return title;
    return r.side ? `${SIDE_WORD[r.side]} ${text}` : text;
}

/**
 * The builder's one answer for "is lower better" on an axis: a metric's own side picks the category.
 * v2 never flips a style/volume column (no better side), so its High/Low captions read on the
 * unflipped scale; the public builder (v2 off) flips as before. `registry` ('metric-registry') takes the
 * lower-is-better list from the metric registry (start_position).
 */
export function lowerIsBetter(metric: string, v2: boolean, registry = false): boolean {
    return (!v2 || metricHasBetterSide(metric)) && shouldInvertSortForMetric(metric.includes('_def') ? 'defensive' : 'offensive', metric, registry ? REGISTRY_WANTS_LOW : undefined);
}

/** Median of the finite values; a team with no value (null) is skipped, never read as 0. */
export function median(values: readonly (number | null | undefined)[]): number | null {
    const v = values.filter((n): n is number => Number.isFinite(n)).toSorted((a, b) => a - b);
    if (v.length === 0) return null;
    const mid = Math.floor(v.length / 2);
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * The crosshair: both medians and the team count over the teams that plot (x and y both finite),
 * so a team missing one axis moves neither line.
 */
export function plottedMedians(points: readonly { x: unknown; y: unknown }[]) {
    const plotted = points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)) as { x: number; y: number }[];
    return { teams: plotted.length, x: median(plotted.map((p) => p.x)), y: median(plotted.map((p) => p.y)) };
}

/** A menu entry: `title` is the menu text (the registry's short label when on), `label` the full title (the option's tooltip). */
export interface RailFamily { family: string; metrics: { key: string; title: string; label: string }[] }
const FAMILY_ORDER = ['Differential: Passing', 'Differential: Rushing', 'Differential: Other', 'Offensive: Passing',
    'Defensive: Passing', 'Offensive: Rushing', 'Defensive: Rushing', 'Offensive: Other', 'Defensive: Other'];
const NOT_METRICS = ['fbs_class', 'valid_games', 'team_id', 'pos_team', 'division', 'conference', 'season'];

/** Every plottable team column once, grouped as the builder's selects group them today; with `registry` each is titled by its short label. */
export function metricRail(columns: string[] = SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS, registry = false): RailFamily[] {
    const byFamily = new Map<string, RailFamily>();
    for (const m of columns) {
        if (NOT_METRICS.includes(m) || m.endsWith('_rank')) continue;
        if ((m.includes('passrate') && m.includes('_rush')) || (m.includes('rushrate') && m.includes('_pass'))) continue;
        const family = `${generateCategoryForMetric(m)}: ${generateSubCategoryForMetric(m)}`;
        if (!byFamily.has(family)) byFamily.set(family, { family, metrics: [] });
        byFamily.get(family)!.metrics.push({ key: m, title: metricTitle(m, registry, 'short'), label: metricTitle(m, registry) });
    }
    return FAMILY_ORDER.filter((f) => byFamily.has(f)).map((f) => byFamily.get(f)!);
}

export function chartTitle(x: string, y: string, season: string | number, filtered: boolean, registry = false): string {
    return `${metricTitle(y, registry)} vs ${metricTitle(x, registry)} (${season})${filtered ? ' (Filtered)' : ''}`;
}

/** Two different keys for the Random button; `rand` is injectable so tests are deterministic. */
export function randomAxes(keys: string[], rand: () => number = Math.random): [string, string] {
    const i = Math.floor(rand() * keys.length);
    let j = Math.floor(rand() * (keys.length - 1));
    if (j >= i) j += 1;
    return [keys[i], keys[j]];
}

/** Quadrant captions. Axes are flipped so better is up and right; an axis with no better side reads High/Low. */
export function quadrantLabels(xTitle: string, yTitle: string, xRanked = true, yRanked = true) {
    const [up, down] = yRanked ? ['Better', 'Worse'] : ['High', 'Low'];
    const [right, left] = xRanked ? ['Better', 'Worse'] : ['High', 'Low'];
    return {
        topRight: `${up} ${yTitle} / ${right} ${xTitle}`, topLeft: `${up} ${yTitle} / ${left} ${xTitle}`,
        bottomRight: `${down} ${yTitle} / ${right} ${xTitle}`, bottomLeft: `${down} ${yTitle} / ${left} ${xTitle}`,
    };
}

/** The text a screen reader gets for the canvas: team count, both medians, and what the corners mean. */
export function chartSummary(teams: number, x: { title: string; median: string }, y: { title: string; median: string }, q: ReturnType<typeof quadrantLabels>): string {
    return `${teams} teams. Median ${x.title}: ${x.median}. Median ${y.title}: ${y.median}. `
        + `Top right: ${q.topRight}. Bottom left: ${q.bottomLeft}.`;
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

/** The one-line empty state when the loaded season has no values to plot, or null when there is something to draw. */
export function emptyChartMessage(points: { x: unknown; y: unknown }[], x: string, y: string, season: string | number, registry = false): string | null {
    const has = (k: 'x' | 'y') => points.some((p) => Number.isFinite(p[k]));
    const missing = [!has('x') && x, !has('y') && y].filter((m): m is string => !!m);
    if (points.length > 0 && missing.length === 0) return null;
    const title = (m: string) => metricTitle(m, registry);
    const metrics = missing.length === 1 ? title(missing[0]) : `${title(x)} vs ${title(y)}`;
    return `No data for ${metrics} in ${season}.`;
}

export function builderUrl(league: League, s: { season: string | number; x: string; y: string; hl?: string; mode?: MarkMode }): string {
    const q = new URLSearchParams({ season: String(s.season), x: s.x, y: s.y });
    if (s.hl?.trim()) q.set('hl', s.hl.trim());
    if (s.mode === 'dots') q.set('mode', 'dots');
    return leaguePath(league, `/charts/builder?${q}`);
}

/**
 * Keep a builder navigation on the uncacheable /preview surface when it started there (as Footer.astro does
 * for links): a public URL can serve its cached copy, which has no v2 props.
 */
export function keepPreviewSurface(target: string, pathname: string): string {
    const onPreview = pathname === PREVIEW_PATH_PREFIX || pathname.startsWith(`${PREVIEW_PATH_PREFIX}/`);
    return onPreview ? `${PREVIEW_PATH_PREFIX}${target}` : target;
}
