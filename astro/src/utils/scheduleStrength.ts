/**
 * How hard each FBS team's schedule has been and what is left of it (/schedule-strength, 'cfb-schedule-strength'): the average of its FBS
 * opponents' ratings after the newest rated week, overall and by side of the ball, and what those opponents have done against everyone else.
 */
import { regularGames } from './bowlEligibility';
import type { WinScheduleRow } from './winForecast';

export const STRENGTH_FIRST_SEASON = 2004;
export interface StrengthRatingRow { team_id: number | string; through_week: number; adj_net: number | null; adj_off_epa: number | null; adj_def_epa: number | null }
export interface StrengthTeamRow { team_id: number | string; pos_team: string | null; conference: string | null }

export const STRENGTH_SORTS = ['played', 'left', 'offense', 'defense', 'record'] as const;
export type StrengthSort = typeof STRENGTH_SORTS[number];
/** An average over a team's FBS opponents, and its place among the teams that have one: 1 is the hardest. */
export interface Strength { value: number; rank: number }
export interface StrengthTeam {
    id: string; name: string; conference: string | null;
    /** FBS opponents met and still to come, and the FCS games outside the averages */
    games: number; gamesLeft: number; fcs: number;
    played: Strength | null; left: Strength | null;
    /** the defenses the offense has faced, and the offenses the defense has */
    offense: Strength | null; defense: Strength | null;
    /** the FBS opponents' wins and losses in their games against other teams */
    record: (Strength & { wins: number; losses: number }) | null;
}
export interface StrengthBoard { week: number; over: boolean; teams: StrengthTeam[] }

export function scheduleStrength(rows: readonly WinScheduleRow[], ratings: readonly StrengthRatingRow[], names: readonly StrengthTeamRow[], now: number): StrengthBoard | null {
    const rated = ratings.filter((r) => r.adj_net !== null && r.adj_off_epa !== null && r.adj_def_epa !== null);
    if (!rated.length) return null;
    const week = Math.max(...rated.map((r) => Number(r.through_week)));
    const at = new Map(rated.filter((r) => Number(r.through_week) === week).map((r) => [String(r.team_id), { net: Number(r.adj_net), off: Number(r.adj_off_epa), def: Number(r.adj_def_epa) }]));
    const games = regularGames(rows, now);
    const mine = new Map<string, { opponent: string; done: boolean; won: boolean }[]>();
    for (const g of games) for (const home of [true, false]) {
        const [id, opponent] = home ? [String(g.home_id), String(g.away_id)] : [String(g.away_id), String(g.home_id)];
        if (!mine.has(id)) mine.set(id, []);
        mine.get(id)!.push({ opponent, done: g.completed === true, won: (Number(g.home_points) > Number(g.away_points)) === home });
    }
    const mean = (list: readonly number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
    const lines = names.filter((t) => at.has(String(t.team_id)) && mine.has(String(t.team_id))).map((t) => {
        const id = String(t.team_id), all = mine.get(id)!, fbs = all.filter((g) => at.has(g.opponent));
        const met = fbs.filter((g) => g.done), left = fbs.filter((g) => !g.done);
        const others = met.flatMap((g) => (mine.get(g.opponent) ?? []).filter((o) => o.done && o.opponent !== id));
        const wins = others.filter((o) => o.won).length;
        return {
            id, name: t.pos_team ?? id, conference: t.conference, games: met.length, gamesLeft: left.length, fcs: all.length - fbs.length, wins, losses: others.length - wins,
            value: {
                played: mean(met.map((g) => at.get(g.opponent)!.net)), left: mean(left.map((g) => at.get(g.opponent)!.net)),
                // EPA allowed: the lower, the better the defense
                offense: mean(met.map((g) => at.get(g.opponent)!.def)), defense: mean(met.map((g) => at.get(g.opponent)!.off)),
                record: others.length ? wins / others.length : null,
            },
        };
    });
    if (!lines.length) return null;
    const place = (key: StrengthSort) => {
        const sign = key === 'offense' ? -1 : 1, values = lines.map((l) => l.value[key]).filter((v) => v !== null);
        // schedules that share every opponent differ only in the last bits of a sum
        return (v: number | null): Strength | null => (v === null ? null : { value: v, rank: 1 + values.filter((o) => (o - v) * sign > 1e-9).length });
    };
    const [played, left, offense, defense, record] = STRENGTH_SORTS.map(place);
    return {
        week, over: games.every((g) => g.completed),
        teams: lines.map(({ value, wins, losses, ...l }): StrengthTeam => ({
            ...l, played: played(value.played), left: left(value.left), offense: offense(value.offense), defense: defense(value.defense),
            record: value.record === null ? null : { ...record(value.record)!, wins, losses },
        })),
    };
}
export function sortStrength(teams: readonly StrengthTeam[], sort: StrengthSort, ascending: boolean): StrengthTeam[] {
    const at = (t: StrengthTeam) => t[sort]?.rank;
    return [...teams].sort((a, b) => {
        const [x, y] = [at(a), at(b)];
        if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
        return (ascending ? y - x : x - y) || a.name.localeCompare(b.name);
    });
}
