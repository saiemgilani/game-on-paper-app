/**
 * The Data API reads behind the champions pages (S13, 'champions'): college football's postseason schedule rows
 * (`cfb.schedule`), and the NFL's Super Bowl rows from nflverse's schedule (`nfl.schedule`, game_type 'SB') with its
 * ESPN-keyed postseason rows (`nfl.espn_schedule`). utils/champions.ts picks the title games. Reads are strict and
 * timed: an outage is a 503 page, never an empty list.
 */
import { retrieveRowsFrom } from './sdv';
import { withDeadline } from './footballBestGames';
import { LEAGUES, leagueSource } from '../utils/league';
import {
    CFB_COLUMNS, NFL_POSTSEASON_COLUMNS, NFL_SUPER_BOWL_COLUMNS, cfbTitleGames, nflTitleGames,
    type ChampionsLeague, type PostseasonRow, type SuperBowlRow, type TitleGame,
} from '../utils/champions';

/** The schedules follow the nightly ingest: the season pages' window. */
const TTL = 6 * 60 * 60;
/** About 1,100 college postseason rows since 2004 (all divisions); the API's cap, so the list is one read. */
const LIMIT = '50000';
/** The Best Games boards' read timeout and deadline: a stalled API is a 503 page, not a hung one. */
const TIMEOUT_MS = 8000;
const DEADLINE_MS = 10_000;

async function read<T>(league: ChampionsLeague, table: string, query: Record<string, string>): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(leagueSource(league), table, { ...query, limit: LIMIT }, TTL, true, TIMEOUT_MS);
    if (rows.length >= Number(LIMIT)) throw new Error(`${table} reached the ${LIMIT}-row cap: the read is truncated`);
    return rows;
}

/** Every season's title game since the league's first season on the site (LEAGUES[league].seasons), newest first. */
export async function retrieveTitleGames(league: ChampionsLeague): Promise<TitleGame[]> {
    const first = String(LEAGUES[league].seasons[0]);
    if (league === 'cfb') {
        const rows = await withDeadline(
            read<PostseasonRow>('cfb', LEAGUES.cfb.scheduleTable, { season_type_id: '3', season__gte: first, select: CFB_COLUMNS }),
            DEADLINE_MS, 'the college champions read');
        return cfbTitleGames(rows);
    }
    const [superBowls, postseason] = await withDeadline(Promise.all([
        read<SuperBowlRow>('nfl', 'schedule', { game_type: 'SB', season__gte: first, select: NFL_SUPER_BOWL_COLUMNS }),
        read<PostseasonRow>('nfl', LEAGUES.nfl.scheduleTable, { season_type_id: '3', season__gte: first, select: NFL_POSTSEASON_COLUMNS }),
    ]), DEADLINE_MS, 'the NFL champions reads');
    return nflTitleGames(postseason, superBowls);
}
