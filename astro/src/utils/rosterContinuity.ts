/**
 * How much of each FBS team came back, and what that has been worth (/continuity, 'cfb-roster-continuity'): the shares of last season's
 * offensive and defensive production still on the roster and the share of the roster that came as transfers, each against the season's
 * average team, weighed as python/tools/fit_roster_continuity.py fitted them (static/roster-continuity-model.json).
 */
import MODEL from '../static/roster-continuity-model.json';
import { SDV_RATINGS_PREDICTION_CONFIG } from '../resources/sdv/predictions';

/** cfb.team_portal's first season. */
export const CONTINUITY_FIRST_SEASON = 2015;
export const CONTINUITY_RECORD = { from: MODEL.seasons[0], through: MODEL.seasons[1], count: MODEL.seasons[1] - MODEL.seasons[0] + 1, ...MODEL.record };
/** Net EPA per play to points a game, by the site's pregame model. */
export const POINTS = SDV_RATINGS_PREDICTION_CONFIG.cfb!.net_points_scale;

type Id = number | string;
export interface ContinuityTeamRow { season: number; team_id: Id; pos_team: string | null; conference: string | null; net_adj_epa: number | null }
export interface ContinuityReturningRow { season: number; team_id: Id; off_returning: number | null; def_returning: number | null }
export interface ContinuityPortalRow { season: number; team_id: Id; portal_share: number | null }

export const CONTINUITY_SORTS = ['score', 'offense', 'defense', 'transfers', 'change'] as const;
export type ContinuitySort = typeof CONTINUITY_SORTS[number];
export interface ContinuityTeam {
    season: number; id: string; name: string; conference: string | null;
    /** shares, 0 to 1 */
    offense: number; defense: number; transfers: number;
    /** points a game, against the season's average team */
    worth: number;
    /** 1 the most settled; `score` is that place from 100 down to 1 */
    rank: number; of: number; score: number;
    /** opponent-adjusted net EPA per play, less the season before's; null for a team new to the FBS or before it has a rating */
    change: number | null;
}
export interface ContinuityTables { teams: readonly ContinuityTeamRow[]; returning: readonly ContinuityReturningRow[]; portal: readonly ContinuityPortalRow[] }

const mean = (list: readonly number[]) => list.reduce((a, b) => a + b, 0) / list.length;

/** One season's FBS teams, the most settled first; empty when the season has no roster numbers. */
export function continuity(season: number, tables: ContinuityTables): ContinuityTeam[] {
    const of = <R extends { season: number; team_id: Id }>(rows: readonly R[], year = season) => new Map(rows.filter((r) => Number(r.season) === year).map((r) => [String(r.team_id), r]));
    const [teams, before, returning, portal] = [of(tables.teams), of(tables.teams, season - 1), of(tables.returning), of(tables.portal)];
    // each average is over every FBS team with that number, as the fit took it
    const values = {
        offense: new Map<string, number>(), defense: new Map<string, number>(), transfers: new Map<string, number>(),
    };
    for (const id of teams.keys()) {
        const [r, p] = [returning.get(id), portal.get(id)];
        if (r?.off_returning != null) values.offense.set(id, Number(r.off_returning));
        if (r?.def_returning != null) values.defense.set(id, Number(r.def_returning));
        if (p?.portal_share != null) values.transfers.set(id, Number(p.portal_share));
    }
    const typical = { offense: mean([...values.offense.values()]), defense: mean([...values.defense.values()]), transfers: mean([...values.transfers.values()]) };
    const rows = [...teams.values()].flatMap((t) => {
        const id = String(t.team_id), offense = values.offense.get(id), defense = values.defense.get(id), transfers = values.transfers.get(id);
        if (offense === undefined || defense === undefined || transfers === undefined) return [];
        const was = before.get(id)?.net_adj_epa ?? null;
        return [{
            season, id, name: t.pos_team ?? id, conference: t.conference, offense, defense, transfers,
            worth: POINTS * (MODEL.weights.off * (offense - typical.offense) + MODEL.weights.def * (defense - typical.defense) + MODEL.weights.portal * (transfers - typical.transfers)),
            change: t.net_adj_epa === null || was === null ? null : Number(t.net_adj_epa) - Number(was),
        }];
    });
    const worths = rows.map((r) => r.worth);
    return rows.map((r) => {
        const rank = 1 + worths.filter((w) => w > r.worth).length;
        return { ...r, rank, of: rows.length, score: rows.length > 1 ? Math.round(1 + (99 * (rows.length - rank)) / (rows.length - 1)) : 100 };
    }).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
}

export function sortContinuity(teams: readonly ContinuityTeam[], sort: ContinuitySort, ascending: boolean): ContinuityTeam[] {
    const at = (t: ContinuityTeam) => (sort === 'score' ? t.worth : t[sort]);
    return [...teams].sort((a, b) => {
        const [x, y] = [at(a), at(b)];
        if (x === null || y === null) return Number(x === null) - Number(y === null);
        return (ascending ? x - y : y - x) || a.rank - b.rank;
    });
}
