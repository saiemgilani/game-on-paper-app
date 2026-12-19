/**
 * The Data API reads behind /<nba|wnba>/standings (BB-G23): sdv-db's pro season products (BB-D18, sdv-db #186), in
 * nba_stats / wnba_stats. `season_sims` and `season_standings` are daily `(season, as_of_date)` snapshots, one row per
 * team (stats.nba.com team ids); `lottery_odds` is one row per `(season, lottery_slot, pick)`, written only when the
 * league has published chances for its number of lottery teams (the 2027 WNBA lottery's seven have none). Every
 * probability, seed and rank is the producer's (sdv-py nba_season_sim / nba_season_standings / nba_draft_lottery_odds);
 * the page reads, orders and formats. Reads are strict, so an outage (503) is never mistaken for an empty season.
 */
import { retrieveRowsFrom } from '../../../resources/sdv';
import { NBA_READ_TIMEOUT_MS } from '../../../resources/nbaGames';
import { leagueSource } from '../../../utils/league';
import { lotteryCheck, simsCheck, snapshotCheck, standingsCheck, weekCheck } from './checks';
import type { TableCheck } from '../../../resources/sdv/response';
import type { Snapshot } from '../../../utils/bracketology';
import type { ProLeague, ProWeekRow } from './standings';
import type { ProSimRow, ProStandingRow, LotteryOddsRow, ProSnapshot } from './types';
import { SNAPSHOT_TTL_SECONDS, snapshotTTL } from '../snapshotTTL';

export type { ProSimRow, ProSnapshot } from './types';

/** One season-day is 30 rows (NBA) and the lottery grid 196; the cap keeps a bad filter from paging silently. */
const LIMIT = '500';

/** The latest snapshot day of `season`, or of any season when it is omitted; null when there is none. */
export async function retrieveLatestProSnapshot(league: ProLeague, season?: number): Promise<Snapshot | null> {
    const rows = await retrieveRowsFrom<Snapshot>(leagueSource(league), 'season_sims', {
        ...(season != null ? { season: String(season) } : {}), order: '-as_of_date', limit: '1', select: 'season,as_of_date',
    }, snapshotTTL, true, NBA_READ_TIMEOUT_MS, snapshotCheck(season));
    return rows[0] ?? null;
}

/**
 * The latest snapshot day of `season` on or before `day`, with each team's top-6 and playoff chances; null when there is
 * none (or it holds no rows). Both reads carry a timeout: the page waits on them beside the day's reads.
 */
export async function retrieveProWeekRef(league: ProLeague, season: number, day: string): Promise<{ as_of_date: string; rows: ProWeekRow[] } | null> {
    const read = <T>(q: Record<string, string>, check: TableCheck) => retrieveRowsFrom<T>(leagueSource(league), 'season_sims', { season: String(season), ...q }, SNAPSHOT_TTL_SECONDS, true, NBA_READ_TIMEOUT_MS, check);
    const [first] = await read<Snapshot>({ as_of_date__lte: day, order: '-as_of_date', limit: '1', select: 'season,as_of_date' }, snapshotCheck(season, day));
    if (!first) return null;
    const as_of_date = first.as_of_date;
    const rows = await read<ProWeekRow>({ as_of_date, select: 'season,as_of_date,team_id,p_top6,p_playoffs', limit: LIMIT }, weekCheck({ season, as_of_date }));
    return rows.length > 0 ? { as_of_date, rows } : null;
}

/** The sims and standings on one snapshot day, and the season's lottery odds. */
export async function retrieveProSnapshot(league: ProLeague, { season, as_of_date }: Snapshot): Promise<ProSnapshot> {
    const day = { season: String(season), as_of_date, limit: LIMIT };
    const [sims, standings, lottery] = await Promise.all([
        retrieveRowsFrom<ProSimRow>(leagueSource(league), 'season_sims', day, snapshotTTL, true, NBA_READ_TIMEOUT_MS, simsCheck({ season, as_of_date })),
        retrieveRowsFrom<ProStandingRow>(leagueSource(league), 'season_standings', day, snapshotTTL, true, NBA_READ_TIMEOUT_MS, standingsCheck({ season, as_of_date })),
        retrieveRowsFrom<LotteryOddsRow>(leagueSource(league), 'lottery_odds', { season: String(season), limit: LIMIT }, snapshotTTL, true, NBA_READ_TIMEOUT_MS, lotteryCheck(season)),
    ]);
    return { sims, standings, lottery };
}
