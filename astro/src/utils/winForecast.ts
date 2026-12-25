/**
 * How many games a college team will win (/win-totals, 'cfb-win-totals'), and the ratings and chances behind it, which the win path uses too.
 * After a week every game left is priced by the site's pregame model (utils/whatIf.ts) on ratings that lean on last season's final one while
 * this season's is young. A team rated too high is rated too high in every game, so a team's games share one error: without it the page would
 * say 85% where 80% happened. python/tools/fit_win_chances.py fits that error for each week, scores it on seasons it never saw and writes
 * static/win-chances-model.json. `blendedWeeks`, `winChances` and `likelyRange` repeat that script's steps, so change both together.
 */
import MODEL from '../static/win-chances-model.json';
import { SDV_RATINGS_PREDICTION_CONFIG } from '../resources/sdv/predictions';
import { FCS_CHANCE, regularGames, type BowlScheduleRow } from './bowlEligibility';
import { winChance, type RatedTeam } from './whatIf';

/** The schedule table names conference title games from this season; before it one would count as a game left. */
export const TOTALS_FIRST_SEASON = 2022;
export const WIN_RECORD = { from: MODEL.holdout[0], through: MODEL.holdout[1], skipped: MODEL.skipped, ...MODEL.record };
/** The share of the chance a likely range holds. */
export const LIKELY = MODEL.likely;
/** The wins a reader can ask about, and the number the page opens on. */
export const WIN_CHOICES = Array.from({ length: 12 }, (_, i) => i + 1);
export const DEFAULT_WINS = 8;

export interface WeekRatingRow { team_id: number | string; through_week: number; games: number | null; adj_net: number | null }
type Site = 'home' | 'away' | 'neutral';

/** A season's last rated week, by team. */
export function finalRatings(rows: readonly WeekRatingRow[]): Map<string, number> {
    const rated = rows.filter((r) => r.adj_net !== null);
    const last = Math.max(...rated.map((r) => Number(r.through_week)));
    return new Map(rated.filter((r) => Number(r.through_week) === last).map((r) => [String(r.team_id), Number(r.adj_net)]));
}

/** Every team's forecast rating before the season (week 0) and after each rated week. */
export function blendedWeeks(rows: readonly WeekRatingRow[], before: readonly WeekRatingRow[], teams: readonly Omit<RatedTeam, 'rating'>[]): Map<number, RatedTeam[]> {
    const prior = finalRatings(before);
    const byWeek = new Map<number, Map<string, WeekRatingRow>>([[0, new Map()]]);
    for (const r of rows) {
        if (r.adj_net === null) continue;
        const week = Number(r.through_week);
        byWeek.set(week, (byWeek.get(week) ?? new Map<string, WeekRatingRow>()).set(String(r.team_id), r));
    }
    return new Map([...byWeek].sort(([a], [b]) => a - b).map(([week, now]) => [week, teams.map((t): RatedTeam => {
        const r = now.get(t.id), games = Number(r?.games ?? 0);
        return { ...t, rating: (Number(r?.adj_net ?? 0) * games + MODEL.prior_games * (prior.get(t.id) ?? MODEL.new_team)) / (games + MODEL.prior_games) };
    })]));
}

/** One game's chance, on its own. */
export const gameChance = (team: RatedTeam, opponent: RatedTeam | undefined, site: Site): number => (opponent ? winChance(team.rating, opponent.rating, site) : FCS_CHANCE);

const { net_points_scale: SCALE } = SDV_RATINGS_PREDICTION_CONFIG.cfb!;
/** Each game's chance under each size of the shared error, `[error][game]`. */
export function sharedChances(team: RatedTeam, games: readonly { opponent: RatedTeam | undefined; site: Site }[], week: number): number[][] {
    const sd = MODEL.sd_by_week[week] ?? 0;
    return (sd ? MODEL.shifts : [0]).map((z) => {
        const shifted = { ...team, rating: team.rating + (z * sd) / SCALE };
        return games.map((g) => gameChance(shifted, g.opponent, g.site));
    });
}
/** The chance of each number of wins from 0 up. */
export function winChances(shared: readonly (readonly number[])[]): number[] {
    const size = shared[0].length + 1, total = Array.from({ length: size }, () => 0);
    for (const chances of shared) {
        const dist = Array.from({ length: size }, (_, i): number => (i ? 0 : 1));
        chances.forEach((p, played) => {
            for (let w = played + 1; w >= 0; w--) dist[w] = dist[w] * (1 - p) + (w ? dist[w - 1] * p : 0);
        });
        dist.forEach((d, w) => { total[w] += d / shared.length; });
    }
    return total;
}
/** The fewest totals in a row that hold MODEL.likely of the chance; of several as short, the likeliest. */
export function likelyRange(dist: readonly number[]): [number, number] {
    for (let width = 1; width <= dist.length; width++) {
        let best = -1, low = 0;
        for (let i = 0; i + width <= dist.length; i++) {
            const inside = dist.slice(i, i + width).reduce((a, b) => a + b, 0);
            if (inside > best + 1e-12) { best = inside; low = i; }
        }
        if (best >= LIKELY - 1e-9) return [low, low + width - 1];
    }
    return [0, dist.length - 1];
}

export interface KeyGame { gameId: string; week: number; site: Site; opponent: { id: string; name: string }; /** the chance of the wins asked about after winning it, less after losing it */ swing: number }
export interface WinTeam {
    id: string; name: string; conference: string | null;
    wins: number; losses: number; left: number;
    projected: number; range: [number, number];
    /** the chance of at least the wins asked about */
    chance: number;
    /** the game left that should move it most, by its swing and how open its own result is; null once it is settled */
    key: KeyGame | null;
    /** wins at the end of the regular season; null while it is being played */
    final: number | null;
}
export interface WinBoard { week: number; /** newest first */ weeks: number[]; wins: number; over: boolean; teams: WinTeam[] }

export interface WinScheduleRow extends BowlScheduleRow { home_team: string | null; away_team: string | null }

/**
 * Every team after a week. Without one asked for: the newest that has games left, or the forecast from before the season once it is over.
 * `ratings` is blendedWeeks'.
 */
export function winBoard(rows: readonly WinScheduleRow[], ratings: ReadonlyMap<number, readonly RatedTeam[]>, asked: { week: number | null; wins: number }, now: number): WinBoard | null {
    const games = regularGames(rows, now);
    if (!games.length) return null;
    const over = games.every((g) => g.completed);
    const played = (g: WinScheduleRow, week: number) => g.completed === true && Number(g.week) <= week;
    const weeks = [...ratings.keys()].filter((w) => games.some((g) => !played(g, w))).sort((a, b) => b - a);
    if (!weeks.length) return null;
    const week = asked.week !== null && weeks.includes(asked.week) ? asked.week : over ? Math.min(...weeks) : weeks[0];
    const { wins } = asked, teams = ratings.get(week)!;
    const rated = new Map(teams.map((t) => [t.id, t]));
    const mine = new Map(teams.map((t) => [t.id, [] as { row: WinScheduleRow; home: boolean }[]]));
    for (const row of games) {
        mine.get(String(row.home_id))?.push({ row, home: true });
        mine.get(String(row.away_id))?.push({ row, home: false });
    }
    const board = teams.filter((t) => mine.get(t.id)!.length).map((t): WinTeam => {
        const all = mine.get(t.id)!;
        const won = (g: (typeof all)[number]) => (Number(g.row.home_points) > Number(g.row.away_points)) === g.home;
        const before = all.filter((g) => played(g.row, week)), have = before.filter(won).length;
        const left = all.filter((g) => !played(g.row, week)).map((g) => {
            const id = String(g.home ? g.row.away_id : g.row.home_id), site: Site = g.row.neutral_site ? 'neutral' : g.home ? 'home' : 'away';
            return { row: g.row, id, site, opponent: rated.get(id), name: (g.home ? g.row.away_team : g.row.home_team) ?? '' };
        });
        const shared = sharedChances(t, left, week), dist = winChances(shared);
        const reach = (d: readonly number[], n: number) => d.slice(Math.max(0, n)).reduce((a, b) => a + b, 0);
        const chance = have >= wins ? 1 : have + left.length < wins ? 0 : reach(dist, wins - have);
        let key: KeyGame | null = null, most = 0;
        if (chance > 0 && chance < 1) for (const [i, g] of left.entries()) {
            // winning a game also says something about the shared error, so each error keeps the weight the result gives it
            let win = 0, lose = 0, pWin = 0;
            for (const chances of shared) {
                const rest = winChances([chances.filter((_, j) => j !== i)]), p = chances[i];
                win += p * reach(rest, wins - have - 1); lose += (1 - p) * reach(rest, wins - have); pWin += p;
            }
            const swing = win / pWin - lose / (shared.length - pWin);
            // a loss to a weak team would say most, but it seldom happens: weigh the swing by the spread of the result
            const chanceOf = pWin / shared.length, moves = swing * Math.sqrt(chanceOf * (1 - chanceOf));
            if (moves > most) { most = moves; key = { gameId: String(g.row.game_id), week: Number(g.row.week), site: g.site, opponent: { id: g.id, name: g.name }, swing }; }
        }
        const [low, high] = likelyRange(dist);
        return {
            id: t.id, name: t.name, conference: t.conference, wins: have, losses: before.length - have, left: left.length,
            projected: have + dist.reduce((sum, p, n) => sum + p * n, 0), range: [have + low, have + high], chance, key, final: over ? all.filter(won).length : null,
        };
    });
    return { week, weeks, wins, over, teams: board.sort((a, b) => b.projected - a.projected || a.name.localeCompare(b.name)) };
}
