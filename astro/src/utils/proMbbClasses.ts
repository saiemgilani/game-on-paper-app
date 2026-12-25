/**
 * Portal classes (/pro/mbb/classes, 'pro-mbb-portal-views', ACC-2026-0466): what each Division I school took from the men's portal
 * window and what it lost, summed from the Portal Board's own rows (utils/proMbb.ts MbbBoard), and where the moves go on a map.
 * Counted as gop-pro's roster reports count them: a commitment is an arrival, everyone who hasn't withdrawn is a loss, and a
 * player's WAR belongs to the school it was earned at. WAR only, as on every basketball page here (owner, NM-0389).
 */
import campuses from '../static/mbb-campuses.json';
import { BASKETBALL } from '../basketball/config';
import { milesBetween } from './hometowns';
import type { MbbEntrant } from './proMbb';
import { sortNullsLast } from './pro';
import { onMap } from './stadiums';

export interface PortalClass {
    team_id: number; team: string
    /** committed here, most WAR first */
    arrivals: MbbEntrant[]
    /** reported on the way, not announced: listed, never counted */
    expected: MbbEntrant[]
    /** entered from here and not withdrawn, most WAR first */
    departures: MbbEntrant[]
    in: number; out: number
    /** the rated players' WAR; null when nobody in the group has one */
    war_in: number | null; war_out: number | null
    /** WAR in less WAR out; null when neither side has a rated player */
    net: number | null
    /** players without a WAR, whom the sums leave out */
    unrated_in: number; unrated_out: number
    /** the arrivals' average projected box plus-minus, over those who have one */
    proj: number | null
}

const total = (rows: readonly MbbEntrant[]): number | null => {
    const rated = rows.flatMap((e) => (e.war === null ? [] : [e.war]));
    return rated.length ? rated.reduce((a, b) => a + b, 0) : null;
};
const byWar = (rows: MbbEntrant[]) => sortNullsLast(rows, (e) => e.war, false);

/** Every Division I school with a move in the window. A move to or from any other school counts for its Division I side only. */
export function portalClasses(entrants: readonly MbbEntrant[], season: number): PortalClass[] {
    const sides = new Map<number, Pick<PortalClass, 'arrivals' | 'expected' | 'departures'>>();
    const side = (id: number) => {
        const s = sides.get(id) ?? { arrivals: [], expected: [], departures: [] };
        sides.set(id, s);
        return s;
    };
    for (const e of entrants) {
        if (e.status === 'Withdrawn') continue;
        if (e.from_team_id !== null) side(e.from_team_id).departures.push(e);
        if (e.to_team_id !== null) side(e.to_team_id)[e.status === 'Committed' ? 'arrivals' : 'expected'].push(e);
    }
    return [...sides].flatMap(([team_id, s]) => {
        const team = BASKETBALL.mbb.teams.inSeason(team_id, season)?.name;
        if (!team) return [];
        const war_in = total(s.arrivals), war_out = total(s.departures);
        const proj = s.arrivals.flatMap((e) => (e.proj_bpm === null ? [] : [e.proj_bpm]));
        return [{
            team_id, team,
            arrivals: byWar(s.arrivals), expected: byWar(s.expected), departures: byWar(s.departures),
            in: s.arrivals.length, out: s.departures.length, war_in, war_out,
            net: war_in === null && war_out === null ? null : (war_in ?? 0) - (war_out ?? 0),
            unrated_in: s.arrivals.filter((e) => e.war === null).length, unrated_out: s.departures.filter((e) => e.war === null).length,
            proj: proj.length ? proj.reduce((a, b) => a + b, 0) / proj.length : null,
        }];
    });
}

export const CLASS_SORTS = ['net', 'team', 'in', 'out', 'war_in', 'war_out', 'proj'] as const;
export type ClassSort = typeof CLASS_SORTS[number];
export const isClassSort = (s: string | null): s is ClassSort => (CLASS_SORTS as readonly (string | null)[]).includes(s);
export const sortClasses = (rows: readonly PortalClass[], sort: ClassSort): PortalClass[] => sortNullsLast(rows, (c) => c[sort], sort === 'team');

/** /pro/mbb/classes with these parameters; the default order stays out of the URL. */
export function classesHref(p: { team?: number; q?: string; sort?: ClassSort } = {}): string {
    const q = new URLSearchParams();
    if (p.team !== undefined) q.set('team', String(p.team));
    if (p.q) q.set('q', p.q);
    if (p.sort && p.sort !== 'net') q.set('sort', p.sort);
    return `/pro/mbb/classes${q.size ? `?${q}` : ''}`;
}

type Place = readonly [latitude: number, longitude: number];
const place = (teamId: number | null): Place | null => (campuses as unknown as Record<string, Place>)[String(teamId)] ?? null;
/** Straight-line miles between two schools, null when either isn't in static/mbb-campuses.json. */
export function campusMiles(a: number | null, b: number | null): number | null {
    const from = place(a), to = place(b);
    return from && to ? milesBetween(from, to) : null;
}

export interface ClassDot { school: PortalClass; x: number; y: number; r: number }
/** Every school on the canvas of static/us-states.json, sized by how much WAR it gained or lost, the biggest first so a small dot stays on top. */
export function classDots(classes: readonly PortalClass[]): ClassDot[] {
    const most = Math.max(...classes.map((c) => Math.abs(c.net ?? 0)), 0.01);
    return classes.flatMap((school) => {
        const at = place(school.team_id);
        return at && school.net !== null ? [{ school, ...onMap(...at), r: 2.5 + 8 * Math.sqrt(Math.abs(school.net) / most) }] : [];
    }).toSorted((a, b) => b.r - a.r);
}

export interface ClassRoute { team_id: number; team: string; incoming: boolean; names: string[]; x: number; y: number; path: string }
/** One school's moves as curves to and from the schools at the other end, one a school and direction. */
export function classRoutes(c: PortalClass): { x: number; y: number; routes: ClassRoute[] } | null {
    const at = place(c.team_id);
    if (!at) return null;
    const home = onMap(...at);
    const routes = new Map<string, ClassRoute>();
    const add = (e: MbbEntrant, incoming: boolean) => {
        const team_id = incoming ? e.from_team_id : e.to_team_id, team = incoming ? e.from_team : e.to_team;
        const spot = place(team_id);
        if (team_id === null || !team || !spot) return;
        const key = `${incoming}:${team_id}`, seen = routes.get(key);
        if (seen) { seen.names.push(e.name); return; }
        const { x, y } = onMap(...spot);
        const [from, to] = incoming ? [{ x, y }, home] : [home, { x, y }];
        // bent to its own left by a fifth of its length, so a trade between two schools draws two curves
        const bend = { x: (from.x + to.x) / 2 + (to.y - from.y) / 5, y: (from.y + to.y) / 2 - (to.x - from.x) / 5 };
        const n = (v: number) => v.toFixed(1);
        routes.set(key, { team_id, team, incoming, names: [e.name], x, y, path: `M${n(from.x)} ${n(from.y)}Q${n(bend.x)} ${n(bend.y)} ${n(to.x)} ${n(to.y)}` });
    };
    for (const e of c.arrivals) add(e, true);
    for (const e of c.departures) if (e.status === 'Committed') add(e, false);
    return { ...home, routes: [...routes.values()] };
}
