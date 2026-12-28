/**
 * Try a realignment (/realignment, 'cfb-realignment'): this season's FBS conferences with any teams moved, and what that does to the distance
 * between members, to how good each league is and to the named rivalries played inside a league. Miles are straight lines between home
 * stadiums. The same code runs on the server and in the browser, and the moves fit in a link.
 */
import { milesBetween } from './hometowns';

export interface RealignTeam { id: string; name: string; abbr: string; conference: string; /** opponent-adjusted net EPA per play */ rating: number; lat: number; lon: number }
/** a team's new conference, by id */
export type Moves = Record<string, string>;
export interface League { name: string; teams: RealignTeam[]; /** average miles between every pair of members; null with fewer than two */ miles: number | null; rating: number | null }
export interface LeagueChange { name: string; now: League; was: League }
export const INDEPENDENT = 'FBS Independents';
/** Moves in one link. */
export const MOST_MOVES = 40;

const mean = (v: readonly number[]): number | null => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null);
const miles = (a: RealignTeam, b: RealignTeam) => milesBetween([a.lat, a.lon], [b.lat, b.lon]);
function league(name: string, teams: RealignTeam[]): League {
    const pairs = teams.flatMap((a, i) => teams.slice(i + 1).map((b) => miles(a, b)));
    // independents share a label and no league, so the distance between them means nothing
    return { name, teams, miles: name === INDEPENDENT ? null : mean(pairs), rating: mean(teams.map((t) => t.rating)) };
}
export const conferenceNames = (teams: readonly RealignTeam[]): string[] =>
    [...new Set(teams.map((t) => t.conference))].sort((a, b) => Number(a === INDEPENDENT) - Number(b === INDEPENDENT) || a.localeCompare(b));

/** Every conference as it is and as the moves leave it. */
export function realign(teams: readonly RealignTeam[], moves: Moves): LeagueChange[] {
    const after = (t: RealignTeam) => moves[t.id] ?? t.conference;
    return conferenceNames(teams).map((name) => ({
        name, was: league(name, teams.filter((t) => t.conference === name)), now: league(name, teams.filter((t) => after(t) === name)),
    }));
}
/** The average miles from a team to the other members of its league, before and after the moves. */
export function trip(teams: readonly RealignTeam[], moves: Moves, id: string): { was: number | null; now: number | null } {
    const me = teams.find((t) => t.id === id)!;
    const to = (of: (t: RealignTeam) => string) => { const home = of(me); return home === INDEPENDENT ? null : mean(teams.filter((t) => t.id !== id && of(t) === home).map((t) => miles(me, t))); };
    return { was: to((t) => t.conference), now: to((t) => moves[t.id] ?? t.conference) };
}
/** The middle of the teams' stadiums on the globe; null with none. */
export function middleOf(teams: readonly RealignTeam[]): { lat: number; lon: number } | null {
    if (!teams.length) return null;
    const rad = Math.PI / 180, sum = [0, 0, 0];
    for (const t of teams) {
        sum[0] += Math.cos(t.lat * rad) * Math.cos(t.lon * rad); sum[1] += Math.cos(t.lat * rad) * Math.sin(t.lon * rad); sum[2] += Math.sin(t.lat * rad);
    }
    return { lat: Math.atan2(sum[2], Math.hypot(sum[0], sum[1])) / rad, lon: Math.atan2(sum[1], sum[0]) / rad };
}
/** Whether static/us-states.json has the place: the lower 48 or Hawaii, not the ocean between them, where Hawaii with a mainland team can put a middle. */
export const onTheMap = ({ lat, lon }: { lat: number; lon: number }): boolean => (lon > -125 && lat > 24) || (lon > -161 && lon < -154 && lat > 18 && lat < 23);
/** static/us-towns.json: [name, latitude, longitude] by state */
export type Towns = Record<string, readonly (readonly [string, number, number])[]>;
/** The town nearest a place, "Meridian, MS". */
export function nearestTown(towns: Towns, at: { lat: number; lon: number }): string {
    let best = '', least = Infinity;
    for (const [state, list] of Object.entries(towns)) for (const [name, lat, lon] of list) {
        const far = milesBetween([lat, lon], [at.lat, at.lon]);
        if (far < least) { least = far; best = `${name}, ${state}`; }
    }
    return best;
}
/** Two teams with a named game or a trophy, from static/cfb-rivalries.json. */
export interface RealignRivalry { title: string; a: string; b: string }
export interface RivalryChange { /** rivalries inside each league, by name */ was: Record<string, number>; now: Record<string, number>; /** league games no longer */ lost: RealignRivalry[]; gained: RealignRivalry[] }
/** Which rivalries are league games before and after the moves. Two independents share no league. */
export function keptRivalries(teams: readonly RealignTeam[], moves: Moves, rivalries: readonly RealignRivalry[]): RivalryChange {
    const home = new Map(teams.map((t) => [t.id, t.conference]));
    const together = (r: RealignRivalry, of: (id: string) => string | undefined) => { const c = of(r.a); return c !== undefined && c !== INDEPENDENT && c === of(r.b) ? c : null; };
    const out: RivalryChange = { was: {}, now: {}, lost: [], gained: [] };
    for (const r of rivalries) {
        const was = together(r, (id) => home.get(id)), now = together(r, (id) => moves[id] ?? home.get(id));
        if (was) out.was[was] = (out.was[was] ?? 0) + 1;
        if (now) out.now[now] = (out.now[now] ?? 0) + 1;
        if (was && !now) out.lost.push(r); else if (now && !was) out.gained.push(r);
    }
    return out;
}
/** The moves with one more; sending a team back home drops its move. */
export function moveTeam(teams: readonly RealignTeam[], moves: Moves, id: string, conference: string): Moves {
    const { [id]: _was, ...rest } = moves;
    return teams.find((t) => t.id === id)!.conference === conference ? rest : { ...rest, [id]: conference };
}
/** "61.3-333.0": team ids and the conference's place in the list. */
export const encodeMoves = (teams: readonly RealignTeam[], moves: Moves): string => { const names = conferenceNames(teams); return Object.entries(moves).map(([id, c]) => `${id}.${names.indexOf(c)}`).join('-'); };
export function decodeMoves(teams: readonly RealignTeam[], text: string | null): Moves {
    const names = conferenceNames(teams);
    let moves: Moves = {};
    for (const part of (text ?? '').split('-').slice(0, MOST_MOVES)) {
        const m = /^(\d+)\.(\d{1,2})$/.exec(part);
        if (m && teams.some((t) => t.id === m[1]) && names[Number(m[2])]) moves = moveTeam(teams, moves, m[1], names[Number(m[2])]);
    }
    return moves;
}
