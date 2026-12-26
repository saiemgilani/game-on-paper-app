import {Chart, LineController, type UpdateMode} from "chart.js";
import { color } from "chart.js/helpers";
import { SPECIAL_IMAGES, SPECIAL_IMAGES_DARK } from "../utils/constants";
import { teamLogoUrl, type League } from "../utils/league";

/**
 * A team's logo as a chart's point mark, loaded CORS-clean (ESPN's logo CDN is CORS-open). One cross-origin image drawn
 * without CORS taints the whole canvas: it can't be exported as a PNG, and newer Chrome (seen in 159, not in 149) grays
 * out the right-click "Copy image" and "Save image as" on it.
 */
export function chartTeamLogo(league: League, teamId: string | number, dark: boolean, size: number): HTMLImageElement {
    const img = new Image(size, size);
    img.crossOrigin = 'anonymous'; // before src: a late set does not apply to the load
    img.src = chartTeamLogoUrl(league, teamId, dark);
    return img;
}

/** A table mark and its chart point share the same URL and anonymous CORS request. */
export function chartTeamLogoUrl(league: League, teamId: string | number, dark: boolean): string {
    const key = String(teamId);
    return (dark ? SPECIAL_IMAGES_DARK[key] : undefined) ?? SPECIAL_IMAGES[key] ?? teamLogoUrl(league, key, dark);
}

/**
 * Takes the chart off canvas `id` so a new one can be drawn there. destroy() leaves the canvas a width of 300, which it did
 * not have before; the next chart then pairs that with the height the page gives it, and keeps that shape: twice as tall
 * as it should be on a laptop (ACC-2026-0645). Only for a canvas whose markup sets no width.
 */
export function clearChart(id: string) {
    const chart = Chart.getChart(id);
    if (!chart) return;
    const { canvas } = chart;
    chart.destroy();
    canvas.removeAttribute('width');
}

// The grid-line colour every Chart.js axis on the site shares: the theme's text colour (`ink`, the
// canvas's computed `color`), faded. 0.3 on white reads as a grid line; 0.2 on the dark background keeps
// the grid quiet under the brighter axis lines.
export function chartGridColor(ink: string, dark: boolean): string {
    return color(ink).alpha(dark ? 0.2 : 0.3).rgbString() ?? ink;
}

type GridContext = { tick?: { value?: number } };

// An axis's grid with its zero line drawn bold: the same ink at 0.75 and twice the width. The charts kept a
// fixed #AAAAAA/#ACACAC zero line when #339 moved the grid to chartGridColor, which on white (#BCBEBF) is
// nearly as dark, so the zero line disappeared into the grid.
export function chartGridLines(ink: string, dark: boolean) {
    const grid = chartGridColor(ink, dark);
    const zero = color(ink).alpha(0.75).rgbString() ?? ink;
    return {
        color: (c: GridContext) => (c.tick?.value === 0 ? zero : grid),
        lineWidth: (c: GridContext) => (c.tick?.value === 0 ? 2 : 1),
    };
}

export interface ValuePercentile {
    season: number
    pctile: number
    value: number
}

export interface ValueDistribution {
    min: number | null,
    q1: number | null
    median: number | null
    q3: number | null
    max: number | null
}

type Rgb = { r: number, g: number, b: number };

/**
 * Where the 50% line (value 0) falls on a gradient running from the y scale's top pixel to its bottom pixel, as an offset
 * in [0, 1]. Null while the scale has no height: a canvas too small for a plot area puts top, bottom and the 50% pixel on
 * one row, and that 0/0 is the non-finite offset `addColorStop` rejects.
 */
export function zeroLineOffset(top: number, zero: number, bottom: number): number | null {
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || !Number.isFinite(zero) || !(bottom - top > 0)) return null;
    const offset = (zero - top) / (bottom - top);
    return Number.isFinite(offset) ? Math.min(Math.max(offset, 0), 1) : null;
}

/**
 * The WP dataset's team colours for GradientFillLineController: JSON strings in hoverBorderColor (home) and
 * hoverBackgroundColor (away), which the gradients then replace. WinProbabilityChart and the tests both build them here.
 */
export function wpGradientColors(home: Rgb, away: Rgb) {
    return { hoverBackgroundColor: JSON.stringify(away), hoverBorderColor: JSON.stringify(home) };
}

// each WP dataset's team colours, read once from wpGradientColors' strings
const teamColors = new WeakMap<object, { home: Rgb, away: Rgb }>();
const rgba = (c: Rgb, alpha: string) => `rgba(${c.r},${c.g},${c.b}, ${alpha})`;

// The WP line and its fill in the home colour above the 50% line and the away colour below it. The gradient is rebuilt
// on every update from the y scale's current layout: a resize moves the 50% pixel, and a lens switch can put a side
// above 50% that the first series never reached.
export class GradientFillLineController extends LineController {
    update(mode: UpdateMode): void {
        const dataset = this.getDataset();
        let colors = teamColors.get(dataset);
        if (!colors && typeof dataset.hoverBorderColor == "string" && dataset.hoverBorderColor.includes("\"r\":")) {
            colors = { home: JSON.parse(dataset.hoverBorderColor), away: JSON.parse(dataset.hoverBackgroundColor as string) };
            teamColors.set(dataset, colors);
        }
        const yScale = this._cachedMeta.vScale;
        const ctx = this.chart.ctx;
        if (colors && yScale && ctx) {
            const { home, away } = colors;
            const offset = zeroLineOffset(yScale.top, yScale.getPixelForValue(0), yScale.bottom);
            if (offset != null) {
                const fill = ctx.createLinearGradient(0, yScale.top, 0, yScale.bottom);
                const stroke = ctx.createLinearGradient(0, yScale.top, 0, yScale.bottom);
                for (const [gradient, alpha] of [[fill, '0.5'], [stroke, '1.0']] as const) {
                    gradient.addColorStop(0, rgba(home, alpha));
                    gradient.addColorStop(offset, rgba(home, alpha));
                    gradient.addColorStop(offset, rgba(away, alpha));
                    gradient.addColorStop(1, rgba(away, alpha));
                }
                dataset.backgroundColor = fill;
                dataset.borderColor = stroke;
                dataset.hoverBackgroundColor = stroke;
                dataset.hoverBorderColor = stroke;
            } else {
                // no plot area (nothing is drawn): a plain team colour rather than the Colors plugin's default blue, until
                // the next update with a plot area builds the gradient
                dataset.backgroundColor = rgba(away, '0.5');
                dataset.borderColor = rgba(away, '1.0');
            }
        }
        return super.update(mode)
    }
}

/**
 * Redraw a built Chart.js chart with a new config. Chart.js reads a chart's inline plugins from `chart.config.plugins`,
 * which has a getter and no setter, so they are replaced in place: assigning `chart.plugins` did nothing, and the first
 * render's plugins kept drawing. The chart builder's player-mode name labels close over the points they were built for, so a filtered
 * chart kept naming the unfiltered players at its new marks (ACC-2026-0377: QBs named under "RB").
 */
export function reconfigureChart(
    chart: { data: unknown; options: unknown; config: { plugins?: unknown[] }; update: (mode?: 'none') => void },
    config: { data: unknown; options?: unknown; plugins?: unknown[] },
    mode?: 'none', // 'none' redraws without animating, for a re-order that moves no value
): void {
    chart.data = config.data;
    chart.options = config.options;
    // every caller (ChartBuilder, TrendsChart) builds with a plugins array, which Chart.js keeps as config.plugins. Chart.js tells a
    // new plugin from an old one by id, so a replacement with a known id gets no install/start call: no caller's plugin uses them
    const live = chart.config.plugins!;
    live.splice(0, live.length, ...(config.plugins ?? []));
    chart.update(mode);
}
