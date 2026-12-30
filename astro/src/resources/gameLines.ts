/** The read behind BB-G43's Lines and markets panel ('bball-lines'): the game's one `{lg}.game_lines` row (BB-D33, sdv-db #216). */
/**
 * The Data API read behind the league hub's market line (BB-G47, behind 'bball-hub'): `{league}.game_lines` (BB-D33), one row
 * per ESPN game with the books' median spread, total, moneylines and the no-vig market win probability. Lenient: a failed or
 * missing read is a card with no line, never a hub that does not render (the current season is only partly mapped).
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import { cover, LINES_FROM, type GameLine } from '../utils/gameLines';

export interface GameLineRow {
    game_id: number | string;
    n_books: number | null;
    spread_home_open: number | null; spread_home_close: number | null;
    total_open: number | null; total_close: number | null;
    market_home_wp_open: number | null; market_home_wp_close: number | null;
    ats_result: 'home' | 'away' | 'push' | null;
}

/** Lines move once a night (the nightly build); the read's cache key also carries the table's ingest stamp. */
const TTL = 6 * 60 * 60;
const SELECT = 'season,game_id,n_books,spread_home_open,spread_home_close,total_open,total_close,market_home_wp_open,market_home_wp_close,ats_result';
// ponytail: one read per game (the API has no IN filter, and a college day's ESPN ids are not contiguous); a board past this
// many games (an all-D-I fallback day) gets lines on its first cards only. A ranged or batched read if that matters.
export const MAX_LINE_READS = 40;

/** ESPN game id -> its game_lines row, for the games that have one. */
export async function retrieveGameLines(league: BasketballLeague, games: readonly { id: string; season: number }[]): Promise<Map<string, GameLineRow>> {
    const src = BASKETBALL[league].gamesSource;
    const rows = await Promise.all(games.slice(0, MAX_LINE_READS).map(({ id, season }) =>
        retrieveRowsFrom<GameLineRow & { season: number }>(src, 'game_lines', { season: String(season), game_id: id, select: SELECT, limit: '2' }, TTL, false, NBA_READ_TIMEOUT_MS)
            .catch(() => [])));
    const lines = new Map<string, GameLineRow>();
    rows.forEach((matches, i) => {
        const { id, season } = games[i];
        if (matches.length === 1 && matches[0]?.season === season && String(matches[0].game_id) === id) lines.set(id, matches[0]);
    });
    return lines;
}

const YEAR = 60 * 60 * 24 * 365;

/** A finished game's settled row (its results are in) never changes. */
export function settled(l: GameLine | null): boolean {
    if (!l) return false;
    const { home_margin: margin, spread_home_close: spread } = l;
    return margin != null && Number.isSafeInteger(margin) && margin !== 0 && spread != null && Number.isFinite(spread)
        && l.ats_result === cover(spread, margin, 0);
}

/** The row, or null when the game has none (an unmapped game, or a season before the odds files); strict, so a failed read throws. */
export async function retrieveGameLine(league: BasketballLeague, season: number | null, gameId: string): Promise<GameLine | null> {
    if (season == null || season < LINES_FROM[league]) return null;
    const matches = (rows: GameLine[]) => rows.length === 1 && rows[0]?.season === season && String(rows[0].game_id) === gameId;
    const rows = await retrieveRowsFrom<GameLine>(BASKETBALL[league].gamesSource, 'game_lines', { season: String(season), game_id: gameId, limit: '2' },
        (c: any) => (Array.isArray(c?.data) && matches(c.data) && settled(c.data[0]) ? YEAR : TTL), true, NBA_READ_TIMEOUT_MS);
    if (!rows.length) return null;
    if (!matches(rows)) throw new Error('Ambiguous basketball market response');
    return rows[0];
}
