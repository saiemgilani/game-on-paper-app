/**
 * The pure steps of /nfl/playoff-picture (GoP N15): which season is current, the playoff format, the AFC / NFC tables
 * cut at the bye, division-winner and wild-card lines, the divisions and the wild-card round if the season ended on the
 * snapshot day. Nothing here computes a rank or a probability: the seeds and division ranks are sdv-py
 * nfl_season_standings', the odds nfl_simulations' (resources/nflPlayoffPicture.ts). The snapshot pick is the college
 * page's (utils/bracketology.ts pickSnapshot).
 */
import type { NflSimRow, NflStandingRow } from '../resources/nflPlayoffPicture';

/** The first season the page offers: the seven-seed format's first (sdv-db builds 2002 on; a season with no snapshot says so). */
export const NFL_SNAPSHOT_FIRST_SEASON = 2020;
// ponytail: the pre-2020 format (six seeds, two byes) below is unreachable while the page starts at 2020; it is kept,
// and unit-tested, for when sdv-db's 2002-2019 snapshots are built and this moves back.

/** The NFL season a day belongs to: the calendar year from March, the year before in January and February (sdv-db nfl_season.live_season). */
export function nflSeasonOf(day: Date): number {
    return day.getUTCFullYear() - (day.getUTCMonth() < 2 ? 1 : 0);
}

/** Playoff seeds and first-round byes per conference, as the producer applies them: 7 and 1 from 2020, 6 and 2 before. */
export function nflFormat(season: number): { seeds: number; byes: number } {
    return season >= 2020 ? { seeds: 7, byes: 1 } : { seeds: 6, byes: 2 };
}

/** A team on the snapshot day: the sim's row and the official standings row (null when that day has no standings). */
export interface NflTeam { sim: NflSimRow; standing: NflStandingRow | null }

export interface NflTable { name: string; rows: NflTeam[] }

/** The sim rows joined to their standings rows by the ESPN team id (Int64 in both producer frames). */
export function joinNflTeams(sims: NflSimRow[], standings: NflStandingRow[]): NflTeam[] {
    const byId = new Map(standings.map((s) => [Number(s.team_id), s]));
    return sims.map((sim) => ({ sim, standing: byId.get(Number(sim.team_id)) ?? null }));
}

/** Official seed first; a team with no standings row by its mean simulated seed, after the seeded ones. */
const bySeed = (a: NflTeam, b: NflTeam) =>
    (a.standing?.seed ?? Infinity) - (b.standing?.seed ?? Infinity) || (a.sim.mean_seed ?? Infinity) - (b.sim.mean_seed ?? Infinity);

/** One table per conference, AFC before NFC, each in seed order. */
export function nflConferenceTables(teams: NflTeam[]): NflTable[] {
    return [...new Set(teams.map((t) => t.sim.conference))].sort().map((name) => ({ name, rows: teams.filter((t) => t.sim.conference === name).sort(bySeed) }));
}

/** The eight divisions (AFC East .. NFC West), each by the official division rank. */
export function nflDivisionTables(teams: NflTeam[]): NflTable[] {
    return [...new Set(teams.map((t) => t.sim.division))].sort().map((name) => ({
        name,
        rows: teams.filter((t) => t.sim.division === name).sort((a, b) => (a.standing?.division_rank ?? Infinity) - (b.standing?.division_rank ?? Infinity) || bySeed(a, b)),
    }));
}

export interface NflSeedGroup { key: 'bye' | 'division' | 'wild_card' | 'out' | 'all'; label: string | null; rows: NflTeam[] }

/**
 * A conference table cut by official seed: the bye, the other division winners (seeds through 4), the wild cards and
 * the rest. A day without standings (any row unseeded) is one unlabelled group in mean-seed order. Empty groups drop.
 */
export function nflSeedGroups(season: number, rows: NflTeam[]): NflSeedGroup[] {
    if (rows.some((r) => r.standing?.seed == null)) {
        return [{ key: 'all', label: null, rows: [...rows].sort((a, b) => (a.sim.mean_seed ?? Infinity) - (b.sim.mean_seed ?? Infinity)) }];
    }
    const { seeds, byes } = nflFormat(season);
    const seed = (r: NflTeam) => r.standing!.seed;
    const span = (a: number, b: number) => (a === b ? `${a}` : `${a}-${b}`);
    return ([
        { key: 'bye', label: `First-round bye (${span(1, byes)})`, rows: rows.filter((r) => seed(r) <= byes) },
        { key: 'division', label: `Division leaders (${span(byes + 1, 4)})`, rows: rows.filter((r) => seed(r) > byes && seed(r) <= 4) },
        { key: 'wild_card', label: `Wild cards (${span(5, seeds)})`, rows: rows.filter((r) => seed(r) > 4 && seed(r) <= seeds) },
        { key: 'out', label: 'Outside the field', rows: rows.filter((r) => seed(r) > seeds) },
    ] satisfies NflSeedGroup[]).filter((g) => g.rows.length > 0);
}

/** A bracket line: a seeded team, or a bye. */
export type NflBracketUnit<T> = { seed: number; team: T } | { label: string };

/**
 * The wild-card round if the season ended on the snapshot day, from the official seeds: each bye, then the lowest seed
 * at home against the highest (4 v 5, 3 v 6, 2 v 7 from 2020). The NFL reseeds after it, so no later round is drawn.
 * null when the day's standings do not seat every playoff seed exactly once.
 */
export function nflWildCardRound(season: number, rows: NflTeam[]): { name: string; games: [NflBracketUnit<NflTeam>, NflBracketUnit<NflTeam>][] } | null {
    const { seeds, byes } = nflFormat(season);
    const at = new Map<number, NflTeam>();
    for (let s = 1; s <= seeds; s++) {
        const hit = rows.filter((r) => r.standing?.seed === s);
        if (hit.length !== 1) return null;
        at.set(s, hit[0]);
    }
    const team = (s: number): NflBracketUnit<NflTeam> => ({ seed: s, team: at.get(s)! });
    const bye: NflBracketUnit<NflTeam> = { label: 'Bye' };
    const games: [NflBracketUnit<NflTeam>, NflBracketUnit<NflTeam>][] = [];
    for (let s = 1; s <= byes; s++) games.push([team(s), bye]);
    // the home seeds byes+1 .. byes+k against seeds .. seeds-k+1, the 4 v 5 game first
    const home = Array.from({ length: (seeds - byes) / 2 }, (_, i) => byes + 1 + i).reverse();
    for (const h of home) games.push([team(h), team(seeds + byes + 1 - h)]);
    return { name: 'Wild Card', games };
}

/** W-L, with the ties when there are any (W-L-T). */
export const nflRecord = (w: number | null | undefined, l: number | null | undefined, t: number | null | undefined): string =>
    w == null || l == null ? '—' : t ? `${w}-${l}-${t}` : `${w}-${l}`;
