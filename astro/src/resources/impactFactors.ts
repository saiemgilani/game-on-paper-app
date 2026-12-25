/**
 * The Data API read behind the player page's RAPM parts ('bball-impact-factors', ACC-2026-0470): sdv-db player_factor_rapm, one row a
 * season. Strict. Every column (no `select`): the transition split's exist only once the table is rebuilt with them, and naming a
 * missing column fails the read.
 */
import { retrieveRows } from './sdv';
import { impactParts, type FactorRow, type ImpactParts } from '../utils/impactFactors';
import type { BasketballLeague } from '../utils/league';

const TTL = 6 * 60 * 60;

export async function retrieveImpactFactors(league: BasketballLeague, season: number, personId: number): Promise<ImpactParts | 'none'> {
    const rows = await retrieveRows<FactorRow>(league, 'player_factor_rapm', { season: String(season), player_id: String(personId), limit: '1' }, TTL, true);
    return impactParts(rows[0]) ?? 'none';
}
