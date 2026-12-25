import { escapeHtml } from './misc';
import { leaguePath, type League } from './league';

/**
 * 'chart-embeds' (ACC-2026-0608): a game's chart on a page of its own, for other sites to show in a frame. The page is
 * /embed/game/<id>/<chart> (and the /nfl twin); the game page offers its code under each chart (ChartEmbedCode.astro).
 */
export const CHART_EMBED_FLAG = 'chart-embeds';

export const EMBED_CHARTS = { 'win-probability': 'Win Probability', 'expected-points': 'Expected Points' } as const;
export type EmbedChart = keyof typeof EMBED_CHARTS;
export const isEmbedChart = (chart: unknown): chart is EmbedChart => typeof chart === 'string' && Object.hasOwn(EMBED_CHARTS, chart);

export const chartEmbedPath = (league: League, id: string | number, chart: EmbedChart) => leaguePath(league, `/embed/game/${id}/${chart}`);

/** A chart's own page, on the public URL or a preview viewer's: the only pages another site may frame (securityHeaders.ts). */
export const isChartEmbedPath = (pathname: string) => {
    const chart = /^(?:\/preview)?(?:\/nfl)?\/embed\/game\/\d+\/([a-z-]+)\/?$/.exec(pathname)?.[1];
    return isEmbedChart(chart);
};

/**
 * The code to paste. The chart is twice as wide as it is tall under one or two lines of text, so the frame keeps 3:2 at
 * every width, and a floor for a phone, where the text wraps. The width and height attributes are for a site that drops styles.
 */
export function chartEmbedCode(league: League, id: string | number, chart: EmbedChart, matchup: string): string {
    const src = new URL(chartEmbedPath(league, id, chart), 'https://gameonpaper.com').href;
    const title = escapeHtml(`${matchup}: ${EMBED_CHARTS[chart]} from Game on Paper`);
    return `<iframe src="${src}" title="${title}" width="640" height="427" loading="lazy" style="width:100%;max-width:640px;height:auto;aspect-ratio:3/2;min-height:270px;border:0"></iframe>`;
}
