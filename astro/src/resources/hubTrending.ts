/**
 * The Data API reads behind the league hub's "This week" ('bball-hub-trending', ACC-2026-0510): a week's finals, their
 * pregame projections and its top player_box lines. A failed read answers null: the hub leaves that table out and is not cached.
 */
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, type BasketballLeague } from '../utils/league';
import type { TrendBoxRow, TrendPriorRow, TrendScheduleRow } from '../utils/hubTrending';

/** Nightly tables; the cache key also carries the table's ingest stamp, so a new ingest is a new read. */
const TTL = 6 * 60 * 60;
/** A college week is about 450 games at its busiest. */
const GAMES_LIMIT = '1500';
/** Five are shown; the rest is room for ties and for a line with no minutes. */
const BOX_LIMIT = '25';

export interface TrendingReads { schedule: TrendScheduleRow[] | null; priors: TrendPriorRow[] | null; box: TrendBoxRow[] | null }

export async function retrieveTrending(league: BasketballLeague, season: number, from: string, to: string): Promise<TrendingReads> {
    const src = BASKETBALL[league].gamesSource;
    const s = String(season);
    const read = async <T>(table: string, query: Record<string, string>): Promise<T[] | null> => {
        try {
            return await retrieveRowsFrom<T>(src, table, { season: s, ...query }, TTL, true, NBA_READ_TIMEOUT_MS);
        } catch (e) {
            console.error(`ERROR while loading the ${league} hub's week of ${table}: ${e}`);
            return null;
        }
    };
    const margin = PRO_LEAGUES.includes(league) ? 'wp_prior_exp_home_margin' : 'exp_home_margin';
    const week = { game_date__gte: from, game_date__lte: to };
    const [schedule, priors, box] = await Promise.all([
        read<TrendScheduleRow>('schedule', { ...week, select: 'game_id,game_date,status_type_completed,home_id,home_abbreviation,away_abbreviation,home_score,away_score', limit: GAMES_LIMIT }),
        read<Record<string, number | string | null>>('rated_priors', { ...week, select: `game_id,home_team_id,${margin}`, limit: GAMES_LIMIT }),
        read<TrendBoxRow>('player_box', { ...week, select: 'game_id,game_date,athlete_display_name,team_abbreviation,opponent_team_abbreviation,minutes,points,rebounds,assists,game_score', order: '-game_score', limit: BOX_LIMIT }),
    ]);
    return {
        schedule, box,
        priors: priors && priors.map((r) => ({ game_id: r.game_id!, home_team_id: r.home_team_id!, margin: r[margin] == null ? null : Number(r[margin]) })),
    };
}
