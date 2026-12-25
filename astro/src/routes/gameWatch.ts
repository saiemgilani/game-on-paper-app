/**
 * Page-side step of the live games page (/watch and /nfl/watch, 'football-game-watch'): the scoreboard as the scoreboard page keeps it, then the
 * shared copy of each live game shown, for its last big play. It never asks the processor for a game, so a game nobody has open has no big play.
 */
import type { AstroGlobal } from 'astro';
import { getCurrentScoreboard, type ESPNScheduleEvent } from '../resources/espn';
import { peekLiveCopy } from '../resources/liveCopy';
import type { ProcessedGame } from '../resources/python';
import { CURRENT_YEAR } from '../utils/constants';
import { CACHE_TTL_MULTIPLIER, CURRENT_SEASON_CONFIG } from '../utils/config';
import { isLive, lastBigPlay, parseWatchPick, watchConferences, watchGames, watchTeams, type BigPlay, type WatchConference, type WatchOption, type WatchPick } from '../utils/gameWatch';
import { setCache, uncacheable } from './basketball/cache';

export interface WatchBoard { shown: { game: ESPNScheduleEvent; big: BigPlay | null }[]; teams: WatchOption[]; conferences: WatchConference[]; pick: WatchPick }
export interface WatchProps { league: 'cfb' | 'nfl'; /** null: the scoreboard's read failed */ board: WatchBoard | null }

async function bigPlayOf(league: 'cfb' | 'nfl', game: ESPNScheduleEvent): Promise<BigPlay | null> {
    if (!isLive(game)) return null;
    const text = await peekLiveCopy(league, game.id);
    if (!text) return null;
    const id = (side: string) => String(game.competitions[0].competitors.find((c) => c.homeAway === side)?.id);
    try {
        return lastBigPlay((JSON.parse(text) as ProcessedGame).plays ?? [], id('home'), id('away'));
    } catch (e) {
        console.warn(`game watch: the live copy of ${league} ${game.id} did not parse: ${e}`);
        return null;
    }
}

export async function prepareWatch(Astro: AstroGlobal, league: 'cfb' | 'nfl'): Promise<WatchProps> {
    Astro.locals.league = league;
    try {
        const games = await getCurrentScoreboard(true, true, league);
        const teams = watchTeams(games, league);
        const conferences = watchConferences(games, league, games[0]?.season?.year ?? CURRENT_YEAR);
        const pick = parseWatchPick(Astro.url.searchParams, teams, conferences);
        const shown: WatchBoard['shown'] = [];
        // one after another: a live copy is a few megabytes, and only its big play is kept
        for (const game of watchGames(games, pick)) shown.push({ game, big: await bigPlayOf(league, game) });
        const refresh = CURRENT_SEASON_CONFIG.scoreboardRefreshRate;
        setCache(Astro, { maxAge: refresh, swr: refresh * CACHE_TTL_MULTIPLIER, tags: ['scoreboard', `league:${league}`] });
        return { league, board: { shown, teams, conferences, pick } };
    } catch (e) {
        console.error(`ERROR while reading the ${league} games to watch: ${e}`);
        uncacheable(Astro);
        Astro.response.status = 503;
        Astro.response.headers.set('Retry-After', '60');
        return { league, board: null };
    }
}
