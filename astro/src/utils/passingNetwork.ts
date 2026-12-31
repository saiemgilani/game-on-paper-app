/**
 * Who sets up whom ('bball-networks'), /<league>/teams/networks?team=: a team-season's assisted baskets by passer and scorer, and its blocks
 * by blocker and shooter, both ways, counted from ESPN's play-by-play rows. On an assisted basket the row's team is the scorer's; on a block
 * it is the shooter's, so a block of ours sits on the opponent's row.
 */
import { isRimType } from './gameLeaders';

type Id = number | string;
export interface LinkRow {
    game_id: Id; season_type: number | string | null; team_id: Id | null; type_text: string | null; score_value: number | null;
    shooter_player_id: Id | null; shooter_player_name: string | null; assist_player_id?: Id | null; assist_player_name?: string | null; block_player_id?: Id | null; block_player_name?: string | null;
}

export const NETWORK_GAMES = ['regular', 'playoffs', 'all'] as const;
export type NetworkGames = (typeof NETWORK_GAMES)[number];
/** ESPN's season types: 2 the regular season, 3 the playoffs, 5 the play-in, which counts in neither. */
const TYPE: Record<NetworkGames, (t: number) => boolean> = { regular: (t) => t === 2, playoffs: (t) => t === 3, all: () => true };
export const inGames = (rows: readonly LinkRow[], games: NetworkGames): LinkRow[] => rows.filter((r) => TYPE[games](Number(r.season_type)));

export interface Person { id: string; name: string }
export interface Pair { from: Person; to: Person; n: number; /** points, assists only */ pts: number; /** three-pointers, assists only */ threes: number; rim: number }
export interface Network {
    games: number; assists: number; pairs: Pair[];
    /** the passers and scorers with the most assists given and taken together, for the grid */
    people: (Person & { given: number; taken: number })[];
    /** blocks by the team: from the blocker to the shooter */ blocks: Pair[];
    /** the team's shots blocked: from the shooter to the blocker */ blocked: Pair[];
}
/** The grid is a square of this many players: a team's rotation, and what a phone can scroll. */
export const GRID_PLAYERS = 12;

const usable = (id: Id | null | undefined): id is Id => id != null && Number(id) > 0;

function pairsOf(rows: readonly LinkRow[], names: Map<string, string>, from: (r: LinkRow) => Id | null | undefined, to: (r: LinkRow) => Id | null | undefined): Pair[] {
    const pairs = new Map<string, Pair>(), person = (id: Id): Person => ({ id: String(id), name: names.get(String(id)) ?? `#${id}` });
    for (const r of rows) {
        const [a, b] = [from(r), to(r)];
        if (!usable(a) || !usable(b) || String(a) === String(b)) continue;
        const key = `${a}:${b}`, pair = pairs.get(key) ?? { from: person(a), to: person(b), n: 0, pts: 0, threes: 0, rim: 0 };
        pair.n++;
        pair.pts += r.score_value ?? 0;
        pair.threes += Number(r.score_value === 3);
        pair.rim += Number(isRimType(r.type_text));
        pairs.set(key, pair);
    }
    return [...pairs.values()].sort((x, y) => y.n - x.n || y.pts - x.pts || x.from.name.localeCompare(y.from.name) || x.to.name.localeCompare(y.to.name));
}

/** `teamId` is ESPN's. The rows are already the games asked for (inGames). */
export function passingNetwork(assistRows: readonly LinkRow[], blockRows: readonly LinkRow[], teamId: number): Network {
    const names = new Map<string, string>();
    for (const r of [...assistRows, ...blockRows]) for (const [id, name] of [[r.shooter_player_id, r.shooter_player_name], [r.assist_player_id, r.assist_player_name], [r.block_player_id, r.block_player_name]]) if (id != null && name) names.set(String(id), String(name));
    const own = assistRows.filter((r) => Number(r.team_id) === teamId && (r.score_value === 2 || r.score_value === 3));
    const pairs = pairsOf(own, names, (r) => r.assist_player_id, (r) => r.shooter_player_id);
    const people = new Map<string, Network['people'][number]>();
    const add = (p: Person, key: 'given' | 'taken', n: number) => { const at = people.get(p.id) ?? { ...p, given: 0, taken: 0 }; at[key] += n; people.set(p.id, at); };
    for (const p of pairs) { add(p.from, 'given', p.n); add(p.to, 'taken', p.n); }
    return {
        games: new Set([...assistRows, ...blockRows].map((r) => String(r.game_id))).size,
        assists: pairs.reduce((t, p) => t + p.n, 0), pairs,
        people: [...people.values()].sort((a, b) => b.given + b.taken - a.given - a.taken || a.name.localeCompare(b.name)),
        blocks: pairsOf(blockRows.filter((r) => Number(r.team_id) !== teamId), names, (r) => r.block_player_id, (r) => r.shooter_player_id),
        blocked: pairsOf(blockRows.filter((r) => Number(r.team_id) === teamId), names, (r) => r.shooter_player_id, (r) => r.block_player_id),
    };
}

export interface BlockLine { player: Person; n: number; rim: number; /** the other side, most often first */ others: { person: Person; n: number }[] }
/** Block pairs a line per player: our blockers, or our shooters. */
export function blockLines(pairs: readonly Pair[]): BlockLine[] {
    return [...Map.groupBy(pairs, (p) => p.from.id).values()].map((own) => ({
        player: own[0].from, n: own.reduce((t, p) => t + p.n, 0), rim: own.reduce((t, p) => t + p.rim, 0), others: own.map((p) => ({ person: p.to, n: p.n })),
    })).sort((a, b) => b.n - a.n || a.player.name.localeCompare(b.player.name));
}
