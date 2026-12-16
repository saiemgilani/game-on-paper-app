/**
 * Page-side step of the matchup builder: the 404 decision for a league without
 * season tables, the query parameters, and the cache policy. The data reads and
 * the template live in `components/routes/MatchupRoute.astro`. The exceptions are 'cfb-matchup-builder-v2''s ratings
 * read and 'pregame-models', made here so a failed read can still keep the page out of the cache (no child component sets
 * the policy).
 */
import type { AstroGlobal } from 'astro';
import { retrieveCfbRatings, type SDVCfbRating } from '../resources/sdv';
import { isFeatureEnabled } from '../utils/features';
import { METRIC_YEAR } from '../utils/constants';
import { LEAGUES, type League } from '../utils/league';
import { PREGAME_MODELS_FLAG, type PregameModels } from '../utils/pregameModels';
import { readPregameModels } from './pregameModels';

export interface MatchupParams {
    league: League;
    awaySeason: string;
    awayTeamId: string;
    homeSeason: string;
    homeTeamId: string;
    /** 'cfb-matchup-builder-v2' only: who hosts (the home side, the away side) or a neutral site, the default */
    site?: MatchupSite;
    /** 'cfb-matchup-builder-v2' only: cfb.ratings by season for the point total; null when a read failed or came back
     *  cut short (the page says the score is unavailable), absent when the flag is off or there is no matchup to show */
    ratings?: Record<number, SDVCfbRating[]> | null;
    /** 'pregame-models': each team-season's newest FPI snapshot and its projected wins; absent: no table */
    models?: PregameModels;
}

export type MatchupSite = 'neutral' | 'home' | 'away';

export type MatchupPrep = { notFound: true } | MatchupParams;

export async function prepareMatchup(Astro: AstroGlobal, league: League): Promise<MatchupPrep> {
    Astro.locals.league = league;
    // the builder is nothing but season-table reads; without them it is an empty
    // page with a college team selector, so it is a 404 for that league
    if (!LEAGUES[league].sdvEnabled) {
        Astro.cache.set(false);
        return { notFound: true };
    }
    const query = Astro.url.searchParams;
    // no season in the URL: the latest season the season tables cover, the year the
    // leaderboards and the sitemap read CURRENT_YEAR through (#338: was a literal 2025)
    const season = String(METRIC_YEAR);
    const awaySeason = query.get("awaySeason") || season;
    const awayTeamId = query.get("awayTeamId") || (league === 'nfl' ? "12" : "52");
    const homeSeason = query.get("homeSeason") || season;
    const homeTeamId = query.get("homeTeamId") || (league === 'nfl' ? "2" : "59");
    const canDisplayMatchupView = !!(awaySeason && homeSeason && awayTeamId && homeTeamId);
    if (canDisplayMatchupView) {
        Astro.cache.set({
            maxAge: 60 * 60 * 24, // one day
            tags: ['matchup', "favorites-enabled"],
        })
    } else {
        Astro.cache.set(false);
        Astro.response.headers.set("Cache-Control", "no-store"); // see game route: set(false) alone is cached ~2h
    }
    const site = query.get("site");
    const params: MatchupParams = { league, awaySeason, awayTeamId, homeSeason, homeTeamId, site: site === 'home' || site === 'away' ? site : 'neutral' };
    // only real seasons: a non-numeric one has no matchup to score, so no read (and no no-store) for it
    const seasonsOk = Number.isInteger(Number(awaySeason)) && Number.isInteger(Number(homeSeason));
    const modelsRead = league === 'cfb' && canDisplayMatchupView && isFeatureEnabled(PREGAME_MODELS_FLAG, Astro.locals)
        ? readPregameModels({ season: homeSeason, teamId: homeTeamId }, { season: awaySeason, teamId: awayTeamId }, Astro.locals) : null;
    if (league === 'cfb' && canDisplayMatchupView && seasonsOk && isFeatureEnabled('cfb-matchup-builder-v2', Astro.locals)) {
        params.ratings = await readMatchupRatings(params);
        if (params.ratings === null) {
            // a failed or cut-short read is not "no rating": the page says so and stays out of the cache
            Astro.cache.set(false);
            Astro.response.headers.set("Cache-Control", "no-store");
        }
    }
    if (modelsRead) {
        params.models = await modelsRead;
        if (params.models && 'failed' in params.models) {
            Astro.cache.set(false);
            Astro.response.headers.set("Cache-Control", "no-store");
        }
    }
    return params;
}

/** Each side's season and the one before it (its pace is shrunk toward the prior season); null if any read failed. */
export async function readMatchupRatings(p: Pick<MatchupParams, 'homeSeason' | 'awaySeason'>): Promise<Record<number, SDVCfbRating[]> | null> {
    const seasons = [...new Set([Number(p.homeSeason), Number(p.homeSeason) - 1, Number(p.awaySeason), Number(p.awaySeason) - 1])];
    const rows = await Promise.all(seasons.map((s) => retrieveCfbRatings(s)));
    return rows.some((r) => r === null) ? null : Object.fromEntries(seasons.map((s, i) => [s, rows[i] ?? []]));
}
