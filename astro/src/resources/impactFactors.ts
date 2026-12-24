/** The Data API read behind the player page's RAPM parts ('bball-impact-factors', ACC-2026-0470): sdv-db player_factor_rapm, one row a season. Strict. */
import { retrieveRows } from './sdv';
import { FACTOR_COLUMNS, factorLines, type FactorLine, type FactorRow } from '../utils/impactFactors';
import type { BasketballLeague } from '../utils/league';

const TTL = 6 * 60 * 60;

export async function retrieveImpactFactors(league: BasketballLeague, season: number, personId: number): Promise<FactorLine[] | 'none'> {
    const rows = await retrieveRows<FactorRow>(league, 'player_factor_rapm', { season: String(season), player_id: String(personId), select: FACTOR_COLUMNS.join(','), limit: '1' }, TTL, true);
    return factorLines(rows[0]) ?? 'none';
}
