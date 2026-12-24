/**
 * Role changes ('cfb-role-changes'): a player's share of his team's carries or targets over its last three games beside his share in the
 * games before them, from the usage rows of every game. Pure; routes/programBoards.ts reads.
 */
import { numberOrNull } from './numberDisplay';
import { targetsUsable } from './playerScores';

export const ROLE_FIRST_SEASON = 2014;
export const RECENT_GAMES = 3;
/** His games: at least this many of the recent ones, and of the ones before. */
const MIN_RECENT = 2;
const MIN_BEFORE = 3;
/** Smaller moves are a carry or two a game. */
export const MIN_CHANGE = 0.05;
export const ROLE_ROWS = 25;

export type RoleKind = 'carries' | 'targets';
export interface UsageGameRow { game_id: number; pos_team_id: number; player_id: number | string | null; player_name: string | null; position_group: string | null; rushes: number | null; targets: number | null; team_targets: number | null }
export interface GameDateRow { game_id: number; start_date: string | null }
export interface RoleChange { playerId: string; name: string; position: string; teamId: number; recent: number; before: number; change: number; recentGames: number; beforeGames: number }
export interface RoleBoards { up: RoleChange[]; down: RoleChange[] }

/** Receivers are named on too few of a thin season's targets for a share. */
export const roleKind = (raw: string | null, season: number): RoleKind => (raw === 'targets' && targetsUsable(season) ? 'targets' : 'carries');

/** A share counts only the games he had a carry or a target in, so a missed game is not a smaller role. */
export function roleChanges(rows: readonly UsageGameRow[], games: readonly GameDateRow[], teams: ReadonlySet<number>, kind: RoleKind): RoleBoards {
    const date = new Map(games.map((g) => [Number(g.game_id), String(g.start_date ?? '')]));
    const byTeam = new Map<number, Map<number, UsageGameRow[]>>();
    for (const r of rows) {
        const team = Number(r.pos_team_id), game = Number(r.game_id);
        // a game the schedule does not date has no place in the order
        if (!teams.has(team) || !date.get(game)) continue;
        const m = byTeam.get(team) ?? new Map<number, UsageGameRow[]>();
        byTeam.set(team, m.set(game, [...(m.get(game) ?? []), r]));
    }
    const all: RoleChange[] = [];
    for (const [teamId, played] of byTeam) {
        const order = [...played.keys()].sort((a, b) => date.get(a)!.localeCompare(date.get(b)!) || a - b);
        const recent = new Set(order.slice(-RECENT_GAMES));
        const players = new Map<string, { row: UsageGameRow; own: [number, number]; team: [number, number]; games: [number, number] }>();
        for (const game of order) {
            const list = played.get(game)!, slot = recent.has(game) ? 0 : 1;
            const total = kind === 'carries' ? list.reduce((s, r) => s + (numberOrNull(r.rushes) ?? 0), 0) : Math.max(0, ...list.map((r) => numberOrNull(r.team_targets) ?? 0));
            if (total <= 0) continue;
            for (const r of list) {
                // ids below zero are the team itself
                if (r.player_id === null || Number(r.player_id) <= 0) continue;
                const p = players.get(String(r.player_id)) ?? { row: r, own: [0, 0], team: [0, 0], games: [0, 0] };
                p.row = r;
                p.own[slot] += numberOrNull(kind === 'carries' ? r.rushes : r.targets) ?? 0;
                p.team[slot] += total;
                p.games[slot]++;
                players.set(String(r.player_id), p);
            }
        }
        for (const [playerId, p] of players) {
            if (p.games[0] < MIN_RECENT || p.games[1] < MIN_BEFORE) continue;
            const now = p.own[0] / p.team[0], then = p.own[1] / p.team[1];
            if (Math.abs(now - then) < MIN_CHANGE) continue;
            all.push({ playerId, name: p.row.player_name ?? 'Unknown', position: p.row.position_group ?? '', teamId, recent: now, before: then, change: now - then, recentGames: p.games[0], beforeGames: p.games[1] });
        }
    }
    const by = (sign: 1 | -1) => all.filter((r) => Math.sign(r.change) === sign).sort((a, b) => sign * (b.change - a.change) || a.name.localeCompare(b.name)).slice(0, ROLE_ROWS);
    return { up: by(1), down: by(-1) };
}
