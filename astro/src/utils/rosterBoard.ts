/**
 * The Roster Make-up board (/rosters, 'cfb-roster-board'): each FBS team's recruiting talent, share of last season's production
 * that came back, and moves through the portal, one season at a time. The values are the producer's (cfb.team_talent,
 * cfb.returning_production, cfb.team_portal, which hold FCS teams too); the ranks are counted here among that season's FBS teams.
 */
import { retrieveAllTeams, type TeamIndex } from './teams';

export interface TalentRow { team_id: number; talent_composite: number | null; blue_chip_ratio: number | null }
export interface ReturningRow { team_id: number; off_returning: number | null; def_returning: number | null; overall_returning: number | null }
export interface PortalRow { team_id: number; transfers_in_n: number | null; transfers_out_n: number | null; portal_share: number | null }

export const ROSTER_FIRST_SEASON = 2004;
/** Rosters carry the ids that show a player on another team the year before from here on. */
export const ROSTER_PORTAL_FIRST_SEASON = 2015;

/** What a season's returning production leaves out (the producer's def_basis: none, then play-by-play, then the box score); null when nothing. */
export function returningNote(season: number): string | null {
    if (season === ROSTER_FIRST_SEASON) return 'Returning production is offense only in 2004.';
    return season < 2015 ? 'Before 2015 the defensive share counts sacks, tackles for loss and passes defended, not every tackle.' : null;
}

export interface RosterColumn {
    key: RosterMetric;
    label: string;
    hover: string;
    format: 'count' | 'percent' | 'rating';
    /** more is better, so the cell is shaded by its rank; a count of moves has no good end */
    shaded: boolean;
}
export type RosterMetric = 'talent' | 'blueChip' | 'returning' | 'offReturning' | 'defReturning' | 'transfersIn' | 'transfersOut' | 'transferShare';
export const ROSTER_COLUMNS: readonly RosterColumn[] = [
    { key: 'talent', label: 'Talent', hover: 'The last four recruiting classes, weighted by stars', format: 'rating', shaded: true },
    { key: 'blueChip', label: 'Blue-Chip %', hover: 'Share of those recruits rated four or five stars', format: 'percent', shaded: true },
    { key: 'returning', label: 'Returning %', hover: "Share of last season's production by players still on the roster", format: 'percent', shaded: true },
    { key: 'offReturning', label: 'Off Returning %', hover: "Share of last season's passing, rushing and receiving yards", format: 'percent', shaded: true },
    { key: 'defReturning', label: 'Def Returning %', hover: "Share of last season's tackles, sacks, tackles for loss and passes defended", format: 'percent', shaded: true },
    { key: 'transfersIn', label: 'Transfers In', hover: 'Players on another Division I roster the season before', format: 'count', shaded: false },
    { key: 'transfersOut', label: 'Transfers Out', hover: "Last season's players now on another Division I roster", format: 'count', shaded: false },
    { key: 'transferShare', label: 'Transfer %', hover: 'Share of the roster that transferred in this season', format: 'percent', shaded: false },
];
const PORTAL_METRICS: readonly RosterMetric[] = ['transfersIn', 'transfersOut', 'transferShare'];
/** The columns a season has: transfer counts start later than the rest, and are Plus once it launched (`portal` false leaves them out). */
export const rosterColumns = (season: number, portal = true): RosterColumn[] =>
    ROSTER_COLUMNS.filter((c) => (portal && season >= ROSTER_PORTAL_FIRST_SEASON) || !PORTAL_METRICS.includes(c.key));

export type RosterTeam = { id: number; name: string } & Record<RosterMetric, number | null>;
/** A team for a reader without Plus: no transfer counts, so none reaches the page. */
export const withoutPortal = (t: RosterTeam): RosterTeam => ({ ...t, transfersIn: null, transfersOut: null, transferShare: null });

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Every FBS team of `season`, a value it has no row for null. */
export function rosterTeams(season: number, talent: readonly TalentRow[], returning: readonly ReturningRow[], portal: readonly PortalRow[], teams: readonly TeamIndex[] = retrieveAllTeams('cfb')): RosterTeam[] {
    const by = <T extends { team_id: number }>(rows: readonly T[]) => new Map(rows.map((r) => [Number(r.team_id), r]));
    const t = by(talent), r = by(returning), p = by(portal);
    return teams.filter((team) => team.seasons.includes(season)).map(({ team_id: id, name }) => ({
        id, name,
        talent: num(t.get(id)?.talent_composite), blueChip: num(t.get(id)?.blue_chip_ratio),
        returning: num(r.get(id)?.overall_returning), offReturning: num(r.get(id)?.off_returning), defReturning: num(r.get(id)?.def_returning),
        transfersIn: num(p.get(id)?.transfers_in_n), transfersOut: num(p.get(id)?.transfers_out_n), transferShare: num(p.get(id)?.portal_share),
    }));
}

/** 1 + the teams with more, among the teams that have the value; null without one. */
export function rosterRank(teams: readonly RosterTeam[], key: RosterMetric, value: number | null): number | null {
    return value === null ? null : 1 + teams.filter((t) => t[key] !== null && t[key]! > value).length;
}
export const rosterCount = (teams: readonly RosterTeam[], key: RosterMetric): number => teams.filter((t) => t[key] !== null).length;

export const rosterSort = (raw: string | null, season: number, portal = true): RosterMetric => rosterColumns(season, portal).find((c) => c.key === raw)?.key ?? 'talent';
/** By one column, a team without the value last either way, ties by name. */
export function sortRosterTeams(teams: readonly RosterTeam[], key: RosterMetric, ascending: boolean): RosterTeam[] {
    return teams.toSorted((a, b) => {
        if (a[key] === null || b[key] === null) return Number(a[key] === null) - Number(b[key] === null) || a.name.localeCompare(b.name);
        return (ascending ? a[key]! - b[key]! : b[key]! - a[key]!) || a.name.localeCompare(b.name);
    });
}
