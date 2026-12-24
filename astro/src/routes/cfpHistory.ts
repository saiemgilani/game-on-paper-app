/**
 * Page-side step of the playoff history (/playoff/history, 'cfb-playoff-history'). The seasons kept in the repository need no read; a
 * failed read of the later ones leaves them on the page, says what is missing, answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveLaterPlayoffs } from '../resources/cfpHistory';
import { CFP_LAST_KEPT, cfpRecords, finishedGames, historyBracket, scheduleGames, type CfpRecords, type HistoryBracket } from '../utils/cfpHistory';
import { setCache, uncacheable } from './basketball/cache';

export interface CfpHistoryProps {
    season: number; seasons: number[]; bracket: HistoryBracket; records: CfpRecords;
    /** the last season kept in the repository when the later ones could not be read, else null */
    missingAfter: number | null;
}

export async function prepareCfpHistory(Astro: AstroGlobal): Promise<CfpHistoryProps> {
    Astro.locals.league = 'cfb';
    let games = finishedGames();
    let missingAfter: number | null = null;
    try {
        games = [...games, ...scheduleGames(await retrieveLaterPlayoffs())];
        setCache(Astro, { maxAge: 60 * 60, swr: 60 * 60, tags: ['season', 'playoff'] });
    } catch (e) {
        console.error(`ERROR while reading the later playoffs: ${e}`);
        missingAfter = CFP_LAST_KEPT;
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
    }
    const seasons = [...new Set(games.map((g) => g.season))].sort((a, b) => b - a);
    const season = seasons.find((s) => String(s) === Astro.url.searchParams.get('season')) ?? seasons[0];
    return { season, seasons, bracket: historyBracket(games, season)!, records: cfpRecords(games), missingAfter };
}
