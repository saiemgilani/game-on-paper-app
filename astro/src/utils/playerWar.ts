/**
 * The Value panel's pure step (BB-G27): his `player_war` row as the panel's lines.
 * WAR always travels with its 90% interval: the panel never prints a WAR without `war_lo` / `war_hi` next to it, and says
 * so when the producer ships none. Ranks and percentiles are the producer's `_rank` / `_pct` (rule B6).
 */
import type { PlayerWarRow } from '../resources/playerWar';
import { numberOrNull } from './numberDisplay';

export interface WarCell { value: number | null; rank: number | null; pct: number | null }
export interface WarPanel {
    war: WarCell & { lo: number | null; hi: number | null };
    vorp: WarCell;
    rating: number | null;
    poss: number | null;
    min: number | null;
    teams: number | null;
    /** NBA/WNBA: each source's WAR (BPM, RAPM, BOBAN); the headline is their mean. Empty in college. */
    sources: { label: string; war: number | null }[];
    ranked: boolean;
}

const SOURCES = [['BPM', 'bpm'], ['RAPM', 'rapm'], ['BOBAN', 'boban']] as const;

// A percentile never supplies the missing value or qualification. Ties
// may produce fractional ranks. Percentiles here use the 0-100 scale.
export function playerStanding(value: number | null, rank: number | null, pct: number | null) {
    const ranked = value != null && rank != null && Number.isFinite(rank) && rank >= 1;
    return { rank: ranked ? rank : null, pct: ranked && pct != null && Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null };
}

function workload(n: number | null): number | null {
    return n != null && Number.isFinite(n) && n >= 0 ? n : null;
}

/** His panel, or null when the producer has no row for him (the season is not built yet, or he did not play). */
export function warPanel(rows: readonly PlayerWarRow[]): WarPanel | null {
    const row = rows[0];
    if (!row) return null;
    const cell = (m: 'war' | 'vorp'): WarCell => {
        const value = numberOrNull(row[m]);
        return { value, ...playerStanding(value, row[`${m}_rank`], row[`${m}_pct`]) };
    };
    const sources = SOURCES
        .map(([label, s]) => ({ label, war: numberOrNull(row[`war_${s}`]) }))
        .filter((s) => s.war != null);
    const lo = numberOrNull(row.war_lo), hi = numberOrNull(row.war_hi);
    const interval = numberOrNull(row.war) != null && lo != null && hi != null && lo <= hi ? { lo, hi } : { lo: null, hi: null };
    const war = { ...cell('war'), ...interval };
    const vorp = cell('vorp');
    return {
        war, vorp, sources,
        rating: numberOrNull(row.rating),
        poss: workload(row.poss),
        min: workload(row.min),
        teams: row.teams != null && Number.isSafeInteger(row.teams) && row.teams > 0 ? row.teams : null,
        ranked: war.rank != null || vorp.rank != null,
    };
}

