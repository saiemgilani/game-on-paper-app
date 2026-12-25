/**
 * Passing, rushing and receiving yards a college team and its main players should gain in a game (/yards, 'cfb-yards-projections'): a port of
 * sportsdataverse-py's `project_cfb_yards` (sportsdataverse/cfb/cfb_yards_projection.py). A team's yards come from its own average, what its
 * opponent has allowed, the gap between their ratings and home field; its players split them by their recent share of the passes, carries or
 * catches. A game is projected from the games before it and the ratings through the week before, so a past week shows what this would have
 * said then. static/yards-projection-model.json is that package's own model file: change the method there first, then here.
 */
import MODEL from '../static/yards-projection-model.json';

/** The model was fitted on the seasons before this one. */
export const YARDS_FIRST_SEASON = Math.max(...MODEL.trained_seasons) + 1;
/** Earlier games a team, and its opponent, need before they are projected. */
export const YARDS_MIN_GAMES = 3;

const CATEGORIES = ['passing', 'rushing', 'receiving'] as const;
export type YardsCategory = (typeof CATEGORIES)[number];
type TeamStat = 'passing_yards' | 'rushing_yards';
/** The team number a category's players split, and the smallest share of the team's season that is projected. */
const OF: Record<YardsCategory, { team: TeamStat; share: number }> = {
    passing: { team: 'passing_yards', share: 0.25 },
    rushing: { team: 'rushing_yards', share: 0.1 },
    receiving: { team: 'passing_yards', share: 0.1 },
};

export const YARDS_VIEWS = [
    { key: 'team-passing', label: 'Team passing', stat: 'passing_yards', players: null },
    { key: 'team-rushing', label: 'Team rushing', stat: 'rushing_yards', players: null },
    { key: 'passers', label: 'Passers', stat: 'passing_yards', players: 'passing' },
    { key: 'runners', label: 'Runners', stat: 'rushing_yards', players: 'rushing' },
    { key: 'receivers', label: 'Receivers', stat: 'passing_yards', players: 'receiving' },
] as const satisfies { key: string; label: string; stat: TeamStat; players: YardsCategory | null }[];
export type YardsView = (typeof YARDS_VIEWS)[number];

export interface YardsGameRow {
    game_id: number | string; week: number | null; season_type_id: number | null; start_date: string | null; completed: boolean | null; neutral_site: boolean | null;
    home_id: number | string | null; home_team: string | null; home_conference?: string | null;
    away_id: number | string | null; away_team: string | null; away_conference?: string | null;
}
export interface YardsRatingRow { team_id: number | string; through_week: number; adj_net: number | null }
/** One player's line in one game. `volume` is attempts, carries or catches. */
export interface YardsLineRow { game_id: number | string; team_id: number | string; athlete_id: number | string; athlete_name: string | null; volume: number; yards: number }
export type YardsLines = Record<YardsCategory, YardsLineRow[]>;

type Line = { volume: number; yards: number };
type Lines = Record<YardsCategory, Map<number, Line>>;
interface Side { id: string; name: string; conference: string | null }
/** One team's side of a game. */
interface TeamGame {
    gameId: string; week: number; team: Side; opponent: Side; home: 1 | 0 | -1;
    regular: boolean; rating: number | null; opponentRating: number | null;
    lines: Lines;
    /** null unless both teams' box scores are complete */
    totals: Record<TeamStat, number> | null;
}
/** A team-game that can be projected, with only the games before it. */
interface Projectable { game: TeamGame; own: readonly TeamGame[]; allowed: readonly TeamGame[] }

export interface YardsLine {
    /** a player's id and name; null on a team's line */
    player: { id: number; name: string } | null;
    team: Side; opponent: Side; site: 'home' | 'away' | 'neutral'; gameId: string;
    average: number; projection: number; low: number; high: number;
    /** what he or the team gained; null before the game, or without a line in it */
    actual: number | null;
    /** the game has been played and its box score is in */
    played: boolean;
}
export interface YardsBoard {
    week: number;
    /** newest first */
    weeks: number[];
    /** the week a bare address opens on */
    opening: number;
    lines: YardsLine[];
    /** of the lines with a result, how many landed in their range; null before any has one */
    record: { inside: number; of: number } | null;
}

const DAY_MS = 86_400_000;
const sum = (list: Iterable<number>) => { let total = 0; for (const n of list) total += n; return total; };
const none = (): Lines => ({ passing: new Map(), rushing: new Map(), receiving: new Map() });

/** A game's lines, by game and team. */
function byTeam(rows: YardsLines): Map<string, Lines> {
    const out = new Map<string, Lines>();
    for (const category of CATEGORIES) for (const r of rows[category]) {
        const key = `${r.game_id}:${r.team_id}`, lines = out.get(key) ?? none();
        lines[category].set(Number(r.athlete_id), { volume: r.volume, yards: r.yards });
        out.set(key, lines);
    }
    return out;
}

/** Both sides of every game in kickoff order, the two sides of a game together. */
function teamGames(schedule: readonly YardsGameRow[], rows: YardsLines, ratings: readonly YardsRatingRow[], now: number): [TeamGame, TeamGame][] {
    const boxes = byTeam(rows), rated = new Map(ratings.map((r) => [`${r.team_id}:${r.through_week}`, r.adj_net]));
    const games = schedule.filter((g) => g.week !== null && g.start_date !== null && g.home_id !== null && g.away_id !== null
        // never played: a canceled game stays unfinished
        && (g.completed || Date.parse(g.start_date) >= now - DAY_MS));
    games.sort((a, b) => Date.parse(a.start_date!) - Date.parse(b.start_date!) || Number(a.game_id) - Number(b.game_id));
    return games.map((g) => {
        const week = Number(g.week);
        const sides = [
            { id: String(g.home_id), name: g.home_team ?? '', conference: g.home_conference ?? null },
            { id: String(g.away_id), name: g.away_team ?? '', conference: g.away_conference ?? null },
        ];
        const lines = sides.map((s) => boxes.get(`${g.game_id}:${s.id}`) ?? none());
        // a box score missing a category for either team is not a real zero
        const complete = g.completed === true && lines.every((l) => CATEGORIES.every((c) => l[c].size > 0));
        const side = (at: 0 | 1): TeamGame => {
            const other = at ? 0 : 1, yards = (c: YardsCategory) => sum([...lines[at][c].values()].map((l) => l.yards));
            return {
                gameId: String(g.game_id), week, team: sides[at], opponent: sides[other], home: g.neutral_site ? 0 : at ? -1 : 1, regular: g.season_type_id === 2,
                // only FBS teams are rated
                rating: rated.get(`${sides[at].id}:${week - 1}`) ?? null, opponentRating: rated.get(`${sides[other].id}:${week - 1}`) ?? null,
                lines: lines[at], totals: complete ? { passing_yards: yards('passing'), rushing_yards: yards('rushing') } : null,
            };
        };
        return [side(0), side(1)];
    });
}

function projectable(games: readonly [TeamGame, TeamGame][]): Projectable[] {
    const own = new Map<string, TeamGame[]>(), allowed = new Map<string, TeamGame[]>(), out: Projectable[] = [];
    for (const pair of games) {
        for (const game of pair) {
            const before = { own: own.get(game.team.id) ?? [], allowed: allowed.get(game.opponent.id) ?? [] };
            if (game.regular && game.rating !== null && game.opponentRating !== null && Math.min(before.own.length, before.allowed.length) >= YARDS_MIN_GAMES) out.push({ game, own: [...before.own], allowed: [...before.allowed] });
        }
        for (const game of pair) if (game.totals) {
            own.set(game.team.id, [...(own.get(game.team.id) ?? []), game]);
            allowed.set(game.opponent.id, [...(allowed.get(game.opponent.id) ?? []), game]);
        }
    }
    return out;
}

function teamYards({ game, own, allowed }: Projectable, stat: TeamStat): number {
    const { prior_games: prior, league_average: league, coef } = MODEL.team[stat];
    const average = (games: readonly TeamGame[]) => (sum(games.map((g) => g.totals![stat])) + prior * league) / (games.length + prior);
    return sum([1, average(own), average(allowed), game.rating! - game.opponentRating!, game.home].map((x, i) => x * coef[i]));
}

/** The projected players of a team in a category: those with a line in one of its last two games and a large enough share of its season. */
function playerYards({ own }: Projectable, category: YardsCategory, team: number): { id: number; average: number; projection: number }[] {
    const { decay, other_volume: others, prior_volume: prior, yards_per_try: typical } = MODEL.player[category].split;
    const games = own.map((g) => g.lines[category]), ids = [...new Set(games.flatMap((g) => [...g.keys()]))];
    const players = ids.map((id) => {
        const lines = games.map((g) => g.get(id));
        return {
            id, volume: sum(lines.map((l) => l?.volume ?? 0)), yards: sum(lines.map((l) => l?.yards ?? 0)),
            recent: sum(lines.map((l, i) => (l?.volume ?? 0) * decay ** (lines.length - 1 - i))), lately: lines.slice(-2).some((l) => l !== undefined),
        };
    });
    const season = Math.max(sum(players.map((p) => p.volume)), 1), total = sum(players.map((p) => p.recent)) + others;
    const parts = players.map((p) => (p.recent / total) * Math.max((p.yards + prior * typical) / (p.volume + prior), 0));
    const all = sum(parts) + (others / total) * typical;
    // ESPN gives a team line (kneel-downs, spikes) an id below zero
    return players.flatMap((p, i) => (p.id > 0 && p.lately && p.volume / season >= OF[category].share ? [{ id: p.id, average: p.yards / own.length, projection: (team * parts[i]) / all }] : []));
}

interface Band { mid: number[]; lo: number[]; hi: number[] }
/** The value of `ys` at `x`, on straight lines between the points and flat past the ends. */
function interpolate(x: number, xs: readonly number[], ys: readonly number[]): number {
    const at = xs.findIndex((v) => v >= x);
    if (at === 0) return ys[0];
    if (at < 0) return ys[ys.length - 1];
    return ys[at - 1] + ((ys[at] - ys[at - 1]) * (x - xs[at - 1])) / (xs[at] - xs[at - 1]);
}
const range = (x: number, band: Band) => ({ low: x + interpolate(x, band.mid, band.lo), high: x + interpolate(x, band.mid, band.hi) });
/** Halves go to the even number, as numpy rounds them. */
const roundEven = (x: number) => { const down = Math.floor(x); return x - down === 0.5 ? down + (down % 2 ? 1 : 0) : Math.round(x); };

/** Fewest team-games in a week the page opens on by itself: the season ends on title games and Army-Navy. */
const FULL_WEEK = 40;
/** The newest full week, else the newest, from the week of every team-game that can be projected. */
export function openingWeek(weeks: readonly number[]): number {
    const full = weeks.filter((w) => weeks.filter((x) => x === w).length >= FULL_WEEK);
    return Math.max(...(full.length ? full : weeks));
}

/** One week's projections, most yards first. Without a week asked for, the newest full one. Null when none can be projected. */
export function yardsBoard(schedule: readonly YardsGameRow[], rows: YardsLines, ratings: readonly YardsRatingRow[], view: YardsView, asked: number | null, now: number): YardsBoard | null {
    const all = projectable(teamGames(schedule, rows, ratings, now)), weeks = [...new Set(all.map((p) => p.game.week))].sort((a, b) => b - a);
    if (!weeks.length) return null;
    const opening = openingWeek(all.map((p) => p.game.week));
    const week = asked !== null && weeks.includes(asked) ? asked : opening;
    const names = new Map(CATEGORIES.flatMap((c) => rows[c].map((r) => [Number(r.athlete_id), r.athlete_name ?? ''])));
    const lines = all.filter((p) => p.game.week === week).flatMap((p): YardsLine[] => {
        const { game } = p, yards = teamYards(p, view.stat), category = view.players;
        const shared = { team: game.team, opponent: game.opponent, site: game.home ? (game.home > 0 ? 'home' as const : 'away' as const) : 'neutral' as const, gameId: game.gameId, played: game.totals !== null };
        if (!category) {
            const { low, high } = range(yards, MODEL.team[view.stat].range);
            return [{ ...shared, player: null, average: sum(p.own.map((g) => g.totals![view.stat])) / p.own.length, projection: yards, low: Math.floor(low), high: Math.ceil(high), actual: game.totals?.[view.stat] ?? null }];
        }
        return playerYards(p, category, yards).map(({ id, average, projection }) => {
            const { low, high } = range(projection, MODEL.player[category].range_if_plays);
            return { ...shared, player: { id, name: names.get(id) ?? '' }, average, projection, low: roundEven(low), high: roundEven(high), actual: game.totals ? game.lines[category].get(id)?.yards ?? null : null };
        });
    });
    const done = lines.filter((l) => l.actual !== null), inside = done.filter((l) => l.actual! >= l.low && l.actual! <= l.high).length;
    return { week, weeks, opening, lines: lines.sort((a, b) => b.projection - a.projection), record: done.length ? { inside, of: done.length } : null };
}
