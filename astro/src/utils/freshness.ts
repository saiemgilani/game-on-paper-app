/**
 * "Last updated" stamps for season surfaces. The ISO time comes from
 * `sdvIngestStamp` (resources/sdv.ts): the same /v1/meta stamp that keys the
 * table's KV entry, so the rows on the page are never older than their stamp.
 * Pure (no astro:* imports) so vitest runs it, and reusable by any surface.
 *
 * The server cannot know the viewer's zone, so it writes the time in UTC (what a
 * viewer without JS reads), and the page rewrites it into the viewer's own zone
 * (FreshnessStamp.astro), as the schedule page does with kickoff times.
 */

export interface FreshnessStamp { iso: string; text: string }

/**
 * The public data-status rows (/data-sources, flag 'data-status'): each season surface and the
 * cfb /v1/meta table its stamp comes from, the same table that stamps the surface itself.
 * `table: null` is read live from ESPN: it gets no stamp, never an invented one.
 */
export const STATUS_SURFACES: { label: string; table: string | null }[] = [
    { label: 'Team leaderboards', table: 'team_summaries' },
    { label: 'Passing leaderboards', table: 'passing' },
    { label: 'Rushing leaderboards', table: 'rushing' },
    { label: 'Receiving leaderboards', table: 'receiving' },
    { label: 'National trends', table: 'percentiles' },
    { label: 'Team schedules', table: 'schedule' },
    { label: 'Scoreboard, rankings and game pages', table: null },
];

/** Where a row's numbers come from ('data-checks'), and the public release its table is loaded from; ESPN's live row has none. */
export interface SurfaceSource { text: string; url: string | null }
const release = (tag: string) => `https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/${tag}`;
export function surfaceSource(league: 'cfb' | 'nfl', table: string | null): SurfaceSource {
    if (!table) return { text: 'ESPN', url: null };
    if (table === 'schedule') return league === 'nfl'
        ? { text: 'nflverse', url: 'https://github.com/nflverse/nflverse-data/releases/tag/schedules' }
        : { text: 'ESPN and College Football Data', url: release('cfb_schedules') };
    return league === 'nfl'
        ? { text: 'ESPN and nflverse play-by-play', url: release(`nfl_${table}`) }
        : { text: 'ESPN play-by-play', url: release(`espn_cfb_${table}`) };
}

/** An ingest time with its zone named. No `timeZone` = the viewer's own, which is what the page shows. */
export function freshnessTime(iso: string, opts: { locale?: string; timeZone?: string } = {}): string {
    return new Intl.DateTimeFormat(opts.locale, {
        month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: opts.timeZone,
    }).format(new Date(iso))
        // some ICU builds put a narrow no-break space before AM/PM; one plain space everywhere
        .replace(/\s+/g, ' ');
}

/**
 * The page's rewrite (FreshnessStamp.astro's script): every `time[data-freshness]` under `root`
 * into the viewer's own zone. An element whose time will not format keeps the server's UTC text.
 */
export function localizeFreshness(root: Pick<ParentNode, 'querySelectorAll'>, locale?: string): void {
    for (const el of root.querySelectorAll<HTMLTimeElement>('time[data-freshness]')) {
        try { el.textContent = freshnessTime(el.dateTime, { locale }); } catch { /* the UTC text stands */ }
    }
}

/** The server-rendered stamp: UTC, labelled. Null when the time is absent or unparseable: a stamp is never invented. */
export function freshnessStamp(iso: string | null | undefined): FreshnessStamp | null {
    if (!iso || !Number.isFinite(Date.parse(iso))) return null;
    return { iso, text: freshnessTime(iso, { locale: 'en-US', timeZone: 'UTC' }) };
}

/** Chart.js subtitle options that draw the stamp inside the canvas, so a saved image carries it. */
export function freshnessSubtitle(text: string | null | undefined) {
    return text
        ? { display: true, text: `Last updated: ${text}`, position: 'bottom' as const, align: 'end' as const, font: { family: '"Chivo", "Fira Mono", serif' } }
        : { display: false };
}
