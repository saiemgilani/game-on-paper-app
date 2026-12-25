/**
 * The Data & Sources page's read and its cache policy, done in the page's frontmatter (a streamed render builds the
 * headers once that settles; routes/standings.ts says why). /data-sources is college football's, /nfl/data-sources the
 * NFL's (ACC-2026-0390: the Tools link used to send an NFL reader to the college page and header).
 */
import type { AstroGlobal } from 'astro';
import { sdvIngestStamp } from '../resources/sdv';
import { retrieveDataChecks } from '../resources/dataChecks';
import { CURRENT_YEAR } from '../utils/constants';
import type { DataChecks } from '../utils/dataChecks';
import { isFeatureEnabled } from '../utils/features';
import { freshnessStamp, STATUS_SURFACES, surfaceSource, type FreshnessStamp, type SurfaceSource } from '../utils/freshness';
import { LEAGUES, type League } from '../utils/league';

// every league: a basketball league's copy (pages/[league]/data-sources.astro, 'bball-site-pages') shows no status rows,
// since STATUS_SURFACES are football's tables
export type DataSourcesLeague = League;
export interface DataStatusRow { label: string; live: boolean; stamp: FreshnessStamp | null; source?: SurfaceSource }

/** The 'data-status' rows: each surface's table in the league's schema (the schedule is the league's own table). */
export async function prepareDataSources(Astro: AstroGlobal, league: DataSourcesLeague): Promise<{ showStatus: boolean; status: DataStatusRow[]; checks: DataChecks | null }> {
    // Off, the page reads nothing and its HTML is what the prerendered page served.
    const showStatus = LEAGUES[league].sport === 'football' && isFeatureEnabled('data-status', Astro.locals);
    // ACC-2026-0487: the play-by-play checks' results, and each row's source. Only football's play-by-play is checked.
    const checked = (league === 'cfb' || league === 'nfl') && isFeatureEnabled('data-checks', Astro.locals) ? league : null;
    const checksRead = checked ? retrieveDataChecks(checked, CURRENT_YEAR) : null;
    // sdvIngestStamp never rejects and shares one /v1/meta read per isolate; a missing key stays "Unknown"
    const status = showStatus
        ? await Promise.all(STATUS_SURFACES.map(async ({ label, table }) => ({
            label,
            live: table === null,
            stamp: table ? freshnessStamp(await sdvIngestStamp(league, table === 'schedule' ? LEAGUES[league].scheduleTable : table)) : null,
            ...(checked && { source: surfaceSource(checked, table) }),
        })))
        : [];
    // A meta outage (no stamp at all) must not hold an all-"Unknown" table in the edge cache.
    if (showStatus && status.every((s) => s.live || !s.stamp)) {
        Astro.cache?.set(false);
        Astro.response.headers.set('Cache-Control', 'no-store');
    } else {
        Astro.cache?.set({ maxAge: 60 * 5, tags: ['data-sources'] });
    }
    return { showStatus, status, checks: await checksRead };
}
