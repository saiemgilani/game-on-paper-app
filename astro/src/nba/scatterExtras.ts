/**
 * 'bball-scatter-extras' (ACC-2026-0360): football's chart-builder extras for the basketball scatter
 * (components/nba/ScatterBuilder.svelte): the generated title, the median crosshair's corner labels, the one-line
 * summary and the shareable axes. The wording is football's (utils/chartBuilder.ts quadrantLabels / chartSummary),
 * restated here because that module pulls the metric registry into a client island.
 */
import { fmtMetric, scatterLayout, type Medians, type Quadrants } from './charts/scatterChart';
import { AXIS_METRICS, SCATTER_INFO, type AxisMetric, type ScatterPoint } from './scatterMetrics';

/** Axes with no better side (volume and context): their corners read High / Low, the rest Better / Worse. */
const UNRANKED: ReadonlySet<AxisMetric> = new Set<AxisMetric>(['fgaPg', 'min', 'usgPct', 'pace', 'sos']);

/** A metric's name in the title, corners and summary: its axis already runs an inverted metric the other way, so no "(reversed)". */
const named = (m: AxisMetric) => SCATTER_INFO[m].label.replace(/ \(reversed\)$/, '');

/** utils/chartBuilder.ts quadrantLabels. Better is always up and right: an inverted metric's axis runs the other way. */
export function scatterQuadrants(x: AxisMetric, y: AxisMetric): Quadrants {
    const corner = named;
    const xt = corner(x), yt = corner(y);
    const [up, down] = UNRANKED.has(y) ? ['High', 'Low'] : ['Better', 'Worse'];
    const [right, left] = UNRANKED.has(x) ? ['High', 'Low'] : ['Better', 'Worse'];
    return {
        topRight: `${up} ${yt} / ${right} ${xt}`, topLeft: `${up} ${yt} / ${left} ${xt}`,
        bottomRight: `${down} ${yt} / ${right} ${xt}`, bottomLeft: `${down} ${yt} / ${left} ${xt}`,
    };
}

/** The title, the corner labels and the summary line for the plotted axes. */
export function scatterExtras(points: ScatterPoint[], x: AxisMetric, y: AxisMetric, subject: string, noun: string, medians?: Medians) {
    const { visible, medianX, medianY } = scatterLayout(points, x, y, medians);
    const quadrants = scatterQuadrants(x, y);
    const n = visible.length;
    return {
        title: `${named(y)} vs ${named(x)} (${subject})`,
        quadrants,
        // utils/chartBuilder.ts chartSummary
        summary: `${n} ${noun}${n === 1 ? '' : 's'}. Median ${named(x)}: ${fmtMetric(x, medianX)}. `
            + `Median ${named(y)}: ${fmtMetric(y, medianY)}. Top right: ${quadrants.topRight}. Bottom left: ${quadrants.bottomLeft}.`,
    };
}

/** `href` (a same-site path or URL) with `?x=&y=` set, every other parameter and the hash kept; a path stays a path. */
export function withAxes(href: string, x: AxisMetric, y: AxisMetric): string {
    const u = new URL(href, 'https://gameonpaper.com');
    u.searchParams.set('x', x);
    u.searchParams.set('y', y);
    const path = u.pathname + u.search + u.hash;
    return /^https?:/.test(href) ? u.origin + path : path;
}

/** A shared link's `?x=&y=`, each kept only when it is one of this view's axes. */
export function axesFromQuery(search: string, metrics: readonly AxisMetric[]): { x?: AxisMetric; y?: AxisMetric } {
    const q = new URLSearchParams(search);
    const pick = (v: string | null) => (v && (metrics as readonly string[]).includes(v) && (AXIS_METRICS as readonly string[]).includes(v) ? (v as AxisMetric) : undefined);
    return { x: pick(q.get('x')), y: pick(q.get('y')) };
}
