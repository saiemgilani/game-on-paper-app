/**
 * Ratings by date ('bball-past-ratings', ACC-2026-0426): the producer's daily ratings on one of its rating dates (resources/currentImpact.ts),
 * ranked here among the players with enough possessions by then, beside the latest rating. The producer publishes no rank for a past date,
 * so the page counts places; it changes no rating.
 */
import type { CurrentImpactRow } from '../resources/currentImpact';
import { numberOrNull } from './misc';

export const PAST_SORTS = { net: 'Rating', off: 'Offense', def: 'Defense' } as const;
export type PastSort = keyof typeof PAST_SORTS;
export interface PastLine {
    id: number; name: string; team: string; rank: number; net: number; off: number; def: number;
    /** the latest rating; null when the player has none. `rank` is null under the latest date's own floor */
    now: { value: number; rank: number | null } | null;
}

/** Four weeks of games fill the impact board's floor; before that a date asks for the same share of it, and opening night for none. */
const FULL_DAYS = 28;
const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
export const floorOn = (floor: number, opening: string, date: string): number => Math.round(floor * Math.min(1, Math.max(0, daysBetween(opening, date) / FULL_DAYS)));

/** The rating date the page opens on: the last one at least four weeks before the latest, or the season's first. */
export function defaultDate(dates: readonly string[]): string {
    return dates.filter((d) => daysBetween(d, dates.at(-1)!) >= FULL_DAYS).at(-1) ?? dates[0];
}
/** The rating date in force on a day: the latest on or before it, or the first. */
export const dateInForce = (dates: readonly string[], day: string): string => dates.filter((d) => d <= day).at(-1) ?? dates[0];

const FIELD = { net: 'current_impact', off: 'o_current_impact', def: 'd_current_impact' } as const;
interface Named { player_id: number; player_name: string | null; team_abbreviation: string | null; teams: string | null }

/** Each player's place by `sort` among those with at least `floor` offensive possessions; players level on the number share a place. */
function places(rows: readonly CurrentImpactRow[], sort: PastSort, floor: number): Map<number, number> {
    const rated = rows.flatMap((r) => { const v = numberOrNull(r[FIELD[sort]]); return v !== null && (r.off_poss ?? 0) >= floor ? [{ id: Number(r.player_id), v }] : []; }).sort((a, b) => b.v - a.v);
    const out = new Map<number, number>();
    rated.forEach((r, i) => out.set(r.id, i && rated[i - 1].v === r.v ? out.get(rated[i - 1].id)! : i + 1));
    return out;
}

/**
 * Everyone ranked on the date, best first. `named` is the season's player list: the producer also rates players who have not played yet that
 * season, and one who never did has no name there and is left out before anyone is ranked.
 */
export function pastRatings(then: { rows: readonly CurrentImpactRow[]; floor: number }, named: readonly Named[], now: { rows: readonly CurrentImpactRow[]; floor: number } | null, sort: PastSort): PastLine[] {
    const who = new Map(named.filter((p) => p.player_name).map((p) => [Number(p.player_id), p]));
    const rows = then.rows.filter((r) => who.has(Number(r.player_id)) && r.current_impact != null && r.o_current_impact != null && r.d_current_impact != null);
    const rank = places(rows, sort, then.floor), latest = new Map((now?.rows ?? []).map((r) => [Number(r.player_id), r])), rankNow = places(now?.rows ?? [], sort, now?.floor ?? 0);
    return rows.flatMap((r) => {
        const id = Number(r.player_id), place = rank.get(id);
        if (place === undefined) return [];
        const p = who.get(id)!, value = numberOrNull(latest.get(id)?.[FIELD[sort]]);
        return [{ id, name: p.player_name!, team: (p.teams ?? p.team_abbreviation ?? '').replaceAll(',', ', '), rank: place, net: r.current_impact!, off: r.o_current_impact!, def: r.d_current_impact!,
            now: value === null ? null : { value, rank: rankNow.get(id) ?? null } }];
    }).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}
