/**
 * Two college teams' usual starters drawn on a field, each offense across from the other's defense, with where each group ranks
 * (/field-matchup, 'cfb-field-matchup'). Position groups only: the plays rarely say who covered whom, so no player is paired with another.
 * The players are utils/depthChart.ts's most used at each position and the ranks utils/positionRooms.ts's.
 */
import type { DepthGroup } from './depthChart';
import type { RoomKey, RoomTeam } from './positionRooms';

/** The first season with starters in the box scores of nearly every game. */
export const FIELD_FIRST_SEASON = 2022;

export interface FieldPlayer { id: string; name: string; starts: number; linked: boolean }
export interface FieldSpot { key: string; label: string; /** the group's place among the FBS teams */ rank: number | null; players: FieldPlayer[] }
export interface FieldEdge { label: string; offense: { label: string; rank: number }; defense: { label: string; rank: number }; /** places the offense is ahead by; negative for the defense */ edge: number }
export interface FieldSide { offense: FieldSpot[]; defense: FieldSpot[]; edges: FieldEdge[] }
export interface FieldTeam { groups: readonly DepthGroup[]; rooms: RoomTeam['rooms'] }

/** Eleven a side. A defense's three groups carry the results they have most to do with. */
const OFFENSE = [
    { key: 'WR', label: 'Receivers', count: 3, room: 'wr' }, { key: 'TE', label: 'Tight End', count: 1, room: 'te' }, { key: 'OL', label: 'Line', count: 5, room: 'ol' },
    { key: 'QB', label: 'Quarterback', count: 1, room: 'qb' }, { key: 'RB', label: 'Running Back', count: 1, room: 'rb' },
] as const satisfies { key: string; label: string; count: number; room: RoomKey }[];
const DEFENSE = [
    { key: 'DB', label: 'Secondary', count: 4, room: 'pass-defense' }, { key: 'LB', label: 'Linebackers', count: 3, room: 'havoc' }, { key: 'DL', label: 'Front', count: 4, room: 'run-defense' },
] as const satisfies { key: string; label: string; count: number; room: RoomKey }[];
/** What each group's rank measures, for the page's key. */
export const DEFENSE_RANKS = 'pass defense for the secondary, havoc plays for the linebackers and run defense for the front';

const EDGES: { label: string; offense: { label: string; rooms: RoomKey[] }; defense: { label: string; rooms: RoomKey[] } }[] = [
    { label: 'Through the air', offense: { label: 'Quarterback and receivers', rooms: ['qb', 'wr', 'te'] }, defense: { label: 'Pass defense', rooms: ['pass-defense'] } },
    { label: 'On the ground', offense: { label: 'Line and running backs', rooms: ['ol', 'rb'] }, defense: { label: 'Run defense', rooms: ['run-defense'] } },
    { label: 'Staying out of trouble', offense: { label: 'Line', rooms: ['ol'] }, defense: { label: 'Havoc', rooms: ['havoc'] } },
];

/** `offense` with the ball against `defense`. */
export function fieldSide(offense: FieldTeam, defense: FieldTeam): FieldSide {
    const spots = (team: FieldTeam, plan: readonly { key: string; label: string; count: number; room: RoomKey }[]) => plan.map((s): FieldSpot => ({
        key: s.key, label: s.label, rank: team.rooms[s.room]?.rank ?? null,
        players: (team.groups.find((g) => g.key === s.key)?.players ?? []).filter((p) => p.role !== 'Reserve' || p.starts > 0).slice(0, s.count)
            .map((p) => ({ id: p.id, name: p.name, starts: p.starts, linked: p.linked })),
    }));
    const average = (team: FieldTeam, rooms: readonly RoomKey[]) => {
        const ranks = rooms.map((r) => team.rooms[r]?.rank).filter((r) => r !== undefined);
        return ranks.length ? Math.round(ranks.reduce((a, b) => a + b, 0) / ranks.length) : null;
    };
    return {
        offense: spots(offense, OFFENSE), defense: spots(defense, DEFENSE),
        edges: EDGES.flatMap((e) => {
            const [o, d] = [average(offense, e.offense.rooms), average(defense, e.defense.rooms)];
            return o === null || d === null ? [] : [{ label: e.label, offense: { label: e.offense.label, rank: o }, defense: { label: e.defense.label, rank: d }, edge: d - o }];
        }),
    };
}

/** "Marvin Harrison Jr." as "M. Harrison Jr.": the names of a whole line fit a phone. A first name already in initials keeps them. */
export function initialed(name: string): string {
    const [first, ...rest] = name.trim().split(/\s+/);
    return !rest.length || first.includes('.') || /^[A-Z]{2}$/.test(first) ? name : `${first[0]}. ${rest.join(' ')}`;
}
