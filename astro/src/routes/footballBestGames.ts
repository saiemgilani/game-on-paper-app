// src/routes/footballBestGames.ts
/**
 * Page-side step of the football Best Games boards (ACC-2026-0363, behind 'football-best-games'): /best-games (college)
 * and /nfl/best-games, the basketball board's steps (routes/basketball/bestGames.ts prepareBoard: the season and its
 * fallback, the filters, the cache) on sdv-db's cfb/nfl game_excitement. The template is components/routes/BestGamesRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { retrieveFootballBestGamesSeason, type FootballBoardLeague } from '../resources/footballBestGames';
import { joinBestGames } from '../utils/bestGames';
import { LEAGUES } from '../utils/league';
import { prepareBoard, type BestGamesPrep } from './basketball/bestGames';

/**
 * The first season the select offers: the first season of ESPN plays sdv-db holds and game_excitement is built over
 * (cfb.pbp from 2004, nfl.espn_pbp from 2002, read off the live tables 2026-12-12), the leagues' own first seasons.
 */
export const FOOTBALL_GEI_FIRST_SEASON: Record<FootballBoardLeague, number> = { cfb: 2004, nfl: 2002 };

export async function prepareFootballBestGames(Astro: AstroGlobal, league: FootballBoardLeague): Promise<BestGamesPrep> {
    return prepareBoard(Astro, {
        league,
        // the league's last listed season (utils/constants CURRENT_YEAR): the season pages' rule
        current: LEAGUES[league].seasons.at(-1)!, first: FOOTBALL_GEI_FIRST_SEASON[league],
        load: async (s) => { const r = await retrieveFootballBestGamesSeason(league, s); return joinBestGames(r.excitement, r.schedule); },
        // the basketball season pages' hold, tagged with the league so a purge of it clears the board
        cache: { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: [league] },
    });
}
