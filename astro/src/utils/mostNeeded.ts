/**
 * The players a men's college team would miss most ('bball-most-needed', ACC-2026-0724), from a file python/tools/build_most_needed.py
 * makes: a weekly one (resources/mostNeeded.ts) and the copy saved in the build, static/mbb-most-needed.json. The loss is sportsdataverse-py's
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
export interface NeededFile { columns: string[]; seasons: Record<string, { through: string; teams: Record<string, { games: number; rows: Row[] }> }> }

export const NEEDED_COLUMNS = ['id', 'name', 'mpg', 'games', 'better', 'per100', 'points'];
/** The shape only: the weekly job checks the numbers before it uploads them. */
export function isNeededFile(x: unknown): x is NeededFile {
    const f = x as NeededFile | null;
    if (!Array.isArray(f?.columns) || f.columns.join() !== NEEDED_COLUMNS.join() || !f.seasons || typeof f.seasons !== 'object') return false;
    const seasons = Object.values(f.seasons);
    return seasons.length > 0 && seasons.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s?.through) && !!s.teams && Object.keys(s.teams).length > 0
        && Object.values(s.teams).every((t) => t?.games > 0 && Array.isArray(t.rows) && t.rows.every((r) => Array.isArray(r) && r.length === NEEDED_COLUMNS.length)));
}
export const savedNeeded = async (): Promise<NeededFile> => (await import('../static/mbb-most-needed.json')).default as unknown as NeededFile;
/** Season by season, the weekly file's unless the saved copy runs through a later day: a deploy can carry newer numbers than the last weekly run. */
export const newestSeasons = (saved: NeededFile, weekly: NeededFile): NeededFile => ({
    columns: NEEDED_COLUMNS,
    seasons: { ...saved.seasons, ...Object.fromEntries(Object.entries(weekly.seasons).filter(([season, s]) => !(saved.seasons[season]?.through > s.through))) },
});

/** Undefined: a season or team the file does not have. */
export function neededTeam(file: NeededFile, season: number, teamId: number): NeededTeam | undefined {
    const saved = file.seasons[season], team = saved?.teams[teamId];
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
