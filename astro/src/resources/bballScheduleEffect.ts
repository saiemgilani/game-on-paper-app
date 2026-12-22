/**
 * The Data API read behind the college team page's Schedule effect section (B1.3, behind 'bball-schedule-effect'): the team's
 * `team_adjustment_ledger` rows for the season, one per rated game, in `mbb` / `wbb`, keyed by ESPN's ids.
 */
import { ProcessorError } from './processorErrors';
import { wholeLedger } from '../utils/collegeLedger.mjs';
import { previewRelease } from './sdv/previewRelease';
import { retrieveRowsFrom } from './sdv';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { leagueSource } from '../utils/league';
import { BB_LEDGER_COLUMNS, bballScheduleEffect, type BbLedgerRow, type BbScheduleEffect } from '../utils/bballScheduleEffect';

/** The season products move once a day: the season pages' window. */
const TTL = 6 * 60 * 60;
/** A college season is about 40 games; the cap keeps a bad filter from paging. */
const GAME_LIMIT = '60';

/**
 * - `BbScheduleEffect`: the split;
 * - `'none'`: no rated game (a season the producer does not cover): nothing to show, cacheable;
 * - `'pending'`: the table and its public release are unavailable, or its rows do not add up to their own rating (a reload under way):
 *   no section, and the page is not cached so it shows up once loaded.
 * Any other failure, a timeout or a 5xx included, throws (the section's "unavailable").
 */
export async function retrieveScheduleEffect(league: 'mbb' | 'wbb', season: number, espnTeamId: number): Promise<BbScheduleEffect | 'none' | 'pending'> {
    let rows: BbLedgerRow[];
    try {
        rows = await retrieveRowsFrom<BbLedgerRow>(leagueSource(league), 'team_adjustment_ledger',
            { season: String(season), team_id: String(espnTeamId), select: BB_LEDGER_COLUMNS.join(','), order: 'date', limit: GAME_LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);
    } catch (e: any) {
        if (e?.status !== 404) throw e;
        try {
            rows = await previewRelease<BbLedgerRow>(e, `${league}-ledger`, season, espnTeamId, ({ data }) =>
                wholeLedger(data, season, espnTeamId));
        } catch (failure) {
            if (failure === e || (failure instanceof ProcessorError && failure.status === 404)) return 'pending';
            throw failure;
        }
    }
    if (rows.length === 0) return 'none';
    const effect = wholeLedger(rows, season, espnTeamId) && bballScheduleEffect(rows);
    if (effect) return effect;
    console.error(`ERROR: the ${league} ${season} team_adjustment_ledger rows of team ${espnTeamId} do not add up (${rows.length} rows)`);
    return 'pending';
}
