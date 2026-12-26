/**
 * The Market column of the GoP vs Polls view of /rankings ('cfb-poll-ratings', ACC-2026-0580): where the betting market has each FBS
 * team, worked out from the closing point spreads of the season so far. python/tools/fit_market_rating.py chose the settings and writes
 * static/market-rating-model.json with their held-out record; `solve` and `marketRatings` repeat that script's steps, so change both
 * together. It reads spreads only, never a result.
 */
import MODEL from '../static/market-rating-model.json';

/** A game between two FBS teams. `spread` is the home team's: -7 is a home favorite by seven. */
export interface MarketLine { season_type: string; week: number; neutral_site: boolean | null; home_team_id: string; away_team_id: string; spread: number | null }
/** The first season with a season of lines behind it; the settings were chosen from here on. */
export const MARKET_FIRST_SEASON = MODEL.train[0];

type Line = MarketLine & { spread: number };
const usable = (lines: readonly MarketLine[]): Line[] => lines.filter((g): g is Line => g.season_type === 'regular' && g.spread !== null);

/** The rating that best explains the lines through `week`: each team pulled to `start` as if by `prior` games, a line k weeks old counting `decay`^k. */
function solve(lines: readonly Line[], week: number, start: (team: string) => number, prior: number, decay: number): Map<string, number> {
    const teams = [...new Set(lines.flatMap((g) => [g.home_team_id, g.away_team_id]))];
    const place = new Map(teams.map((t, i) => [t, i]));
    // the last unknown is the home edge
    const edge = teams.length, n = edge + 1;
    const a = Array.from({ length: n }, () => new Float64Array(n)), b = new Float64Array(n);
    teams.forEach((t, i) => { a[i][i] = prior; b[i] = prior * start(t); });
    a[edge][edge] = MODEL.home_games;
    b[edge] = MODEL.home_games * MODEL.home;
    for (const g of lines) {
        if (g.week > week) continue;
        const weight = decay ** (week - g.week);
        const terms: [number, number][] = [[place.get(g.home_team_id)!, 1], [place.get(g.away_team_id)!, -1], ...(g.neutral_site ? [] : [[edge, 1] as [number, number]])];
        for (const [i, x] of terms) {
            b[i] -= weight * x * g.spread;
            for (const [j, y] of terms) a[i][j] += weight * x * y;
        }
    }
    // Cholesky: every team has its pull, so the matrix is positive definite
    for (let j = 0; j < n; j++) for (let i = j; i < n; i++) {
        let sum = a[i][j];
        for (let k = 0; k < j; k++) sum -= a[i][k] * a[j][k];
        a[i][j] = i === j ? Math.sqrt(sum) : sum / a[j][j];
    }
    for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) b[i] -= a[i][k] * b[k]; b[i] /= a[i][i]; }
    for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) b[i] -= a[k][i] * b[k]; b[i] /= a[i][i]; }
    return new Map(teams.map((t, i) => [t, b[i]]));
}

/** The value below which `share` percent of them lie, between two values where it falls between them (numpy's percentile). */
function percentile(values: readonly number[], share: number): number {
    const sorted = values.toSorted((x, y) => x - y), at = (sorted.length - 1) * share / 100, low = Math.floor(at);
    return sorted[low] + (at - low) * ((sorted[low + 1] ?? sorted[low]) - sorted[low]);
}

/**
 * Each FBS team's rating in points from the lines through `week`; empty without a line this season or a season of them before it. The
 * teams are every one with a line in the season, so one whose first comes after `week` is rated on last season alone. That moves no
 * other team's rating, only the places behind it.
 */
export function marketRatings(season: readonly MarketLine[], before: readonly MarketLine[], week: number): Map<string, number> {
    const now = usable(season), then = usable(before);
    if (!then.length || !now.some((g) => g.week <= week)) return new Map();
    const raw = solve(then, Math.max(...then.map((g) => g.week)), () => 0, MODEL.last_prior, 1);
    const mean = [...raw.values()].reduce((s, v) => s + v, 0) / raw.size;
    const last = new Map([...raw].map(([t, v]) => [t, v - mean]));
    // a team new to the FBS has no last season
    const fresh = percentile([...last.values()], MODEL.new_team);
    return solve(now, week, (t) => MODEL.carry * (last.get(t) ?? fresh), MODEL.prior * MODEL.decay ** week, MODEL.decay);
}

/** Each team's place, 1 the best. */
export const marketRanks = (season: readonly MarketLine[], before: readonly MarketLine[], week: number): Map<string, number> =>
    new Map([...marketRatings(season, before, week)].sort(([, x], [, y]) => y - x).map(([t], i) => [t, i + 1]));
