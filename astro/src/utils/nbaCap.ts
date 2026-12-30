// The NBA team cap sheet ('nba-team-cap-sheet', ACC-0375): the gop_team_cap.json contract, the admin-only strip and
// the page's formatting. The file is private: resources/nbaCap.ts reads it server-side, the route renders one team.

import { franchiseOf, teamByEspnId } from '../nba/data/teams';

export type CapStatus = 'under_cap' | 'under_minimum' | 'over_cap' | 'over_tax' | 'over_first_apron' | 'over_second_apron';

interface CapLines {
    salary_cap: number; minimum_team_salary: number; tax_level: number; first_apron: number | null; second_apron: number | null;
}
export interface CapSeason {
    season: number; under_contract: number | null; team_salary: number | null; cap_space: number | null; tax_space: number | null;
    first_apron_space: number | null; second_apron_space: number | null; minimum_team_salary_gap: number | null;
    tax_payment_est: number | null; is_repeater_est: boolean | null; status: CapStatus | null;
    /** Current season only (null after it): ESPN has no current contract for some players, so team_salary is a known-only lower bound. */
    rostered?: number | null; players_without_salary?: number | null;
}
export interface CapPlayer {
    espn_athlete_id: number; name: string; position?: string | null; age?: number | null; years_of_service?: number | null;
    years_with_team?: number; salary_by_season?: { season: number; amount: number | null; under_contract: boolean }[];
    flags?: { trade_restricted: boolean | null; poison_pill: boolean | null; base_year_comp: boolean | null; minimum_salary_exception: boolean | null; no_contract_on_file: boolean };
    trade_kicker_pct?: number | null; trade_kicker_value?: number | null; outgoing_trade_value?: number | null; incoming_trade_value?: number | null;
    depth_position?: 'PG' | 'SG' | 'SF' | 'PF' | 'C' | null;
}
export interface CapPick { draft_year: number; round: number; from: string; to: string; protection: string | null; swap_with: string[]; reviewed: boolean }
interface CapTeam {
    espn_team_id: number; abbr: string; name: string; color?: string; logo?: string;
    by_season?: CapSeason[]; players?: CapPlayer[]; picks?: CapPick[];
}
export interface CapFile {
    as_of_date: string; season: number; seasons: number[]; cap_lines?: CapLines; cap_rules_verified: boolean; private: true;
    field_sources: Record<string, string>; admin_only_fields: string[]; teams: CapTeam[];
}
/** What the page renders: one team, with the file's season frame and cap lines beside it. */
export interface CapSheet { as_of_date: string; season: number; seasons: number[]; cap_lines?: CapLines; cap_rules_verified: boolean; team: CapTeam }

/** /nba/team/<id>/cap, the page the flag gates in middleware. */
export const isNbaTeamCapPath = (path: string): boolean => /^\/nba\/team\/\d+\/cap\/?$/.test(path);

/**
 * A dotted name in admin_only_fields (the file's field_sources keys) -> the fields it covers, as paths into CapSheet
 * (an array is walked element by element). A name not listed here is read as its own path (`players.age`), and one that
 * matches nothing in the file makes the read fail closed (unknownAdminFields).
 */
export const ADMIN_FIELD_PATHS: Record<string, string[]> = {
    team_salary: ['team.by_season.team_salary', 'team.by_season.cap_space', 'team.by_season.tax_space', 'team.by_season.first_apron_space',
        'team.by_season.second_apron_space', 'team.by_season.minimum_team_salary_gap', 'team.by_season.tax_payment_est', 'team.by_season.is_repeater_est',
        // the status chip is read off the payroll, so it goes with it
        'team.by_season.status'],
    cap_lines: ['cap_lines'],
    'players.salary_by_season': ['team.players.salary_by_season'],
    'players.flags': ['team.players.flags'],
    'players.trade_kicker': ['team.players.trade_kicker_pct', 'team.players.trade_kicker_value'],
    'players.trade_value': ['team.players.outgoing_trade_value', 'team.players.incoming_trade_value'],
    'players.bio': ['team.players.position', 'team.players.age', 'team.players.years_of_service', 'team.players.years_with_team'],
    depth: ['team.players.depth_position'],
    picks: ['team.picks'],
};

/** The CapSheet paths one admin_only_fields name removes. */
const SHEET_KEYS = new Set(['as_of_date', 'season', 'seasons', 'cap_lines', 'cap_rules_verified', 'team']);

export function adminFieldPaths(name: string): string[] {
    if (Object.hasOwn(ADMIN_FIELD_PATHS, name)) return ADMIN_FIELD_PATHS[name];
    // The file nests team fields under teams[]; the sheet holds one team, so anything not top-level lives under `team`.
    const path = name.replace(/^teams\./, '');
    return [SHEET_KEYS.has(path.split('.')[0]) ? path : `team.${path}`];
}

function drop(node: unknown, parts: string[]): void {
    if (Array.isArray(node)) { node.forEach((n) => drop(n, parts)); return; }
    if (!node || typeof node !== 'object') return;
    const [head, ...rest] = parts;
    if (rest.length === 0) delete (node as Record<string, unknown>)[head];
    else drop((node as Record<string, unknown>)[head], rest);
}

function has(node: unknown, parts: string[]): boolean {
    if (Array.isArray(node)) return node.some((n) => has(n, parts));
    if (!node || typeof node !== 'object' || !Object.hasOwn(node, parts[0])) return false;
    return parts.length === 1 || has((node as Record<string, unknown>)[parts[0]], parts.slice(1));
}

/**
 * admin_only_fields names that are neither mapped nor present in any team: a strip that would remove nothing. The route
 * fails closed on any (an admin gets a notice, everyone else the 404), so a new producer field group never leaks.
 */
export function unknownAdminFields(file: CapFile): string[] {
    // every path a name maps to must exist in some team (a mapped group whose fields moved would strip nothing), and
    // none may be the team itself, which the page cannot render without
    return file.admin_only_fields.filter((name) => adminFieldPaths(name).some((path) => path === 'team'
        || !file.teams.some((team) => has({ ...file, team }, path.split('.')))));
}

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const arrOrNone = (v: unknown): boolean => v === undefined || v === null || Array.isArray(v);
const distinct = (xs: unknown[]): boolean => new Set(xs).size === xs.length;

const amountOrNone = (v: unknown) => v == null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
const countOrNone = (v: unknown) => v == null || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0);

/**
 * The shape the page reads, checked before the file is kept: a file that would throw in the render, or one with
 * duplicate teams, players or seasons (the page would show whichever came first), is unavailable instead.
 */
export function isCapFile(v: unknown): v is CapFile {
    if (!isObj(v) || v.private !== true || typeof v.cap_rules_verified !== 'boolean'
        || typeof v.as_of_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.as_of_date)
        || !Number.isFinite(Date.parse(v.as_of_date)) || new Date(v.as_of_date).toISOString().slice(0, 10) !== v.as_of_date
        || !Array.isArray(v.seasons) || !v.seasons.length || !v.seasons.every(Number.isSafeInteger) || !distinct(v.seasons)
        || !v.seasons.includes(v.season)
        || !Array.isArray(v.teams) || !v.teams.length
        || !Array.isArray(v.admin_only_fields) || !v.admin_only_fields.every((f: unknown) => typeof f === 'string')) return false;
    // A team or player may have a shorter horizon than the release.
    // Do not silently lose amounts keyed by an undeclared or mistyped year.
    const years = new Set<number>(v.seasons);
    const validSeasons = (rows: unknown[]): boolean => {
        const seen = new Set<number>();
        for (const row of rows) {
            if (!isObj(row) || !years.has(row.season) || seen.has(row.season)) return false;
            seen.add(row.season);
        }
        return true;
    };
    const teams: any[] = v.teams;
    if (!teams.every((t) => isObj(t) && Number.isSafeInteger(t.espn_team_id) && t.espn_team_id > 0 && typeof t.abbr === 'string' && typeof t.name === 'string'
        && arrOrNone(t.by_season) && arrOrNone(t.players) && arrOrNone(t.picks))) return false;
    if (!distinct(teams.map((t) => t.espn_team_id)) || !distinct(teams.map((t) => t.abbr))) return false;
    return teams.every((t) => {
        const rows: any[] = t.by_season ?? [], players: any[] = t.players ?? [], picks: any[] = t.picks ?? [];
        return validSeasons(rows)
            && rows.every(r => amountOrNone(r.team_salary) && countOrNone(r.under_contract)
                && (r.status == null || (typeof r.status === 'string' && Object.hasOwn(STATUS_LABEL, r.status))))
            && picks.every((k) => isObj(k) && arrOrNone(k.swap_with))
            && distinct(players.map((p) => p?.espn_athlete_id))
            && players.every((p) => isObj(p) && Number.isSafeInteger(p.espn_athlete_id) && p.espn_athlete_id > 0
                && typeof p.name === 'string' && arrOrNone(p.salary_by_season)
                && validSeasons(p.salary_by_season ?? [])
                && (p.salary_by_season ?? []).every((s: Record<string, unknown>) =>
                    amountOrNone(s.amount) && (s.under_contract == null || typeof s.under_contract === 'boolean')));
    });
}

/** A copy of `sheet` without the fields `adminOnly` names: the server-side strip for every viewer but an admin. */
export function stripAdminOnly(sheet: CapSheet, adminOnly: readonly string[]): CapSheet {
    const out = structuredClone(sheet);
    for (const name of adminOnly) for (const path of adminFieldPaths(name)) drop(out, path.split('.'));
    return out;
}

/** The team's sheet from the file, by ESPN team id, then abbreviation; null when the file has no such team. */
export function sheetFor(file: CapFile, espnId: number, abbr: string): CapSheet | null {
    const byId = file.teams.find(t => t.espn_team_id === espnId);
    const byAbbr = file.teams.find(t => t.abbr === abbr);
    if (byId && byAbbr && byId !== byAbbr) return null;
    const team = byId ?? byAbbr;
    // Keep the fallback for an unmapped identifier, but never cross
    // franchises. A partial file may omit the correct team's row entirely.
    if (!team) return null;
    const franchises = [teamByEspnId(espnId)?.team_id, franchiseOf(abbr),
        teamByEspnId(team.espn_team_id)?.team_id, franchiseOf(team.abbr)];
    if (new Set(franchises.filter(id => id !== undefined)).size > 1) return null;
    return { as_of_date: file.as_of_date, season: file.season, seasons: file.seasons, cap_lines: file.cap_lines, cap_rules_verified: file.cap_rules_verified, team };
}

/** "$1,250,000"; a negative amount "($1,250,000)". */
export const fmtMoney = (v: number): string => (v < 0 ? `($${Math.abs(Math.round(v)).toLocaleString('en-US')})` : `$${Math.round(v).toLocaleString('en-US')}`);

/** Over/(under) a line from its space (line minus salary, positive = room): over is positive, under in parentheses. */
export const overUnder = (space: number | null | undefined): number | null => (space === null || space === undefined ? null : -space);

/** "2026-27" for the 2027 season. */
export const capSeasonLabel = (season: number): string => `${season - 1}-${String(season % 100).padStart(2, '0')}`;

/** "Apr 1, 2026" from "2026-04-01" (UTC, so the date never shifts). */
export const fmtAsOf = (iso: string): string => {
    const d = new Date(`${iso}T00:00:00Z`);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
};

export const STATUS_LABEL: Record<CapStatus, string> = {
    under_cap: 'Under cap', under_minimum: 'Under minimum', over_cap: 'Over cap', over_tax: 'Over tax',
    over_first_apron: 'Over 1st apron', over_second_apron: 'Over 2nd apron',
};
/**
 * The site's good-to-bad ramp, green to purple, never red (docs/design-conventions.md §3): room under the cap is the
 * green end; each line crossed steps toward purple. Under the minimum is neither, so it stays neutral gray. The
 * hulk-bg classes (nav-header.css, dark halves in dark-game.css) carry black text, AA on every step in both modes.
 */
export const STATUS_BADGE: Record<CapStatus, string> = {
    under_cap: 'hulk-bg-green', under_minimum: 'bg-secondary', over_cap: 'hulk-bg-level-3', over_tax: 'hulk-bg-level-2',
    over_first_apron: 'hulk-bg-level-1', over_second_apron: 'hulk-bg-purple',
};

export type SalaryCell = { kind: 'amount'; amount: number } | { kind: 'under-contract' } | { kind: 'blank' };
/** A player's cell for one season: the amount; "under contract" when the amount is unknown but he is signed; else blank. */
export function salaryCell(player: CapPlayer, season: number): SalaryCell {
    const s = player.salary_by_season?.find((x) => x.season === season);
    if (!s) return { kind: 'blank' };
    if (s.amount !== null && s.amount !== undefined) return { kind: 'amount', amount: s.amount };
    return s.under_contract ? { kind: 'under-contract' } : { kind: 'blank' };
}

/** A season's team salary cell: the salary; for a season with none, "N under contract"; else blank. */
export function teamSalaryLabel(row: CapSeason | undefined): string {
    if (!row) return '';
    if (row.team_salary !== null && row.team_salary !== undefined) return fmtMoney(row.team_salary);
    return row.under_contract !== null && row.under_contract !== undefined ? `${row.under_contract} under contract` : '';
}

const FLAG_LABELS: [keyof NonNullable<CapPlayer['flags']>, string][] = [
    ['trade_restricted', 'Trade restricted'], ['poison_pill', 'Poison pill'], ['base_year_comp', 'Base year'],
    ['minimum_salary_exception', 'Minimum'], ['no_contract_on_file', 'No contract on file'],
];
/** The badges a player's flags earn, in a fixed order (a null flag is unknown, never a badge). */
export const playerBadges = (p: CapPlayer): string[] => FLAG_LABELS.filter(([k]) => p.flags?.[k] === true).map(([, l]) => l);

/** "15% ($2,000,000)", "15%", or '' with no kicker. */
export function tradeKicker(p: CapPlayer): string {
    if (p.trade_kicker_pct === null || p.trade_kicker_pct === undefined) return '';
    const pct = `${Math.round(p.trade_kicker_pct * 10) / 10}%`;
    return p.trade_kicker_value !== null && p.trade_kicker_value !== undefined ? `${pct} (${fmtMoney(p.trade_kicker_value)})` : pct;
}

const DEPTH_ORDER = ['PG', 'SG', 'SF', 'PF', 'C'] as const;
/** The depth chart: each position's players in roster order; positions with nobody are left out. */
export function depthChart(players: readonly CapPlayer[]): { position: string; players: CapPlayer[] }[] {
    return DEPTH_ORDER.map((position) => ({ position, players: players.filter((p) => p.depth_position === position) })).filter((g) => g.players.length > 0);
}

/** The pick ledger carries the "not yet reviewed" note when it is empty or any pick is unreviewed. */
export const picksNeedReview = (picks: readonly CapPick[] | undefined): boolean => !picks || picks.length === 0 || picks.some((p) => !p.reviewed);

/** How many rostered players the season's salary covers; null when the file does not say (future seasons). */
export function salaryKnown(row: CapSeason | undefined): { known: number; rostered: number; lowerBound: boolean } | null {
    const m = row?.rostered, missing = row?.players_without_salary;
    // counts that do not add up say nothing, rather than hide the lower-bound label behind a wrong N of M
    if (!Number.isInteger(m) || !Number.isInteger(missing) || m! <= 0 || missing! < 0 || missing! > m!) return null;
    const known = m! - missing!;
    return { known, rostered: m!, lowerBound: known < m! };
}
