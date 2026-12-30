/**
 * NFL offensive and defensive coordinators (/nfl/coordinators, 'nfl-coordinators', ACC-2026-0357): each unit's opponent-adjusted EPA per play
 * beside what its last season and its players pointed to. nfl.coordinator_seasons has a row for each coordinator of each unit and season, and
 * one without a name where nobody is listed. `adj_epa` is the site's own number (lower is better for a defense); every other number is written
 * so that more is better on both sides of the ball. The model's record is static/nfl-coordinators-model.json.
 */
import MODEL from '../static/nfl-coordinators-model.json';
import { nflRegularSeasonWeeks } from './league';

export { COORDINATOR_COLUMNS } from '../resources/sdv/footballChecks';
export type Side = 'offense' | 'defense';
export const SIDES: readonly { key: Side; label: string; short: string; model: SideModel }[] = [
    { key: 'offense', label: 'Offensive Coordinators', short: 'OC', model: MODEL.sides.offense },
    { key: 'defense', label: 'Defensive Coordinators', short: 'DC', model: MODEL.sides.defense },
];
export interface SideModel { typical_miss: number; typical_miss_last_rating_alone: number; passed: boolean; record: { passed: boolean } }
export const COORDINATOR_MODEL = MODEL;

export interface CoordinatorRow {
    season: number; team_id: number; team: string; side: Side;
    coach_name: string | null; coach_id: string | null;
    /** this coordinator's part of the unit's games; two people the source gives no dates for get half each */
    share: number | null;
    /** "1-12", or "shared" where two people are listed without dates */
    weeks: string | null;
    is_interim: boolean | null;
    head_coach: string | null;
    adj_epa: number; rating: number; change: number | null; talent: number | null; expected: number | null; above_expected: number | null;
    rank: number; last_rank: number | null; talent_rank: number | null;
}

// The checked publication has no assignment for these weeks. The season
// view and cache must agree on which partial credits are the finished record.
const OPEN_WEEKS = new Map([
    ['2022/11/offense', { assignments: [['1-8', 'marcus-brady'], ['10-18', 'parks-frazier']], share: 8 / 17, note: 'No coordinator listed for week 9' }],
    ['2023/3/defense', { assignments: [['1-2', 'alan-williams']], share: 2 / 17, note: 'No coordinator listed after week 2' }],
]);

// Dated changes can straddle a bye. Check for double credit without
// inferring games played or an assignment for a week the source omitted.
function validWeekRanges(rows: readonly CoordinatorRow[]): boolean {
    if (rows.length === 1 && rows[0].weeks === null) return true;
    if (rows.some(row => row.weeks === 'shared')) {
        return rows.length === 2 && rows[0].coach_id !== rows[1].coach_id
            && rows.every(row => row.weeks === 'shared' && row.share === 0.5);
    }
    const credited = new Set<number>();
    const spans: number[] = [];
    for (const row of rows) {
        const range = typeof row.weeks === 'string' && /^([1-9]\d?)(?:-([1-9]\d?))?$/.exec(row.weeks);
        if (!range) return false;
        const start = Number(range[1]), end = Number(range[2] ?? range[1]);
        if (end < start || end > nflRegularSeasonWeeks(row.season)) return false;
        spans.push(end - start + 1);
        for (let week = start; week <= end; week++) {
            if (credited.has(week)) return false;
            credited.add(week);
        }
    }
    // Shares are fractions of games played. Without a bye calendar we
    // can still require a common denominator that fits every assignment.
    // Modern schedules allow a bye and, conservatively, a cancelled game.
    // A tiny denominator cannot explain a split covering most of a season.
    const minimum = rows[0]?.season >= 2021 ? Math.max(rows.length, credited.size - 2) : rows.length;
    // Dated assignments can span every week, but no team plays through its bye.
    const maximum = Math.min(credited.size, nflRegularSeasonWeeks(rows[0].season) - 1);
    for (let games = minimum; games <= maximum; games++) {
        if (rows.every((row, i) => {
            const played = Math.round(row.share! * games);
            return played > 0 && played <= spans[i] && Math.abs(row.share! - played / games) < 1e-9;
        })) return true;
    }
    return false;
}

export function completeUnitCredit(unit: string, rows: readonly CoordinatorRow[]): boolean {
    const gap = OPEN_WEEKS.get(unit);
    if (rows.length === 1 && rows[0].coach_name === null)
        return !gap && rows[0].coach_id === null && rows[0].share === null
            && rows[0].weeks === null && rows[0].is_interim !== true;
    if (rows.some(r => !r.coach_name || !r.coach_id || r.share == null || r.share <= 0)) return false;
    // The two Colts coaches had equal shares. Even the right ranges can
    // assign all sixteen games to the wrong people if their IDs switch.
    if (gap) return rows.length === gap.assignments.length && gap.assignments.every(([weeks, coach]) =>
        rows.some(row => row.weeks === weeks && row.coach_id === coach && Math.abs(row.share! - gap.share) < 1e-9));
    return validWeekRanges(rows) && Math.abs(rows.reduce((sum, row) => sum + row.share!, 0) - 1) < 1e-9;
}

export function unitCreditNote(people: readonly CoordinatorRow[]): string | undefined {
    const row = people[0];
    if (!row) return;
    const unit = row.season + '/' + row.team_id + '/' + row.side;
    if (!completeUnitCredit(unit, people)) return 'Incomplete coordinator credits';
    return OPEN_WEEKS.get(unit)?.note;
}

export const SORTS = ['above', 'rating', 'change'] as const;
export type CoordinatorSort = (typeof SORTS)[number];
const VALUE: Record<CoordinatorSort, (r: CoordinatorRow) => number | null> = { above: (r) => r.above_expected, rating: (r) => r.rating, change: (r) => r.change };

export const coordinatorSeasons = (rows: readonly CoordinatorRow[]): number[] => [...new Set(rows.map((r) => r.season))].sort((a, b) => b - a);

/** One unit of the season board: its numbers, and everyone who ran it, in order. */
export interface Unit { row: CoordinatorRow; people: CoordinatorRow[] }
const inOrder = (a: CoordinatorRow, b: CoordinatorRow) => (parseInt(a.weeks ?? '', 10) || 0) - (parseInt(b.weeks ?? '', 10) || 0) || (a.coach_name ?? '').localeCompare(b.coach_name ?? '');

/** A season's 32 units on one side, best first; a unit without the number goes last. */
export function seasonUnits(rows: readonly CoordinatorRow[], season: number, side: Side, sort: CoordinatorSort): Unit[] {
    const units = new Map<number, CoordinatorRow[]>();
    for (const r of rows) if (r.season === season && r.side === side) units.set(r.team_id, [...(units.get(r.team_id) ?? []), r]);
    const at = VALUE[sort];
    return [...units.values()]
        .map((all) => ({ row: all[0], people: all.filter((r) => r.coach_name !== null).sort(inOrder) }))
        .sort((a, b) => (at(b.row) ?? -Infinity) - (at(a.row) ?? -Infinity) || a.row.rank - b.row.rank);
}

/** Full seasons a coordinator needs for the all-seasons list. */
export const CAREER_MIN_SEASONS = 3;
export interface CoordinatorCareer {
    id: string; name: string; seasons: number; first: number; last: number; teams: { id: number; abbr: string }[];
    /** averages, each season weighted by the coordinator's part of it */
    above: number | null; rating: number;
    /** seasons better than expected, of those with an expected rating */
    better: number; rated: number;
}

/**
 * Every coordinator with enough full seasons on one side, longest first. Never ranked by average: in the held-out seasons a coordinator's
 * record did not help predict the next one (static/nfl-coordinators-model.json `record`).
 */
export function coordinatorCareers(rows: readonly CoordinatorRow[], side: Side): CoordinatorCareer[] {
    const people = new Map<string, CoordinatorRow[]>();
    for (const r of rows) if (r.side === side && r.coach_id && (r.share ?? 0) > 0) people.set(r.coach_id, [...(people.get(r.coach_id) ?? []), r]);
    return [...people].flatMap(([id, all]) => {
        const spells = [...all].sort((a, b) => a.season - b.season), weight = spells.reduce((n, r) => n + (r.share ?? 0), 0);
        if (weight < CAREER_MIN_SEASONS) return [];
        // a team's first season has no expected number: it counts as a season and not in that average
        const rated = spells.filter((r) => r.above_expected !== null);
        const mean = (on: CoordinatorRow[], f: (r: CoordinatorRow) => number) => on.reduce((n, r) => n + (r.share ?? 0) * f(r), 0) / on.reduce((n, r) => n + (r.share ?? 0), 0);
        const last = spells[spells.length - 1];
        return [{
            id, name: last.coach_name!, seasons: weight, first: spells[0].season, last: last.season,
            teams: [...new Map(spells.map((r) => [r.team_id, { id: r.team_id, abbr: r.team }])).values()],
            above: rated.length ? mean(rated, (r) => r.above_expected!) : null, rating: mean(spells, (r) => r.rating), better: rated.filter((r) => r.above_expected! > 0).length, rated: rated.length,
        }];
    }).sort((a, b) => b.seasons - a.seasons || b.last - a.last || a.name.localeCompare(b.name));
}

/** One coordinator's seasons on both sides, newest first; undefined for an id no row has. */
export function coordinatorHistory(rows: readonly CoordinatorRow[], id: string | null): { id: string; name: string; rows: CoordinatorRow[] } | undefined {
    const own = rows.filter((r) => id !== null && r.coach_id === id).sort((a, b) => b.season - a.season || a.side.localeCompare(b.side));
    return own.length ? { id: own[0].coach_id!, name: own[0].coach_name!, rows: own } : undefined;
}

/** The page's address for a view; `season: 'all'` is the all-seasons list, null the newest season. */
export function coordinatorsPath(v: { side?: Side; season?: number | 'all' | null; sort?: CoordinatorSort | null; coach?: string | null }): string {
    const q = new URLSearchParams();
    if (v.coach) q.set('coach', v.coach);
    if (v.side && v.side !== 'offense') q.set('side', v.side);
    if (v.season === 'all') q.set('view', 'all');
    else if (v.season) q.set('season', String(v.season));
    if (v.sort) q.set('sort', v.sort);
    return `/nfl/coordinators${q.size ? `?${q}` : ''}`;
}

/** The expected rating on the scale of `adj_epa`, where a defense's lower is better. */
export const expectedEpa = (r: CoordinatorRow): number | null => (r.above_expected === null ? null : r.side === 'offense' ? r.adj_epa - r.above_expected : r.adj_epa + r.above_expected);
