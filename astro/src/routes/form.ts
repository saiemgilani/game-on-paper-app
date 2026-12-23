/**
 * Page-side step of the Form page (S1, 'form'): `/year/[year]/form`, the `/form` redirect and the `/nfl` twins. The year
 * check, the view from the URL, the read and the cache policy run in the page frontmatter while the response headers are
 * open; both leagues render components/leaderboards/FormPage.astro. The middleware 404s every path while the flag is off
 * (utils/form.ts isFormPath). Once 'gop-plus' is on it gates every one (utils/plus.ts isFormPlusPage) and this runs for a
 * Plus viewer, or for the default view of a reader without Plus: both renders are no-store whatever is set here
 * (withPreviewCacheGuard).
 */
import type { AstroGlobal } from 'astro';
import { retrieveFormRows } from '../resources/form';
import { METRIC_YEAR } from '../utils/constants';
import { carryAdminParams } from '../utils/adminView';
import { activeByDefault, formSearch, parseFormState, type FormLeague, type FormRow, type FormState } from '../utils/form';
import { LEAGUES, leaguePath } from '../utils/league';
import { keepPreviewSurface } from '../utils/preview';
import { setCache, uncacheable } from './basketball/cache';

export interface FormParams {
    league: FormLeague;
    season: number;
    state: FormState;
    /** null: the read failed, and the page says so */
    rows: FormRow[] | null;
    /** state.active, or the season's default (utils/form.ts activeByDefault) */
    activeOnly: boolean;
}
export type FormPrep = { redirect: string } | { notFound: true } | FormParams;

/** 'season' is a tag the ingest purge clears (utils/pagePurge.ts). */
export const FORM_CACHE = { maxAge: 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

/** The current page on the view the URL asked for: on the /preview surface when the request is, and with an admin's overrides (pages/conference/[slug].astro). */
const toCurrent = (Astro: AstroGlobal, league: FormLeague) => ({
    redirect: keepPreviewSurface(carryAdminParams(leaguePath(league, `/year/${METRIC_YEAR}/form`) + formSearch(Astro.url.searchParams), Astro.url.search), Astro.originPathname ?? Astro.url.pathname),
});

export function prepareFormIndex(Astro: AstroGlobal, league: FormLeague): { redirect: string } {
    Astro.locals.league = league;
    return toCurrent(Astro, league);
}

export async function prepareForm(Astro: AstroGlobal, league: FormLeague): Promise<FormPrep> {
    Astro.locals.league = league;
    const year = Astro.params.year ?? '';
    const season = Number(year);
    if (!/^\d{4}$/.test(year) || !LEAGUES[league].seasons.includes(season)) return { notFound: true };
    // as the season boards: a season opens once its metrics are released
    if (season > METRIC_YEAR) return toCurrent(Astro, league);
    const state = parseFormState(Astro.url.searchParams);
    let rows: FormRow[] | null = null;
    try {
        rows = await retrieveFormRows(league, season, state);
        // an empty answer is never kept, as the Usage board's (routes/leaderboards.ts prepareUsageRead)
        if (rows.length > 0) setCache(Astro, FORM_CACHE);
        else uncacheable(Astro);
    } catch (e) {
        console.error(`ERROR while reading the ${league} ${season} form page: ${e}`);
        uncacheable(Astro);
        // an outage is a 503 monitoring can see; the page still renders its controls
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
    }
    return { league, season, state, rows, activeOnly: state.active ?? activeByDefault(league, rows ?? [], Date.now()) };
}
