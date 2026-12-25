/**
 * The Data API reads behind the league hub's "Tonight" (BB-G48, behind 'bball-hub-tonight'): a day's top player_box lines for
 * the standouts and each final's play_wp for its card's sparkline, from the league's ESPN-keyed games schema. Lenient like the
 * hub's line read: a failed read is a section or a sparkline left out, never a hub that does not render.
 */
import { retrieveRowsFrom } from './sdv';
import { inPlayOrder } from './nbaGame';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { MAX_LINE_READS } from './gameLines';
import { BASKETBALL } from '../basketball/config';
import type { StandoutBoxRow } from '../basketball/hub';
import type { BasketballLeague } from '../utils/league';

/** Nightly tables; the cache key also carries the table's ingest stamp, so a new ingest is a new read. */
const TTL = 6 * 60 * 60;
const BOX = 'game_id,athlete_display_name,team_abbreviation,opponent_team_abbreviation,minutes,points,rebounds,assists,game_score';
/** Five are shown; the rest is room for ties and for a line with no minutes. */
const STANDOUT_CANDIDATES = 25;

/** A day's best player_box lines by the producer's `game_score` (the API sorts its nulls, the DNPs, last). Empty for a day the nightly has not ingested yet. */
export async function retrieveDayBox(league: BasketballLeague, season: number, day: string): Promise<StandoutBoxRow[]> {
    return retrieveRowsFrom<StandoutBoxRow>(BASKETBALL[league].gamesSource, 'player_box',
        { season: String(season), game_date: day, select: BOX, order: '-game_score', limit: String(STANDOUT_CANDIDATES) }, TTL, false, NBA_READ_TIMEOUT_MS)
        .catch(() => []);
}

// On off days, locate the most recent ingested slate in the same week.
// Never combine dates or present an old slate as today's games.
export async function latestBoxDay(league: BasketballLeague, season: number, from: string, to: string) {
    const rows = await retrieveRowsFrom<{ game_date: string }>(BASKETBALL[league].gamesSource, 'player_box',
        { season: String(season), game_date__gte: from, game_date__lt: to, select: 'game_date', order: '-game_date', limit: '1' },
        TTL, false, NBA_READ_TIMEOUT_MS).catch(() => {
            console.warn('recent standouts: player box lookup unavailable', league);
            return [];
        });
    const day = rows[0]?.game_date;
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day >= to) return null;
    const parsed = Date.parse(day);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === day ? day : null;
}

/**
 * ESPN game id -> its home win probability by play, for the finals the nightly has ingested (the hub's first MAX_LINE_READS).
 * play_wp carries ESPN's `game_play_number` alone, so the order the plays were played in comes from the game's pbp (`inPlayOrder`);
 * a pbp read that failed or lacks a play leaves ESPN's order.
 */
export async function retrieveFinalsWp(league: BasketballLeague, games: readonly { id: string; season: number }[]): Promise<Map<string, (number | null)[]>> {
    const src = BASKETBALL[league].gamesSource;
    const got = await Promise.all(games.slice(0, MAX_LINE_READS).map(async ({ id, season }) => {
        const read = <T>(table: string, select: string) => retrieveRowsFrom<T>(src, table,
            { season: String(season), game_id: id, select, order: 'game_play_number', limit: '2000' }, TTL, false, NBA_READ_TIMEOUT_MS).catch((): T[] => []);
        const [wp, pbp] = await Promise.all([
            read<{ game_play_number: number; home_win_prob: number | null }>('play_wp', 'game_play_number,home_win_prob'),
            read<{ game_play_number: number; order_index: number | null }>('pbp', 'game_play_number,order_index'),
        ]);
        const at = new Map(inPlayOrder(pbp).map((r, i) => [Number(r.game_play_number), i]));
        const place = (r: { game_play_number: number }) => at.get(Number(r.game_play_number));
        const plays = wp.every((r) => place(r) != null) ? [...wp].sort((a, b) => place(a)! - place(b)!) : wp;
        return [id, plays.map((r) => r.home_win_prob)] as const;
    }));
    return new Map(got.filter(([, wp]) => wp.length > 0));
}
