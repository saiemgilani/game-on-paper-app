/**
 * Page-side step of the Form page (S1, 'form'): `/year/[year]/form`, the `/form` redirect and the `/nfl` twins. The year
 * check, the view from the URL, the read and the cache policy run in the page frontmatter while the response headers are
 * open; both leagues render components/leaderboards/FormPage.astro. The middleware 404s every path while the flag is off
 * (utils/form.ts isFormPath).
 */
import type { AstroGlobal } from 'astro';
import { retrieveFormRows } from '../resources/form';
import { METRIC_YEAR } from '../utils/constants';
import { activeByDefault, parseFormState, type FormLeague, type FormRow, type FormState } from '../utils/form';
import { LEAGUES, leaguePath } from '../utils/league';
import { setCache, uncacheable } from './basketball/cache';

export interface FormParams {
    league: FormLeague;
    season: number;
    state: FormState;
    /** null: the read failed, and the page says so */
    rows: FormRow[] | null;
    /** state.active, or the season's default */
    activeOnly: boolean;
}
export type FormPrep = { redirect: string } | { notFound: true } | FormParams;

/** 'season' is a tag the ingest purge clears (utils/pagePurge.ts). */
export const FORM_CACHE = { maxAge: 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

export function prepareFormIndex(Astro: AstroGlobal, league: FormLeague): { redirect: string } {
    Astro.locals.league = league;
    return { redirect: leaguePath(league, `/year/${METRIC_YEAR}/form`) };
}

export async function prepareForm(Astro: AstroGlobal, league: FormLeague): Promise<FormPrep> {
    Astro.locals.league = league;
    const year = Astro.params.year ?? '';
    const season = Number(year);
    if (!/^\d{4}$/.test(year) || !LEAGUES[league].seasons.includes(season)) return { notFound: true };
    // as the season boards: a season opens once its metrics are released
    if (season > METRIC_YEAR) return { redirect: leaguePath(league, `/year/${METRIC_YEAR}/form`) + Astro.url.search };
    const state = parseFormState(Astro.url.searchParams);
    let rows: FormRow[] | null = null;
    try {
        rows = await retrieveFormRows(league, season, state);
        setCache(Astro, FORM_CACHE);
    } catch (e) {
        console.error(`ERROR while reading the ${league} ${season} form page: ${e}`);
        uncacheable(Astro);
    }
    return { league, season, state, rows, activeOnly: state.active ?? activeByDefault(rows ?? [], Date.now()) };
}
