/**
 * The lineup builder ('bball-lineup-builder', ACC-2026-0513 and 0514): any five players' projected offense, defense and net, and
 * the best fifth for four. A five's rating is its players' daily ratings added up. On three seasons of possessions played
 * after the ratings were made (2023-24 to 2025-26, 673,157 of them) the sum needed no stretching: a point of it was worth
 * 0.90 to 0.96 on offense and 0.95 to 1.10 on defense (standard errors 0.05 and 0.07).
 */
import type { CurrentImpactRow, ImpactUpdate } from '../resources/currentImpact';
import type { PlayStyleRow } from '../resources/playStyles';

export const FIVE = 5;
export const FIFTH_SHOWN = 10;

export interface PoolPlayer { id: number; name: string; team: string; offense: number; defense: number; net: number; role: string | null; defender: string | null }

const text = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);

/**
 * Every rated player's offense, defense and net. Zero is the league's average player by possessions: the average is taken off here,
 * so a file published before the ratings were centered reads the same as one after.
 */
export function centeredRatings(now: readonly CurrentImpactRow[]): Map<number, { offense: number; defense: number; net: number }> {
    const rated = now.filter((r) => r.o_current_impact != null && r.d_current_impact != null);
    const average = (value: (r: CurrentImpactRow) => number, weight: (r: CurrentImpactRow) => number) => {
        const total = rated.reduce((n, r) => n + weight(r), 0);
        return total > 0 ? rated.reduce((n, r) => n + value(r) * weight(r), 0) / total : 0;
    };
    const zeroO = average((r) => r.o_current_impact!, (r) => r.off_poss ?? 0), zeroD = average((r) => r.d_current_impact!, (r) => r.def_poss ?? 0);
    return new Map(rated.map((r) => {
        const offense = r.o_current_impact! - zeroO, defense = r.d_current_impact! - zeroD;
        return [Number(r.player_id), { offense, defense, net: offense + defense }];
    }));
}

/** Every rated player with a name, best first. */
export function builderPool(update: Pick<ImpactUpdate, 'now' | 'players'>, styles: readonly PlayStyleRow[]): PoolPlayer[] {
    const who = new Map(update.players.map((p) => [Number(p.player_id), p]));
    const roles = new Map(styles.map((s) => [Number(s.player_id), s]));
    return [...centeredRatings(update.now)].flatMap(([id, r]) => {
        const p = who.get(id);
        if (!p?.player_name) return [];
        const s = roles.get(id);
        return [{ id, name: p.player_name, team: p.team_abbreviation ?? '', ...r, role: text(s?.off_archetype), defender: text(s?.def_archetype) }];
    }).sort((a, b) => b.net - a.net || a.id - b.id);
}

export interface BuiltLineup { players: PoolPlayer[]; offense: number; defense: number; net: number; /** what the sum does not know about this five */ notes: string[] }

export function buildLineup(pool: readonly PoolPlayer[], ids: readonly number[]): BuiltLineup {
    const players = ids.flatMap((id) => pool.find((p) => p.id === id) ?? []);
    const sum = (k: 'offense' | 'defense') => players.reduce((n, p) => n + p[k], 0);
    const [offense, defense] = [sum('offense'), sum('defense')];
    const notes: string[] = [];
    if (players.length === FIVE) {
        const handlers = players.filter((p) => p.role === 'primary ball handler').length;
        if (handlers >= 3) notes.push(`${handlers} primary ball handlers: there is one ball, and the sum does not take that off.`);
        if (!handlers) notes.push('No primary ball handler.');
        if (!players.some((p) => p.role === 'spot-up shooter' || p.role === 'off-ball shooter')) notes.push('No spot-up or off-ball shooter.');
        if (!players.some((p) => p.defender === 'big-man defender')) notes.push('No big-man defender.');
    }
    return { players, offense, defense, net: offense + defense, notes };
}

/** The best fifths for the four, from one team or (null) anyone, by the five's net. */
export function bestFifths(pool: readonly PoolPlayer[], ids: readonly number[], team: string | null): PoolPlayer[] {
    return pool.filter((p) => !ids.includes(p.id) && (team === null || p.team === team)).slice(0, FIFTH_SHOWN);
}

/** ?ids=: up to five player ids, once each, in order. */
export function parseLineupIds(raw: string | null): number[] {
    return [...new Set((raw ?? '').split(',').map((s) => s.trim()).filter((s) => /^[1-9]\d{0,9}$/.test(s)).map(Number))].slice(0, FIVE);
}

/** The producer's lineup_id: the five ids in order, joined. */
export const lineupId = (ids: readonly number[]): string => [...ids].sort((a, b) => a - b).join('-');
