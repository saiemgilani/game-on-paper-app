/**
 * Page-side step of /<mbb|wbb>/tournaments/ncaa (one season's NCAA tournament bracket, and every champion), behind 'bball-ncaa-history'
 * (ACC-2026-0536). Both reads are sdv-db's ncaa_tournament_games, men from 1985 and women from 1982: the title games, which also say
 * which seasons there are, and the season's games. Either failing is the 503.
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import { NBA_READ_TIMEOUT_MS } from '../../resources/nbaGames';
import { retrieveRowsFrom } from '../../resources/sdv';
import { isFeatureEnabled } from '../../utils/features';
import { leaguePath } from '../../utils/league';
import { ncaaBracket, type NcaaBracket, type NcaaGameRow } from '../../utils/ncaaTournament';
import { seasonCache, setCache, uncacheable } from './cache';
import type { CollegeLeague } from './runs';

const TTL = 6 * 60 * 60;
export const NCAA_FIRST_SEASON: Record<CollegeLeague, number> = { mbb: 1985, wbb: 1982 };
/** The one tournament since then that was never played. */
export const NCAA_CANCELED = 2020;

export interface NcaaHistoryParams {
    league: CollegeLeague;
    season: number;
    /** newest first, the canceled one included */
    seasons: number[];
    bracket: NcaaBracket;
    /** each season's title game, newest first */
    finals: NcaaGameRow[];
}
export type NcaaHistoryPrep = { notFound: true } | { unavailable: true } | NcaaHistoryParams;

/** The bare page is the newest tournament's, so a season's own link always names it. */
export const ncaaHistoryHref = (league: CollegeLeague, season?: number) => leaguePath(league, '/tournaments/ncaa') + (season === undefined ? '' : `?season=${season}`);

export async function prepareNcaaHistory(Astro: AstroGlobal, league: CollegeLeague): Promise<NcaaHistoryPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-ncaa-history', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const read = (query: Record<string, string>) => retrieveRowsFrom<NcaaGameRow>(BASKETBALL[league].gamesSource, 'ncaa_tournament_games', query, TTL, true, NBA_READ_TIMEOUT_MS);
    try {
        const finals = await read({ teams_left: '2', order: '-season', limit: '100' });
        // the newest tournament with a champion leads; the canceled one keeps its place in the list
        const played = finals.map((r) => r.season);
        const seasons = [...played, ...(played[0] > NCAA_CANCELED ? [NCAA_CANCELED] : [])].sort((a, b) => b - a);
        const asked = Number(Astro.url.searchParams.get('season'));
        const season = seasons.includes(asked) ? asked : seasons[0];
        const rows = season === undefined || season === NCAA_CANCELED ? [] : await read({ season: String(season), order: 'bracket_slot', limit: '100' });
        if (finals.length === 0) uncacheable(Astro);
        else setCache(Astro, seasonCache(league));
        return { league, season: season ?? NCAA_FIRST_SEASON[league], seasons, bracket: ncaaBracket(rows), finals };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} NCAA tournament history: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
