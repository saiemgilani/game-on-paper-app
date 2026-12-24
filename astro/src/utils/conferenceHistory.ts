/**
 * FBS conference membership by season (/conferences/history, 'cfb-conference-history'): who was in a conference and when, every change since
 * 2004, and how teams rated before and after one. Every row is cfb.team_summaries' own conference and national rank.
 */
import { conferenceLine } from './conferenceLadder';

export interface MemberRow { season: number; team_id: number | string; pos_team: string; conference: string | null; net_adj_epa_rank: number | null }

const INDEPENDENTS = 'FBS Independents';
/** The Big East's football league carried on as the American in 2013, so its members that stayed did not move. */
const CARRIED_ON: Record<string, string> = { 'Big East': 'American Athletic' };
/**
 * Five rows of the table have another team's conference (checked 2026-12-24 against the schedule's own home and away conferences, every team
 * season 2004 to 2026): Florida State and LSU in 2022, and North Carolina, South Carolina and Navy in 2023. Harmless once the table is right.
 */
const CORRECTED: Record<string, string> = {
    '2022:52': 'ACC', '2022:99': 'SEC', '2023:153': 'ACC', '2023:2579': 'SEC', '2023:2426': 'American Athletic',
};
/** Seasons on each side of a move that its ranks are averaged over. */
export const SPAN = 3;
/** Teams that sat 2020 out are missing from its rows and did not leave. */
const SAT_OUT = 2020;

export interface Move { season: number; id: string; name: string; /** null: new to the FBS */ from: string | null; /** null: left the FBS */ to: string | null; /** average national rank in the SPAN seasons before and after; null without all of them */ before: number | null; after: number | null }
export interface Member { id: string; name: string; /** first and last season of each stay */ stays: [number, number][]; seasons: number }
export interface ConferenceHistory {
    first: number; last: number;
    conferences: string[];
    members: Map<string, Member[]>;
    /** members by season */
    sizes: Map<string, Map<number, number>>;
    /** newest first */
    moves: Move[];
}

export function conferenceHistory(rows: readonly MemberRow[]): ConferenceHistory | null {
    const seasons = [...new Set(rows.map((r) => Number(r.season)))].sort((a, b) => a - b);
    if (seasons.length < 2) return null;
    const [first, last] = [seasons[0], seasons.at(-1)!];
    const teams = new Map<string, Map<number, MemberRow & { line: string }>>();
    for (const r of rows) {
        const id = String(r.team_id);
        teams.set(id, (teams.get(id) ?? new Map()).set(Number(r.season), { ...r, line: conferenceLine(CORRECTED[`${r.season}:${id}`] ?? r.conference ?? INDEPENDENTS) }));
    }
    const members = new Map<string, Member[]>();
    const sizes = new Map<string, Map<number, number>>();
    const moves: Move[] = [];
    for (const [id, by] of teams) {
        const name = by.get(Math.max(...by.keys()))!.pos_team;
        const stays = new Map<string, [number, number][]>();
        // the team's seasons in order, with 2020 passed over when it sat it out
        const mine = seasons.filter((s) => by.has(s) || !(s === SAT_OUT && by.has(s - 1) && by.has(s + 1)));
        mine.forEach((s, i) => {
            const line = by.get(s)?.line ?? null, before = i ? by.get(mine[i - 1])?.line ?? null : null;
            if (line) {
                const list = stays.get(line) ?? [];
                if (list.length && line === before) list.at(-1)![1] = s; else list.push([s, s]);
                stays.set(line, list);
                const size = sizes.get(line) ?? new Map<number, number>();
                sizes.set(line, size.set(s, (size.get(s) ?? 0) + 1));
            }
            if (!i || line === before || (before && CARRIED_ON[before] === line)) return;
            const mean = (from: number) => {
                const ranks = Array.from({ length: SPAN }, (_, k) => by.get(from + k)?.net_adj_epa_rank ?? null);
                return ranks.every((r) => r !== null) ? ranks.reduce((a, b) => a + b!, 0)! / SPAN : null;
            };
            moves.push({ season: s, id, name, from: before, to: line, before: before && line ? mean(s - SPAN) : null, after: before && line ? mean(s) : null });
        });
        for (const [line, list] of stays) members.set(line, [...(members.get(line) ?? []), { id, name, stays: list, seasons: list.reduce((n, [a, b]) => n + mine.filter((s) => s >= a && s <= b).length, 0) }]);
    }
    for (const list of members.values()) list.sort((a, b) => b.stays.at(-1)![1] - a.stays.at(-1)![1] || a.stays[0][0] - b.stays[0][0] || a.name.localeCompare(b.name));
    moves.sort((a, b) => b.season - a.season || (a.to ?? '').localeCompare(b.to ?? '') || a.name.localeCompare(b.name));
    return { first, last, members, sizes, moves, conferences: [...members.keys()].sort((a, b) => Number(a === INDEPENDENTS) - Number(b === INDEPENDENTS) || a.localeCompare(b)) };
}

export const stayText = (stays: readonly [number, number][], last: number): string =>
    stays.map(([a, b]) => (b === last ? `${a} on` : a === b ? `${a}` : `${a} to ${b}`)).join(', ');
/** The joiners' average rank before and after, over the moves into a conference with both. */
export function joinerRanks(moves: readonly Move[], conference: string): { teams: number; before: number; after: number } | null {
    const both = moves.filter((m) => m.to === conference && m.before !== null && m.after !== null);
    const mean = (k: 'before' | 'after') => both.reduce((s, m) => s + m[k]!, 0) / both.length;
    return both.length ? { teams: both.length, before: mean('before'), after: mean('after') } : null;
}
