/**
 * The season team page's target share tree ('season-target-tree'): the game page's tree
 * (utils/targetTree.ts) over a set of the team's games. The Data API's adv_player_usage holds the
 * usage box's player_usage rows one per (game, player); this sums the kept games' rows into one
 * box (player_usage per player, team_usage's targets) that buildTargetTree reads as it reads a
 * game's. The game sets are the Team Stats panel's (utils/gameSet.ts), applied to the team's
 * team_opponent_splits rows, so "vs FBS" here and there keep the same games.
 */
import type { ProcessedBoxScore } from '../resources/python';
import type { SDVTeamOpponentSplit } from '../resources/sdv';
import { applyGameSet, GAME_SETS, type GameSet, type SeasonTeams } from './gameSet';
import type { League } from './league';

/** The columns the tree reads, the `select` of the per-team read. */
export const SEASON_USAGE_COLUMNS = ['game_id', 'player_id', 'player_name', 'position_group', 'targets', 'team_targets'] as const;

export interface SeasonUsageRow {
    game_id: number | string
    player_id: string | number | null
    player_name: string | null
    position_group: string | null
    targets: number | null
    team_targets: number | null
}

const count = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/** The most frequent non-null value, the first alphabetically on a tie: a mid-season position change keeps one group. */
function mode(values: (string | null | undefined)[]): string | null {
    const n = new Map<string, number>();
    for (const v of values) if (v) n.set(v, (n.get(v) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

/**
 * One box from a team's per-game usage rows: a player_usage row per player (keyed on his id, or
 * his name when the row has none) with his targets summed, and team_usage's targets summed once
 * per game. `pos_team` is the page's team id, which is what buildTargetTree filters on (the
 * table's pos_team is the team's name).
 */
export function seasonUsageBox(rows: SeasonUsageRow[], teamId: string | number): Partial<ProcessedBoxScore> {
    const players = new Map<string, SeasonUsageRow[]>();
    const teamTargets = new Map<string, number>();
    for (const r of rows) {
        const game = String(r.game_id);
        // every row of a game carries the team's count; the largest guards a row that lacks it
        teamTargets.set(game, Math.max(teamTargets.get(game) ?? 0, count(r.team_targets)));
        const key = r.player_id != null ? `id:${r.player_id}` : r.player_name ? `name:${r.player_name}` : null;
        if (key) players.set(key, [...(players.get(key) ?? []), r]);
    }
    const pos_team = String(teamId);
    const player_usage = [...players.values()].map((rs) => ({
        pos_team,
        player_id: rs[0].player_id != null ? String(rs[0].player_id) : null,
        player_name: mode(rs.map((r) => r.player_name)),
        position_group: mode(rs.map((r) => r.position_group)),
        targets: rs.reduce((s, r) => s + count(r.targets), 0),
    }));
    const targets = [...teamTargets.values()].reduce((s, v) => s + v, 0);
    return { player_usage, team_usage: [{ pos_team, targets }] } as unknown as Partial<ProcessedBoxScore>;
}

export interface SeasonTargetTree {
    set: GameSet
    /** the sets this team has a usage game in, `all` first: the select's options */
    sets: GameSet[]
    /** games in the set with usage rows */
    games: number
    /** games in the set, as the Team Stats panel counts them: more than `games` while a game's usage rows are not in yet */
    setGames: number
    box: Partial<ProcessedBoxScore>
}

/**
 * The tree's box for a game set. `splits` (the season's team_opponent_splits) and `teams` (the
 * FBS / NFL membership) decide which games a set keeps; without them only `all` is offered.
 * Null when the team has no usage rows.
 */
export function seasonTargetTree(
    rows: SeasonUsageRow[] | null | undefined, splits: SDVTeamOpponentSplit[] | null | undefined,
    teams: SeasonTeams, teamId: string, requested: GameSet, league: League,
): SeasonTargetTree | null {
    if (!rows?.length) return null;
    const own = (splits ?? []).filter((r) => String(r.team_id) === teamId);
    const usageGames = new Set(rows.map((r) => String(r.game_id)));
    // the set's games as Team Stats cuts them (Last 4 is the last four played, usage or not)
    const inSet = (set: GameSet): string[] => (set === 'all' ? [...usageGames] : applyGameSet(own, set, teams).map((r) => String(r.game_id)));
    const kept = (set: GameSet): Set<string> => new Set(inSet(set).filter((g) => usageGames.has(g)));
    const offered = GAME_SETS.filter((s) => !('leagues' in s) || (s.leagues as readonly League[]).includes(league)).map((s) => s.key);
    const sets = own.length > 0 ? offered.filter((s) => kept(s).size > 0) : ['all' as GameSet];
    const set = sets.includes(requested) ? requested : 'all';
    const games = kept(set);
    return { set, sets, games: games.size, setGames: new Set(inSet(set)).size, box: seasonUsageBox(rows.filter((r) => games.has(String(r.game_id))), teamId) };
}
