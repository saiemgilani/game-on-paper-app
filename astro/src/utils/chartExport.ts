import { gameTitleText } from './gameTitle';

export interface WpExportMeta {
    title: string
    url: string
    completed: boolean
    /** when /process built the data; null until the payload carries it */
    updatedAt: string | null
}

/** "away 30 @ home 27: Win Probability (Final)": the page's h1 (gameTitleText, the same helper GameTitle renders), then what the image is. */
export function wpExportTitle(awayComp: any, homeComp: any, statusDetail: string): string {
    return `${gameTitleText(awayComp.team, homeComp.team, awayComp.score, homeComp.score)}: Win Probability (${statusDetail})`;
}

/** A data time for a shared image: the viewer's local time, with its zone named so the image reads anywhere. */
export function exportTime(iso: string, opts: { locale?: string; timeZone?: string } = {}): string {
    return new Intl.DateTimeFormat(opts.locale, {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: opts.timeZone,
    }).format(new Date(iso));
}

/**
 * The Download PNG line after a chart panel. The team page's panels span the window and each chart brings its own
 * .container, so the line needs one too to end where the chart's section does; a panel already in one must not be padded twice.
 */
export const exportLinkClass = (panel: Element): string =>
    `${panel.closest('.container, .container-fluid') ? '' : 'container '}print-export-control text-small text-end mb-2`;

/** The page's colors and font, read from document.body, that an exported image is drawn in. */
export interface ExportStyle { backgroundColor: string; color: string; fontFamily: string }

/**
 * The charts read the theme when they draw, so a chart calls this each time it draws: the canvas keeps the page's
 * colors from that moment, and the export ('print-export') composes with them even after a later theme change.
 */
export function stampExportStyle(canvas: HTMLCanvasElement, page: ExportStyle = getComputedStyle(document.body)): void {
    canvas.dataset.exportBg = page.backgroundColor;
    canvas.dataset.exportInk = page.color;
    canvas.dataset.exportFont = page.fontFamily;
}

/** The colors a canvas was drawn with (stampExportStyle), or the fallback for a chart that does not stamp. */
export function exportStyleOf(canvas: HTMLCanvasElement, fallback: ExportStyle): ExportStyle {
    const d = canvas.dataset;
    return d.exportBg && d.exportInk ? { backgroundColor: d.exportBg, color: d.exportInk, fontFamily: d.exportFont || fallback.fontFamily } : fallback;
}

/**
 * The shareable chart image: a title band, the chart canvases side by side on the page background, a footer line.
 * One canvas is the WP chart's download (G7); 'print-export' passes every canvas of a chart panel (a radar's two).
 */
export function composeChartPng(srcs: HTMLCanvasElement[], title: string, footer: string, page: ExportStyle): string {
    const dpr = window.devicePixelRatio || 1;
    const pad = 16 * dpr, titleH = 30 * dpr, footH = 24 * dpr;
    const chartW = srcs.reduce((w, c) => w + c.width, 0) + pad * (srcs.length - 1);
    const out = document.createElement('canvas');
    out.width = chartW + 2 * pad;
    out.height = Math.max(...srcs.map((c) => c.height)) + titleH + footH + 2 * pad;
    const ctx = out.getContext('2d')!;
    ctx.fillStyle = page.backgroundColor;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.fillStyle = page.color;
    // maxWidth: on a phone the title is wider than the chart, so the canvas narrows it to fit
    ctx.font = `bold ${16 * dpr}px ${page.fontFamily}`;
    ctx.fillText(title, pad, pad + 18 * dpr, chartW);
    let x = pad;
    for (const c of srcs) { ctx.drawImage(c, x, pad + titleH); x += c.width + pad; }
    ctx.font = `${11 * dpr}px ${page.fontFamily}`;
    ctx.fillText(footer, pad, out.height - pad, chartW);
    return out.toDataURL('image/png');
}

/** A chart panel's image title: the page title without the site name, then the panel's heading without its toggle. */
export function chartExportTitle(docTitle: string, panelHeading?: string | null): string {
    const page = docTitle.replace(/\s*\|\s*Game on Paper\s*$/, '').trim();
    const panel = (panelHeading ?? '').replace('[show/hide]', '').replace(/\s+/g, ' ').trim();
    return [page, panel].filter(Boolean).join(': ');
}

/** A download name from an image title: lowercase words joined by dashes. */
export function pngFileName(title: string): string {
    return `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'chart'}.png`;
}

/** The URL always; the data time too while the game can still change. */
export function wpExportFooter(meta: WpExportMeta, formatTime: (iso: string) => string): string {
    return (!meta.completed && meta.updatedAt) ? `${meta.url} | Updated ${formatTime(meta.updatedAt)}` : meta.url;
}
