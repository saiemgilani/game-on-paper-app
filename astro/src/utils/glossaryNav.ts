/**
 * Which sports the glossary is for, and the Header's and Footer's link to it. Kept apart from resources/glossary.ts so
 * the Header and Footer (on every page) read the flag states only, not the glossary's JSON.
 */
import { FLAGS } from './features';
import { BASKETBALL_LEAGUES, LEAGUES, type League } from './league';

/** The glossary's two vocabularies: the football leagues (cfb, nfl) share one, the basketball leagues the other. */
export type GlossarySport = 'football' | 'basketball';
export const GLOSSARY_SPORTS: readonly GlossarySport[] = ['football', 'basketball'];
export const SPORT_LEAGUES: Record<GlossarySport, readonly League[]> = { football: ['cfb', 'nfl'], basketball: BASKETBALL_LEAGUES };
export const sportOf = (league: League): GlossarySport => (LEAGUES[league].sport === 'football' ? 'football' : 'basketball');

/** public for every viewer: cfb has no flag, every other league is its own flag */
export const leagueIsPublic = (league: League): boolean => league === 'cfb' || FLAGS[league] === 'on';

/**
 * The sports the prerendered glossary is for: a sport once one of its leagues is public. Decided by the leagues, not
 * by the terms, so a term written for both sports cannot put basketball on the page (and its chips, and every page's
 * Header link) while every basketball league is in preview.
 */
export function glossarySports(): GlossarySport[] {
    return GLOSSARY_SPORTS.filter((s) => SPORT_LEAGUES[s].some(leagueIsPublic));
}

/**
 * The Header's Tools > Glossary link and the Footer's, from a league's pages. While the glossary is for one sport it is
 * the plain page; once it is for both, it opens filtered to the league's sport (`#sport=`, read in the browser: the
 * page prerenders, and a fragment keeps one canonical URL and one cache entry). Clearing the filter shows every term.
 */
export function glossaryNavHref(league: League, sports: readonly GlossarySport[] = glossarySports(), filterOn: boolean = glossaryFilterOn()): string {
    return filterOn && sports.length > 1 ? `/glossary/#sport=${sportOf(league)}` : '/glossary';
}

/** The glossary's search and sport filter ('glossary-filter'): build-time state, since the page prerenders. */
export const glossaryFilterOn = (): boolean => FLAGS['glossary-filter'] === 'on';
