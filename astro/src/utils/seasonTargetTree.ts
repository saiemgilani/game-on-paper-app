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
/**
 * The column 'target-tree-epa' (and the league's own flag) adds to that read, only for a league whose usage table carries
 * it (targetEpaShade.ts SEASON_TARGET_EPA). The Data API refuses a select naming a column it lacks, so a table not yet
 * reloaded with it is read again without it (retrieveTeamSeasonUsage).
 */
export const SEASON_USAGE_EPA_COLUMN = 'target_epa';

export interface SeasonUsageRow {
    game_id: number | string
    player_id: string | number | null
    player_name: string | null
    position_group: string | null
    targets: number | null
    team_targets: number | null
    /** EPA over his targets that game (sportsdataverse-py #1486); null on a row built before the split */
    target_epa?: number | null
}

const count = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/** His target EPA over the rows: null when a row with a target lacks it, so a partial sum never shades an arc. */
function sumTargetEpa(rs: SeasonUsageRow[]): number | null {
    let s = 0;
    for (const r of rs) {
        if (count(r.targets) === 0) continue;
        if (r.target_epa == null || !Number.isFinite(Number(r.target_epa))) return null;
        s += Number(r.target_epa);
    }
    return s;
}

/** The most frequent non-null value, the first alphabetically on a tie: a mid-season position change keeps one group. */
function mode(values: (string | null | undefined)[]): string | null {
    const n = new Map<string, number>();
    for (const v of values) if (v) n.set(v, (n.get(v) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

/** "M.Brown" -> "brown": the surname of an abbreviated play-by-play name. */
const surname = (name: string | null | undefined) => (name ?? '').trim().split(/[.\s]+/).pop()?.toLowerCase() ?? '';

/**
 * One box from a team's per-game usage rows: a player_usage row per player (keyed on his id, or
 * his name when the row has none) with his targets and target EPA summed, and team_usage's targets summed once
 * per game. An id-less abbreviated row whose surname is that of exactly one of the season's receivers
 * with an id is his (the play-by-play's "M.Brown" for Hollywood Brown); with none or two, it keeps its own
 * name. `pos_team` is the page's team id, which is what buildTargetTree filters on (the table's
 * pos_team is the team's name). `season` is every row of the season, whatever `rows` keeps: the
 * surname match is the season's, so cutting to a set of games never makes a shared surname unique.
 */
export function seasonUsageBox(rows: SeasonUsageRow[], teamId: string | number, season: SeasonUsageRow[] = rows): Partial<ProcessedBoxScore> {
    const players = new Map<string, SeasonUsageRow[]>();
    const teamTargets = new Map<string, number>();
    // games with a named target, and those with the team's count on some row
    const targeted = new Set<string>(), counted = new Set<string>();
    // surname -> the ids that carry it (a surname two players share folds nothing)
    const bySurname = new Map<string, Set<string>>();
    for (const r of season) if (r.player_id != null && r.player_name) {
        const s = surname(r.player_name);
        bySurname.set(s, (bySurname.get(s) ?? new Set()).add(String(r.player_id)));
    }
    const idFor = (r: SeasonUsageRow): string | null => {
        if (r.player_id != null) return String(r.player_id);
        // only an abbreviated name ("M.Brown"): a full name with no id is someone else
        if (!/^[A-Za-z]{1,3}\.\s?[^\s.]+$/.test((r.player_name ?? '').trim())) return null;
        const ids = bySurname.get(surname(r.player_name));
        return ids?.size === 1 ? [...ids][0] : null;
    };
    for (const r of rows) {
        const game = String(r.game_id);
        // every row of a game carries the team's count; the largest guards a row that lacks it
        teamTargets.set(game, Math.max(teamTargets.get(game) ?? 0, count(r.team_targets)));
        if (count(r.targets) > 0) targeted.add(game);
        if (count(r.team_targets) > 0) counted.add(game);
        const id = idFor(r);
        const key = id != null ? `id:${id}` : r.player_name ? `name:${r.player_name}` : null;
        if (key) players.set(key, [...(players.get(key) ?? []), r]);
    }
    const pos_team = String(teamId);
    const player_usage = [...players.values()].map((rs) => ({
        pos_team,
        player_id: idFor(rs[0]),
        // a folded row's abbreviated name and missing group are outvoted by his own rows
        player_name: mode(rs.map((r) => r.player_name)),
        position_group: mode(rs.map((r) => r.position_group)),
        targets: rs.reduce((s, r) => s + count(r.targets), 0),
        target_epa: sumTargetEpa(rs),
    }));
    const targets = [...teamTargets.values()].reduce((s, v) => s + v, 0);
    // targets_known: false when a game with a named target has no team count, so its targets are missing from the sum
    const targets_known = [...targeted].every((g) => counted.has(g));
    return { player_usage, team_usage: [{ pos_team, targets, targets_known }] } as unknown as Partial<ProcessedBoxScore>;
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
 * FBS / NFL membership) decide which games a set keeps, as they do for Team Stats. Without splits
 * only `all` is offered. Without membership, Conference and vs FBS keep no game and are not offered,
 * and the sets that need none (home, away, wins, losses, last 4) still are. Null when the team has no
 * usage rows.
 */
export function seasonTargetTree(
    rows: SeasonUsageRow[] | null | undefined, splits: SDVTeamOpponentSplit[] | null | undefined,
    teams: SeasonTeams, teamId: string, requested: GameSet, league: League,
): SeasonTargetTree | null {
    if (!rows?.length) return null;
    const own = (splits ?? []).filter((r) => String(r.team_id) === teamId);
    const usageGames = new Set(rows.map((r) => String(r.game_id)));
    // the set's games as Team Stats cuts them (Last 4 is the last four played, usage or not), All Games
    // included: a usage game the splits lack (an NFL playoff game: the NFL splits are the regular season)
    // is in no set, as it is in no Team Stats line. Without splits, All Games is the usage games.
    const inSet = (set: GameSet): string[] => {
        if (own.length === 0) return [...usageGames];
        return (set === 'all' ? own : applyGameSet(own, set, teams)).map((r) => String(r.game_id));
    };
    const kept = (set: GameSet): Set<string> => new Set(inSet(set).filter((g) => usageGames.has(g)));
    const offered = GAME_SETS.filter((s) => !('leagues' in s) || (s.leagues as readonly League[]).includes(league)).map((s) => s.key);
    const sets = own.length > 0 ? offered.filter((s) => kept(s).size > 0) : ['all' as GameSet];
    const set = sets.includes(requested) ? requested : 'all';
    const games = kept(set);
    return { set, sets, games: games.size, setGames: new Set(inSet(set)).size, box: seasonUsageBox(rows.filter((r) => games.has(String(r.game_id))), teamId, rows) };
}
