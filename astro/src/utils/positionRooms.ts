/**
 * Every FBS team's ten position rooms, ranked by what they produced that season ('cfb-position-rooms'): the backs, receivers and
 * specialists by their players' EPA above average, the lines and the defense by the team's results, since the plays name no blocker
 * and rarely name the coverage. A rank is a result, not a forecast. Pure: resources/playerScores.ts reads the rows.
 */
import { playerValues, targetsUsable, type PlayerValue, type RoomPosition, type ScoreRows, type ScoreTeam } from './playerScores';

export interface RoomTeamRow extends ScoreTeam {
    line_yards_off: number | null; play_stuffed_off: number | null; line_yards_def: number | null; play_stuffed_def: number | null;
    EPAplay_def_pass: number | null; havoc_def: number | null;
}
export interface RoomKickRow { player_id: number | string; pos_team_id: number; player_name: string | null; fg_epa: number | null; kickoff_epa: number | null; fg_attempts: number | null; kickoffs: number | null }

export type RoomKey = 'qb' | 'rb' | 'wr' | 'te' | 'ol' | 'run-defense' | 'pass-defense' | 'havoc' | 'kicking' | 'punting';
export interface RoomInput { key: string; label: string; format: 'epa' | 'percent' | 'yards' | 'count'; higher: boolean }
export interface RoomSpec { key: RoomKey; label: string; title: string; what: string; position?: RoomPosition; inputs: RoomInput[] }

const PLAYERS: RoomInput[] = [{ key: 'perPlay', label: 'EPA/Play', format: 'epa', higher: true }, { key: 'plays', label: 'Plays', format: 'count', higher: true }];
export const ROOMS: RoomSpec[] = [
    { key: 'qb', label: 'QB', title: 'Quarterbacks', position: 'QB', what: 'EPA above the average quarterback play, on dropbacks and runs, per game. Passing counts games against FBS teams only.', inputs: PLAYERS },
    { key: 'rb', label: 'RB', title: 'Running Backs', position: 'RB', what: 'EPA above the average running back play, on carries and targets, per game.', inputs: PLAYERS },
    { key: 'wr', label: 'WR', title: 'Wide Receivers', position: 'WR', what: 'EPA above the average wide receiver play, on targets and carries, per game.', inputs: PLAYERS },
    { key: 'te', label: 'TE', title: 'Tight Ends', position: 'TE', what: 'EPA above the average tight end play, on targets and carries, per game.', inputs: PLAYERS },
    { key: 'ol', label: 'OL', title: 'Offensive Line', what: "The team's line yards a carry, how rarely its runs are stuffed and how rarely its passer is sacked, weighed equally. Plays name no blocker, so this is the line's result and not a lineman's.", inputs: [
        { key: 'lineYards', label: 'Line Yards', format: 'yards', higher: true }, { key: 'stuffed', label: 'Stuffed %', format: 'percent', higher: false }, { key: 'sacked', label: 'Sack %', format: 'percent', higher: false }] },
    { key: 'run-defense', label: 'Run D', title: 'Run Defense', what: 'Line yards allowed a carry and how often runs are stuffed, weighed equally.', inputs: [
        { key: 'lineYards', label: 'Line Yards', format: 'yards', higher: false }, { key: 'stuffed', label: 'Stuffed %', format: 'percent', higher: true }] },
    { key: 'pass-defense', label: 'Pass D', title: 'Pass Defense', what: 'EPA allowed a dropback, the rush and the coverage together.', inputs: [{ key: 'epa', label: 'EPA/DB', format: 'epa', higher: false }] },
    { key: 'havoc', label: 'Havoc', title: 'Havoc', what: 'Share of plays with a tackle for loss, a forced fumble, an interception or a pass broken up.', inputs: [{ key: 'havoc', label: 'Havoc %', format: 'percent', higher: true }] },
    { key: 'kicking', label: 'K', title: 'Kicking', what: 'EPA on field goals and kickoffs per game.', inputs: [
        { key: 'fg', label: 'FG EPA', format: 'epa', higher: true }, { key: 'kickoff', label: 'KO EPA', format: 'epa', higher: true }] },
    { key: 'punting', label: 'P', title: 'Punting', position: 'P', what: 'EPA above the average punt per game.', inputs: [{ key: 'perPlay', label: 'EPA/Punt', format: 'epa', higher: true }, { key: 'plays', label: 'Punts', format: 'count', higher: true }] },
];
export const roomSpec = (key: string | null): RoomSpec | null => ROOMS.find((r) => r.key === key) ?? null;

export interface RoomPlayer { id: string; name: string; plays: number; share: number }
export interface RoomEntry { value: number; rank: number; inputs: Record<string, number | null>; players: RoomPlayer[] }
export interface RoomTeam {
    teamId: number; name: string; conference: string | null; rooms: Partial<Record<RoomKey, RoomEntry>>;
    /** the mean of its room ranks, over rooms ranked that season */
    average: number;
}

const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);
/** Each list's z-scores, signed so more is better; a team missing any of them has none. */
function standardized(rows: { teamId: number; inputs: Record<string, number | null> }[], inputs: RoomInput[]): Map<number, number> {
    const whole = rows.filter((r) => inputs.every((i) => finite(r.inputs[i.key])));
    const out = new Map(whole.map((r) => [r.teamId, 0]));
    for (const i of inputs) {
        const v = whole.map((r) => r.inputs[i.key] as number), mean = v.reduce((n, x) => n + x, 0) / v.length;
        const sd = Math.sqrt(v.reduce((n, x) => n + (x - mean) ** 2, 0) / Math.max(1, v.length - 1)) || 1;
        for (const r of whole) out.set(r.teamId, out.get(r.teamId)! + ((i.higher ? 1 : -1) * ((r.inputs[i.key] as number) - mean)) / sd / inputs.length);
    }
    return out;
}

export function positionRooms(rows: Omit<ScoreRows, 'teams'> & { teams: RoomTeamRow[]; kicks: RoomKickRow[] }, season: number): RoomTeam[] {
    const teams = new Map<number, RoomTeam>(rows.teams.map((t) => [Number(t.team_id), { teamId: Number(t.team_id), name: t.pos_team ?? '', conference: t.conference, rooms: {}, average: 0 }]));
    const games = new Map<number, number>();
    for (const u of rows.usage) games.set(Number(u.pos_team_id), Math.max(games.get(Number(u.pos_team_id)) ?? 0, Number(u.games ?? 0)));
    const put = (key: RoomKey, entries: (Omit<RoomEntry, 'rank'> & { teamId: number })[]) => {
        const values = entries.map((e) => e.value);
        for (const { teamId, ...e } of entries) teams.get(teamId)!.rooms[key] = { ...e, rank: values.filter((v) => v > e.value).length + 1 };
    };
    for (const room of ROOMS) {
        if (room.position) {
            if ((room.position === 'WR' || room.position === 'TE') && !targetsUsable(season)) continue;
            const byTeam = new Map<number, PlayerValue[]>();
            for (const p of playerValues(rows, room.position, season).players) byTeam.set(p.teamId, [...(byTeam.get(p.teamId) ?? []), p]);
            put(room.key, [...byTeam].map(([teamId, list]) => {
                const plays = list.reduce((n, p) => n + p.plays, 0), epa = list.reduce((n, p) => n + p.epa, 0);
                return {
                    teamId, value: list.reduce((n, p) => n + p.value, 0), inputs: { perPlay: epa / plays, plays },
                    players: list.sort((a, b) => b.plays - a.plays).slice(0, 4).map((p) => ({ id: p.id, name: p.name, plays: p.plays, share: p.plays / plays })),
                };
            }));
        } else if (room.key === 'kicking') {
            const sums = new Map<number, { fg: number; kickoff: number; players: RoomPlayer[] }>();
            for (const k of rows.kicks) {
                const id = Number(k.pos_team_id), kicks = Number(k.fg_attempts ?? 0) + Number(k.kickoffs ?? 0);
                if (!teams.has(id) || !games.get(id) || !kicks) continue;
                const s = sums.get(id) ?? { fg: 0, kickoff: 0, players: [] };
                s.fg += Number(k.fg_epa ?? 0); s.kickoff += Number(k.kickoff_epa ?? 0);
                if (Number(k.player_id) > 0) s.players.push({ id: String(k.player_id), name: k.player_name ?? '', plays: kicks, share: 0 });
                sums.set(id, s);
            }
            put('kicking', [...sums].map(([teamId, s]) => {
                const all = s.players.reduce((n, p) => n + p.plays, 0);
                return { teamId, value: (s.fg + s.kickoff) / games.get(teamId)!, inputs: { fg: s.fg, kickoff: s.kickoff }, players: s.players.sort((a, b) => b.plays - a.plays).slice(0, 4).map((p) => ({ ...p, share: p.plays / all })) };
            }));
        } else {
            const drops = new Map<number, [number, number]>();
            for (const p of rows.passing) { const d = drops.get(Number(p.team_id)) ?? [0, 0]; drops.set(Number(p.team_id), [d[0] + Number(p.sacked ?? 0), d[1] + Number(p.dropbacks ?? 0)]); }
            const list = rows.teams.map((t) => {
                const teamId = Number(t.team_id), d = drops.get(teamId);
                const inputs: Record<string, number | null> = room.key === 'ol' ? { lineYards: t.line_yards_off, stuffed: t.play_stuffed_off, sacked: d?.[1] ? d[0] / d[1] : null }
                    : room.key === 'run-defense' ? { lineYards: t.line_yards_def, stuffed: t.play_stuffed_def } : room.key === 'pass-defense' ? { epa: t.EPAplay_def_pass } : { havoc: t.havoc_def };
                return { teamId, inputs };
            });
            const z = standardized(list, room.inputs);
            put(room.key, list.filter((r) => z.has(r.teamId)).map((r) => ({ ...r, value: z.get(r.teamId)!, players: [] })));
        }
    }
    return [...teams.values()].filter((t) => Object.keys(t.rooms).length > 0).map((t) => {
        const ranks = Object.values(t.rooms).map((r) => r.rank);
        return { ...t, average: ranks.reduce((n, r) => n + r, 0) / ranks.length };
    });
}

export function sortRooms(teams: RoomTeam[], sort: RoomKey | 'average', ascending: boolean): RoomTeam[] {
    const of = (t: RoomTeam) => (sort === 'average' ? t.average : t.rooms[sort]?.rank ?? null);
    return [...teams].sort((a, b) => {
        const x = of(a), y = of(b);
        // a team without the room sorts last both ways
        if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0);
        return (ascending ? y - x : x - y) || a.average - b.average || a.teamId - b.teamId;
    });
}
