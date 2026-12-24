/**
 * Pick a lineup from real seasons: the award ballot (/ballot, 'cfb-award-ballot'), one season's players from every team, and the all-time roster
 * (/all-time-roster, 'cfb-all-time-roster'), one team's seasons since 2014. Each spot is chosen from that position's leaders by one plain
 * number, and the whole lineup fits in a link. The same code runs on the server and in the browser.
 */
import { statCells, type KickRow, type PassingRow, type PuntRow, type TackleRow, type UsageRow } from './depthChart';

export type SlotGroup = 'QB' | 'RB' | 'WR' | 'TE' | 'DL' | 'LB' | 'DB' | 'K' | 'P';
export interface SlotSpec { group: SlotGroup; title: string; count: number; /** the number the leaders are listed by */ by: string }
export const SLOTS: SlotSpec[] = [
    { group: 'QB', title: 'Quarterback', count: 1, by: 'passing yards' }, { group: 'RB', title: 'Running back', count: 2, by: 'rushing yards' },
    { group: 'WR', title: 'Wide receiver', count: 3, by: 'receiving yards' }, { group: 'TE', title: 'Tight end', count: 1, by: 'receiving yards' },
    { group: 'DL', title: 'Defensive line', count: 4, by: 'tackles' }, { group: 'LB', title: 'Linebacker', count: 3, by: 'tackles' }, { group: 'DB', title: 'Defensive back', count: 4, by: 'tackles' },
    { group: 'K', title: 'Kicker', count: 1, by: 'field goals made' }, { group: 'P', title: 'Punter', count: 1, by: 'yards a punt' },
];
/** Tackles are complete enough to compare from here (utils/depthChart.ts's own note). */
export const DEFENSE_FROM = 2023;
export const DEFENSE: SlotGroup[] = ['DL', 'LB', 'DB'];
/** A punter's average needs this many punts behind it. */
export const MIN_PUNTS = 30;

export interface Candidate { /** the player, and for the all-time roster his season */ key: string; name: string; team: { id: string; name: string }; season: number; line: string }
export interface LineupRow {
    id: number | string; name: string | null; group: string | null; season: number; teamId: number | string; team: string;
    usage?: UsageRow & { rush_yards?: number | null; receiving_yards?: number | null; touchdowns?: number | null }; passing?: PassingRow; tackles?: TackleRow; kicking?: KickRow; punting?: PuntRow;
}

const n = (v: number) => Math.round(v).toLocaleString('en-US');
/** What a player is listed by, and the line beside his name; null when he has nothing to list. */
function lineOf(group: SlotGroup, r: LineupRow): { value: number; line: string } | null {
    if (group === 'QB') {
        const y = r.passing?.yards;
        return y ? { value: y, line: `${n(y)} yards, ${r.passing!.passing_td ?? 0} TD, ${r.passing!.pass_int ?? 0} INT` } : null;
    }
    if (group === 'RB' || group === 'WR' || group === 'TE') {
        const y = group === 'RB' ? r.usage?.rush_yards : r.usage?.receiving_yards;
        return y ? { value: y, line: `${n(y)} ${group === 'RB' ? 'rushing' : 'receiving'} yards, ${r.usage!.touchdowns ?? 0} TD` } : null;
    }
    if (group === 'K') {
        const made = r.kicking?.fg_made;
        return made ? { value: made, line: `${made}-${r.kicking!.fg_attempts} FG, long ${r.kicking!.fg_long ?? '-'}` } : null;
    }
    if (group === 'P') {
        const { punts, punt_avg: avg } = r.punting ?? {};
        return punts && avg && punts >= MIN_PUNTS ? { value: avg, line: `${avg.toFixed(1)} yards on ${punts} punts` } : null;
    }
    const tackles = Number(statCells(group, r).tackles ?? 0);
    return tackles ? { value: tackles, line: `${n(tackles)} tackles` } : null;
}

/** Each position's leaders, best first. */
export function candidates(rows: readonly LineupRow[], groups: readonly SlotGroup[], limit: number, bySeason: boolean): Record<string, Candidate[]> {
    return Object.fromEntries(groups.map((group) => [group, rows.flatMap((r) => {
        // ids below zero are team rows
        const hit = r.group === group && Number(r.id) > 0 && r.name ? lineOf(group, r) : null;
        return hit ? [{ value: hit.value, c: { key: bySeason ? `${r.id}.${r.season}` : String(r.id), name: r.name!, team: { id: String(r.teamId), name: r.team }, season: r.season, line: hit.line } }] : [];
    }).sort((a, b) => b.value - a.value || a.c.name.localeCompare(b.c.name)).filter((x, i, all) => all.findIndex((y) => y.c.key === x.c.key) === i).slice(0, limit).map((x) => x.c)]));
}

export type Lineup = (string | null)[];
export interface Spot { index: number; spec: SlotSpec; /** "Running back 2" */ label: string }
export const spots = (groups: readonly SlotGroup[]): Spot[] => SLOTS.filter((s) => groups.includes(s.group))
    .flatMap((spec) => Array.from({ length: spec.count }, (_, i) => ({ spec, label: spec.count > 1 ? `${spec.title} ${i + 1}` : spec.title }))).map((s, index) => ({ ...s, index }));

/** The lineup with `key` in a spot. A player already in another spot trades places with whoever was in this one; for one team's seasons, a player counts once whatever the year. */
export function place(lineup: Lineup, index: number, key: string | null): Lineup {
    const next = [...lineup];
    const player = key?.split('.')[0];
    const other = key === null ? -1 : next.findIndex((k, i) => i !== index && k !== null && k.split('.')[0] === player);
    if (other >= 0) next[other] = next[index];
    next[index] = key;
    return next;
}
/** The leaders in order for every open spot. */
export function fill(lineup: Lineup, list: readonly Spot[], options: Record<string, Candidate[]>): Lineup {
    const next = [...lineup];
    const used = new Set(next.flatMap((k) => (k ? [k.split('.')[0]] : [])));
    for (const s of list) {
        if (next[s.index]) continue;
        const free = options[s.spec.group].find((c) => !used.has(c.key.split('.')[0]));
        if (!free) continue;
        next[s.index] = free.key;
        used.add(free.key.split('.')[0]);
    }
    return next;
}
export const encodeLineup = (lineup: Lineup): string => lineup.map((k) => k ?? '').join('-');
/** A link's lineup: a player who is not on his position's list, or is there twice, leaves the spot open. */
export function decodeLineup(text: string | null, list: readonly Spot[], options: Record<string, Candidate[]>): Lineup {
    const parts = (text ?? '').split('-');
    if (parts.length !== list.length) return list.map(() => null);
    const used = new Set<string>();
    return list.map((s, i) => {
        const key = parts[i], player = key.split('.')[0];
        if (!key || used.has(player) || !options[s.spec.group].some((c) => c.key === key)) return null;
        used.add(player);
        return key;
    });
}
