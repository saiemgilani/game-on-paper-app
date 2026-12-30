/**
 * The Data API reads behind basketball Season Search (ACC-2026-0360, 'bball-season-search'): the player-seasons of
 * `{lg}.player_season_box_rates` at or above every threshold (football's statSearchQuery: one `<col>__gte` each, the
 * first filter descending, STAT_SEARCH_LIMIT rows), then their names. The table carries none, and the generic route has
 * no `__in` (sdv-db api/query.py: eq, ne, gt, lt, gte, lte, like), so names come one team at a time from
 * `{lg}.player_season_stats` (each team's athletes across every season, ~400 rows; the same read for every search).
 */
import { retrieveRowsFrom } from './sdv';
import { readDeadline } from '../utils/readDeadline';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import type { TableCheck } from './sdv/response';
import { STAT_SEARCH_LIMIT, statSearchQuery } from '../utils/statSearch';

export interface BballSeasonRow {
    season: number
    athlete_id: number | string
    team_id: number | null
    games: number | null
    minutes: number | null
    pts: number | null
    reb: number | null
    ast: number | null
    name: string | null
    [stat: string]: string | number | null
}

const TTL = 60 * 60 * 24;
const SELECT = 'season,athlete_id,team_id,games,minutes,pts,reb,ast';
// ponytail: one name read per team, capped; a list spanning more teams shows the rest by ESPN id. An `__in` operator on
// sdv-db's generic route would make it one read.
export const NAME_TEAM_CAP = 40;
/** A team's athletes over every season: ~15 a season x ~25 seasons; a read at the cap is truncated, so it fails loud. */
const TEAM_LIMIT = '2000';
/** A Worker holds six connections waiting for headers at once; more only queue, and a queued read's timeout runs. */
const NAME_POOL = 6;
/** The name reads share one budget: past it the rest show by ESPN id and the page is degraded (never cached). */
export const NAME_BUDGET_MS = 4000;

/** The searched columns as read, before naming (the index signature above would make an `Omit` lose them). */
type RawSeasonRow = Pick<BballSeasonRow, 'season' | 'athlete_id' | 'team_id' | 'games' | 'minutes' | 'pts' | 'reb' | 'ast'>;

function validAthlete(id: unknown): boolean {
    return (typeof id === 'string' || typeof id === 'number') && /^[1-9]\d{0,11}$/.test(String(id));
}

/** An ignored filter, wrong order or duplicated season would change which players make the capped list. */
function searchCheck(filters: Record<string, number>): TableCheck {
    const thresholds = Object.entries(filters);
    return ({ data, count, next }) => {
        // The generic table route counts this page, not all matching seasons.
        if (count != null && count !== data.length) return false;
        if (!thresholds.length || data.length > STAT_SEARCH_LIMIT || (next != null && data.length < STAT_SEARCH_LIMIT)) return false;
        const seen = new Set<string>();
        let last = Infinity;
        for (const row of data) {
            if (!validAthlete(row.athlete_id) || !Number.isSafeInteger(row.season) || Number(row.season) < 1
                || (row.team_id !== null && (!Number.isSafeInteger(row.team_id) || Number(row.team_id) < 1))) return false;
            const key = String(row.athlete_id) + '/' + row.season;
            if (seen.has(key)) return false;
            seen.add(key);
            for (const [stat, minimum] of thresholds) {
                const value = row[stat];
                if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) return false;
            }
            const primary = Number(row[thresholds[0][0]]);
            if (primary > last) return false;
            last = primary;
        }
        return true;
    };
}

const completeNames: TableCheck = ({ data, count, next }) =>
    next == null && (count == null || count === data.length) && data.length < Number(TEAM_LIMIT);

class NameBudgetExpired extends Error {}

/** `p`, or a rejection once `ms` pass: the budget covers the whole read (meta, KV, fetch), not just its fetch. */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
    return readDeadline(p, ms, () => new NameBudgetExpired(`past the ${ms} ms name budget`));
}

export interface BballSeasonSearch {
    rows: BballSeasonRow[]
    /** a name read failed: the page renders, but is never cached (a day of "ESPN athlete <id>" for an outage) */
    degraded: boolean
}

/** The seasons at or above every threshold, named; `null` when the search read failed, so the page says so, not "none". */
export async function retrieveBballSeasonSearch(league: BasketballLeague, filters: Record<string, number>, budgetMs = NAME_BUDGET_MS): Promise<BballSeasonSearch | null> {
    const source = BASKETBALL[league].gamesSource;
    let rows: RawSeasonRow[];
    try {
        rows = await retrieveRowsFrom(source, 'player_season_box_rates', { ...statSearchQuery(filters), select: SELECT }, TTL, true, NBA_READ_TIMEOUT_MS, searchCheck(filters));
    } catch (err) {
        console.error(`ERROR while searching ${league} player_season_box_rates: ${err}`);
        return null;
    }
    // the teams in list order, so the top of the list is named first
    const teams = [...new Set(rows.map((r) => r.team_id).filter((t): t is number => t !== null))].slice(0, NAME_TEAM_CAP);
    const requested = new Set(rows.map((r) => String(r.athlete_id)));
    const names = new Map<string, string | null>();
    let degraded = false;
    const deadline = Date.now() + budgetMs;
    let next = 0;
    let skipped = 0;
    // Timers and Date.now() can disagree by a tick. A timer that has already
    // expired must close the whole queue, even while its underlying read drains.
    let expired = false;
    const work = async () => {
        while (next < teams.length) {
            const team = teams[next++];
            const left = deadline - Date.now();
            if (expired || left <= 0) { skipped++; continue; }
            try {
                const got = await within(retrieveRowsFrom<{ athlete_id: number | string; athlete_display_name: string | null }>(source, 'player_season_stats',
                    { team_id: String(team), category: 'averages', stat_name: 'gamesPlayed', select: 'athlete_id,athlete_display_name', limit: TEAM_LIMIT }, TTL, true, Math.min(NBA_READ_TIMEOUT_MS, left), completeNames), left);
                for (const g of got) {
                    if (!validAthlete(g.athlete_id)) continue;
                    const id = String(g.athlete_id);
                    if (!requested.has(id) || g.athlete_display_name == null) continue;
                    const name = typeof g.athlete_display_name === 'string' ? g.athlete_display_name.trim() : '';
                    if (!name) { degraded = true; continue; }
                    // Different teams may finish in either order. Never let the last response choose a disputed name.
                    if (names.has(id) && names.get(id) !== name) {
                        degraded = true;
                        names.set(id, null);
                    } else names.set(id, name);
                }
            } catch (err) {
                if (err instanceof NameBudgetExpired) expired = true;
                // a missing name is shown as the ESPN id; the search itself stands
                degraded = true;
                console.error(`ERROR while naming ${league} team ${team} for Season Search: ${err}`);
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(NAME_POOL, teams.length) }, work));
    if (skipped) {
        degraded = true;
        console.error(`ERROR while naming ${league} Season Search: ${skipped} team reads past the ${budgetMs} ms budget`);
    }
    return { rows: rows.map((r) => ({ ...r, name: names.get(String(r.athlete_id)) ?? null })), degraded };
}
