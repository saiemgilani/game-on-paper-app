/**
 * Page-side step of the Transfer Portal totals page (/portal, 'cfb-portal-totals'): the view from the URL, the read and the
 * cache policy run in the page frontmatter while the response headers are open. College only.
 */
import type { AstroGlobal } from 'astro';
import { easternDay } from '../resources/footballBestGames';
import { retrievePortalRows } from '../resources/portalTotals';
import { SDVRequestError } from '../resources/sdv/response';
import { isFeatureEnabled } from '../utils/features';
import {
    nextDay, PORTAL_FIRST_SEASON, PORTAL_POSITIONS, portalPosition, portalRunning, portalSeasonOn, portalSort, portalTotals, portalWindowText,
    sortPortalTeams, type PortalSort, type PortalTeamCount, type PortalTotals,
} from '../utils/portalTotals';
import { PLUS_TEASER_ROWS, playerSectionLocked } from '../utils/plus';
import { setCache, uncacheable } from './basketball/cache';

export interface PortalParams {
    season: number;
    /** The default is showing the last season until new entries arrive. */
    fallback?: boolean;
    /** newest first */
    seasons: number[];
    /** today, Eastern */
    today: string;
    position: string | null;
    sort: PortalSort;
    ascending: boolean;
    /** null: the read failed, and the page says so */
    totals: PortalTotals | null;
    /** one team's own totals ('cfb-portal-team'), every position whatever the position picked; null: no team picked */
    team: { id: number; name: string; totals: PortalTotals } | null;
    /** a reader without Plus, once it launched: the season's totals and the teams with the most losses */
    locked?: boolean;
}

/** Seconds to midnight in the East, 1 at least. No day the page turns on is one the clocks change on. */
function secondsLeftToday(now: Date): number {
    const [h, m, s] = now.toLocaleTimeString('en-GB', { timeZone: 'America/New_York' }).split(':').map(Number);
    return 24 * 60 * 60 - (h * 60 + m) * 60 - s;
}

export async function preparePortalTotals(Astro: AstroGlobal, now = new Date()): Promise<PortalParams> {
    Astro.locals.league = 'cfb';
    const params = Astro.url.searchParams;
    const today = easternDay(now.toISOString())!;
    const latest = portalSeasonOn(today);
    const seasons = Array.from({ length: latest - PORTAL_FIRST_SEASON + 1 }, (_, i) => latest - i);
    const asked = seasons.find((s) => String(s) === params.get('season'));
    const selected = portalPosition(params.get('pos'));
    const position = PORTAL_POSITIONS.includes(selected) ? selected : null;
    const locked = playerSectionLocked(Astro.locals);
    const view = locked
        ? { seasons, today, position: null, sort: 'losses' as const, ascending: false, locked }
        : { seasons, today, position, sort: portalSort(params.get('sort')), ascending: params.get('dir') === 'asc' };
    let season = asked ?? latest;
    // some midnights change the page without new rows: the window opens or closes, the season ends, November adds the next one.
    // The copy cached the day before goes no further than that midnight (Eastern).
    const tomorrow = nextDay(today);
    const turns = () => portalSeasonOn(tomorrow) !== latest || portalWindowText(season, today) !== portalWindowText(season, tomorrow)
        || portalRunning(season, today) !== portalRunning(season, tomorrow);
    let fallback = false;
    try {
        let rows = await retrievePortalRows(season);
        // November, before the new season's first entry: open on the last one
        fallback = rows.length === 0 && asked === undefined && latest > PORTAL_FIRST_SEASON;
        if (fallback) rows = await retrievePortalRows(--season);
        // The newest season's empty response retries after one minute. Do not
        // mask its first publication behind hours of stale fallback HTML.
        const policy = fallback || turns()
            ? { maxAge: Math.min(fallback ? 60 : 3600, secondsLeftToday(now)), swr: 0 }
            : { maxAge: 3600, swr: 6 * 3600 };
        if (rows.length > 0) setCache(Astro, { ...policy, tags: ['season'] });
        else uncacheable(Astro);
        const totals = portalTotals(rows, season, easternDay, view.position);
        if (locked) {
            const teams = sortPortalTeams(totals.teams, 'losses', false).slice(0, PLUS_TEASER_ROWS);
            return { ...view, season, fallback, totals: { ...totals, teams, positions: [], days: [], undated: 0, unlisted: 0 }, team: null };
        }
        const picked: PortalTeamCount | undefined = rows.length > 0 && isFeatureEnabled('cfb-portal-team', Astro.locals) ? totals.teams.find((t) => String(t.id) === params.get('team')) : undefined;
        return { ...view, season, fallback, totals, team: picked ? { id: picked.id, name: picked.name, totals: portalTotals(rows, season, easternDay, null, picked.id) } : null };
    } catch (e) {
        // the API's answer by its status alone: its text is never copied into the log, since the table is a paid one
        console.error(`ERROR while reading the ${season} portal totals: ${e instanceof SDVRequestError ? `HTTP ${e.status}` : 'unavailable'}`);
        uncacheable(Astro);
        // an outage is a 503 monitoring can see; the page still renders its controls
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { ...view, season, fallback, totals: null, team: null };
    }
}
