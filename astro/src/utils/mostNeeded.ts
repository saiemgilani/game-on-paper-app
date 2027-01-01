/**
 * The players a men's college team would miss most ('bball-most-needed', ACC-2026-0724), from the saved copy in
 * static/mbb-most-needed.json (python/tools/build_most_needed.py). The loss is sportsdataverse-py's
 * tools/models/mbb_team_insights (RESULT.md, part 1): a player's share of the minutes times how much better he is than the
 * teammates who would take them, times 0.75, which is what 10,263 missed games from 2015 to 2022 showed. Scored once on
 * 7,254 missed games from 2023 to 2026.
 */
export interface NeededPlayer {
    /** ESPN athlete id; null when the aliases have none */
    id: number | null;
    name: string;
    mpg: number;
    games: number;
    /** his rating less his teammates', points per 100 possessions */
    better: number;
    /** points per 100 possessions, and points a game, the team is worse without him */
    per100: number;
    points: number;
}
export interface NeededTeam {
    /** the last day whose games count, YYYY-MM-DD */
    through: string;
    /** the team's games so far */
    games: number;
    players: NeededPlayer[];
}
type Row = [number | null, string, number, number, number, number, number];
interface Saved { columns: string[]; seasons: Record<string, { through: string; teams: Record<string, { games: number; rows: Row[] }> }> }

const load = async (): Promise<Saved> => (await import('../static/mbb-most-needed.json')).default as unknown as Saved;

/** Undefined: a season or team the copy does not have. */
export async function neededTeam(season: number, teamId: number): Promise<NeededTeam | undefined> {
    const saved = (await load()).seasons[season], team = saved?.teams[teamId];
    if (!team) return undefined;
    return { through: saved.through, games: team.games, players: team.rows.map(([id, name, mpg, games, better, per100, points]) => ({ id, name, mpg, games, better, per100, points })) };
}

export interface RankRow { team_id?: unknown; adj_net_rtg?: unknown }
/** The team's rank by adjusted net rating, now and with each player out all season: the rating already lacks him for the games he missed. */
export function ranksWithout(rows: readonly RankRow[], teamId: number, team: NeededTeam): { now: number; without: number[] } | null {
    const rated = rows.flatMap((r) => (r.adj_net_rtg == null ? [] : [{ id: Number(r.team_id), net: Number(r.adj_net_rtg) }]));
    const mine = rated.find((r) => r.id === teamId)?.net;
    if (mine === undefined) return null;
    const rank = (net: number) => 1 + rated.filter((r) => r.id !== teamId && r.net > net).length;
    return { now: rank(mine), without: team.players.map((p) => rank(mine - p.per100 * Math.min(1, p.games / team.games))) };
}
