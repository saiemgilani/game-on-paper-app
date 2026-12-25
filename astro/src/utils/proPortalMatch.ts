/**
 * Game on Paper Pro, a team's portal match list ('pro-portal-match', ACC-2026-0480): the shapes of gop-pro's
 * `pro/<season>/portal/match/` files and the rows of /pro/portal/match. The files hold numbers by ESPN id; names, old
 * school and status come from the Portal Board (`portal/board.json`), so a status is never older than the board's.
 */
import { sortNullsLast, type BoardEntrant } from './pro';

export interface MatchTeams { season: number; landing: number; rendered: string; data: string; teams: { team_id: number; team: string }[] }

/** One position group of last season's roster. Shares are of `plays`, or of `players` where the position has no count. */
export interface MatchNeed {
    group: string; players: number; plays: number | null; unit: string
    entered_n: number; entered: number; veterans: number
    /** `entered` and `veterans` together */
    open: number
    /** the middle team's `open` at this position */
    usual: number
}

/** group; chance of picking this team against an average school; this team's place among the schools; expected plays and
 * the range that held 80%; last season's plays */
type MatchRow = [group: string, times: number, place: number, plays: number | null, lo: number | null, hi: number | null, last: number | null];

export interface TeamMatch {
    season: number; landing: number; rendered: string; data: string; team_id: number; team: string; schools: number
    /** false: the order failed its test, so nothing may be called the best match and `accuracy` is null */
    ordered: boolean
    accuracy: { season: number; arrivals: number; list: number; found: number; nearest_home: number; random: number } | null
    needs: MatchNeed[]
    /** entrants whose old team this is: they have no row in `players` */
    own?: number[]
    columns: string[]
    players: Record<string, MatchRow>
}

/** The parts the page can't do without; anything else missing shows as a gap. */
export const isMatchTeams = (raw: unknown): raw is MatchTeams => Array.isArray((raw as MatchTeams | null)?.teams);
export const isTeamMatch = (raw: unknown): raw is TeamMatch => {
    const file = raw as TeamMatch | null;
    return Array.isArray(file?.needs) && typeof file.players === 'object' && file.players !== null;
};

/** A board entrant with this team's numbers. */
export interface MatchPlayer {
    entrant: BoardEntrant; group: string; times: number; place: number
    plays: number | null; lo: number | null; hi: number | null; last: number | null
}

export const GROUP_LABELS: Record<string, string> = {
    QB: 'Quarterbacks', RB: 'Running backs', WR: 'Receivers', TE: 'Tight ends', OL: 'Offensive line',
    DL: 'Defensive line', LB: 'Linebackers', DB: 'Defensive backs', ATH: 'Athletes',
};
export const MATCH_LIST = 25;
export const MATCH_SORTS = ['match', 'plays', 'last', 'name'] as const;
export type MatchSort = typeof MATCH_SORTS[number];

/** 'Entered' on a football board, 'entered' on older ones. */
export const isAvailable = (e: Pick<BoardEntrant, 'status'>): boolean => e.status?.toLowerCase() === 'entered';

/** /pro/portal/match, behind its own flag inside 'pro'. */
export const isProMatchPath = (path: string): boolean => /^\/pro\/portal\/match(\/|$)/.test(path);

/** The position groups, the one furthest above the middle team's openings first. */
export function needsFirst(needs: readonly MatchNeed[]): MatchNeed[] {
    return needs.toSorted((a, b) => (b.open - b.usual) - (a.open - a.usual) || b.open - a.open);
}

export function matchPlayer(file: TeamMatch, entrant: BoardEntrant): MatchPlayer | null {
    const id = entrant.espn_id;
    if (id == null || !Object.hasOwn(file.players, String(id))) return null;
    const [group, times, place, plays, lo, hi, last] = file.players[String(id)];
    return { entrant, group, times, place, plays, lo, hi, last };
}

/** Everyone still available with a row for this team, and how many have none (the team's own players aren't counted). */
export function availablePlayers(file: TeamMatch, entrants: readonly BoardEntrant[]): { players: MatchPlayer[]; missing: number } {
    const own = new Set(file.own ?? []);
    const players: MatchPlayer[] = [];
    let missing = 0;
    for (const e of entrants) {
        if (!isAvailable(e) || (e.espn_id != null && own.has(e.espn_id))) continue;
        const row = matchPlayer(file, e);
        if (row) players.push(row);
        else missing += 1;
    }
    return { players, missing };
}

/** One position's players. The match order is the tested one: this team's chance, the better place first on a tie. */
export function sortMatches(players: readonly MatchPlayer[], sort: MatchSort): MatchPlayer[] {
    const byName = players.toSorted((a, b) => a.entrant.name.localeCompare(b.entrant.name));
    if (sort === 'name') return byName;
    if (sort === 'plays') return sortNullsLast(byName, (p) => p.plays, false);
    if (sort === 'last') return sortNullsLast(byName, (p) => p.last, false);
    return byName.toSorted((a, b) => b.times - a.times || a.place - b.place);
}

/** The order asked for, or the best this file allows: its match order only when that passed its test. */
export function matchSort(file: Pick<TeamMatch, 'ordered'>, asked: string | null): MatchSort {
    const sort = (MATCH_SORTS as readonly string[]).includes(asked ?? '') ? asked as MatchSort : 'match';
    return sort === 'match' && !file.ordered ? 'plays' : sort;
}

const pct = (share: number) => `${Math.round(share * 100)}%`;
export const sharePct = pct;

/** How the list did on a transfer season it had not seen; null when there is no result to give. */
export function matchTrust(a: TeamMatch['accuracy']): string | null {
    if (!a) return null;
    return `We tested this order on ${a.arrivals.toLocaleString('en-US')} players who changed schools before the ${a.season} season. `
        + `${pct(a.found)} were among the top ${a.list} at their position on their new school's list. `
        + `A list of the ${a.list} from closest to home had ${pct(a.nearest_home)}, and ${a.list} picked at random had ${pct(a.random)}.`;
}

/** This page's address for a team, with only the settings that differ from what it shows anyway. */
export function matchHref(team: number | string, over: { pos?: string; sort?: MatchSort; show?: 'all' } = {}): string {
    const q = new URLSearchParams({ team: String(team) });
    if (over.pos) q.set('pos', over.pos);
    if (over.sort) q.set('sort', over.sort);
    if (over.show) q.set('show', over.show);
    return `/pro/portal/match?${q}`;
}
