/**
 * 'game-story' (on): one final's game story from the Data API, sdv-db's nightly `{league}.game_story_*` tables
 * (sdv-db `game_story`, sdv-py's cfb_game_story / nfl_game_story / nba_game_story over the ingested plays), so the
 * page reads the story instead of the processor computing it per request. Null when the tables do not hold the game
 * (not built yet, or the tables not deployed: their 404); the page then shows the processor's story. Every other
 * failure throws, so the caller can tell an outage from a game the tables have not reached.
 */
import { retrieveRowsFrom, SDVRequestError } from './sdv';
import { storyFromRows, STORY_TABLES, type GameStory, type GameStoryRows } from '../utils/gameStory';
import type { TableCheck } from './sdv/response';
import type { SdvSource } from '../utils/league';

const YEAR = 60 * 60 * 24 * 365;
const HOUR = 60 * 60;
/** Decorative panel: a slow warehouse must not hold the page. */
const STORY_READ_TIMEOUT_MS = 5000;
/** A held game's rows only change with a rebuild (which moves the ingest stamp, so the key); no rows is re-read hourly. */
const ttl = (content: any) => (Array.isArray(content?.data) && content.data.length ? YEAR : HOUR);

export async function retrieveGameStory(source: SdvSource, gameId: string): Promise<GameStory | null> {
    if (!/^\d{6,12}$/.test(gameId)) return null;
    // A consistent six-table bundle can still belong to a different game.
    // Check the requested ID before caching and again on cached reads. The
    // processor uses a separate payload format and may omit row IDs.
    const requestedGame: TableCheck = ({ data }) => data.every(({ game_id }) =>
        (typeof game_id === 'string' || Number.isSafeInteger(game_id)) && String(game_id) === gameId);
    const read = (frame: keyof GameStoryRows, extra: Record<string, string> = {}) =>
        retrieveRowsFrom<Record<string, any>>(source, STORY_TABLES[frame], { game_id: gameId, limit: '100', ...extra }, ttl, true, STORY_READ_TIMEOUT_MS, requestedGame);
    try {
        const [summary, edges, moment, periods, runs, performers] = await Promise.all([
            read('summary'), read('edges', { order: 'rank' }), read('moment'), read('periods', { order: 'period' }), read('runs'), read('performers'),
        ]);
        return storyFromRows({ summary, edges, moment, periods, runs, performers });
    } catch (e) {
        if (e instanceof SDVRequestError && e.status === 404) return null;
        throw e;
    }
}
