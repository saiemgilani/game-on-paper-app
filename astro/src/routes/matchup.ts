/**
 * Page-side step of the matchup builder: the 404 decision for a league without
 * season tables, the query parameters, and the cache policy. The data reads and
 * the template live in `components/routes/MatchupRoute.astro`.
 */
import type { AstroGlobal } from 'astro';
import { METRIC_YEAR } from '../utils/constants';
import { LEAGUES, type League } from '../utils/league';

export interface MatchupParams {
    league: League;
    awaySeason: string;
    awayTeamId: string;
    homeSeason: string;
    homeTeamId: string;
    /** 'cfb-matchup-builder-v2' only: who hosts (the home side, the away side) or a neutral site, the default */
    site?: MatchupSite;
}

export type MatchupSite = 'neutral' | 'home' | 'away';

export type MatchupPrep = { notFound: true } | MatchupParams;

export function prepareMatchup(Astro: AstroGlobal, league: League): MatchupPrep {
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
    return { league, awaySeason, awayTeamId, homeSeason, homeTeamId, site: site === 'home' || site === 'away' ? site : 'neutral' };
}
