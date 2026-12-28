/**
 * Behind 'cfb-rating-trajectory' (CFBE-4): the college football team-season page's weekly rating chart, from the
 * producer's `cfb_ratings_weekly` release (served as the Data API's `ratings_weekly`). One row per team per
 * `through_week`; `adj_net` is the season-to-date Net Adj EPA/Play (adj_off_epa - adj_def_epa) and `net_rank` its
 * national rank, 1 = best. Nothing is fitted here, only drawn.
 *
 * `through_week` W INCLUDES week W's games: measured 2026-12-01 on the 2026 rows, `games` equals the team's completed
 * FBS-vs-FBS games in weeks <= W on every one of the 1,749 rows. So each point is the rating after that week's games,
 * and the axis says "After week". On 2026-12-01 the last point matched the season Net Adj EPA/Play and rank the page's
 * TeamCard reads from team_summaries (Alabama, Georgia, Ohio State); the two are separate tables, so that is a check, not a rule.
 *
 * 'nfl-rating-trajectory': the NFL team-season page draws the same chart from nfl-data's weekly ratings (served as
 * nfl/ratings_weekly), which differ in three ways, read 2026-12-12: a team is keyed by its nflverse abbreviation
 * (utils/teams.ts nflverseTeamAbbr), the week is `as_of_week`, and as_of_week W holds the games BEFORE week W (Kansas
 * City 2026: as_of_week 2 has 1 game, 5 and 6 both 4 around the week-5 bye). Postseason games count through the
 * conference championships: the last as_of_week is the Super Bowl's, so no row holds it (Seattle 2025 played 20 games,
 * its last row has 19). So `nflRatingWeeks` turns as_of_week W into through_week W - 1 and the axis says "After week" here too.
 * A team out of the playoffs keeps a row each postseason week, its rating moving as its opponents' games add up.
 * Unlike the college rows, the NFL's last regular-season row is NOT the page's season number: against nfl/team_summaries'
 * net_adj_epa (2025, as_of_week 19 vs the season row, 32 teams) it correlates 0.96 on a narrower scale (SD 0.098 vs
 * 0.154) and gives the same rank for 7 of 32, so the panel says so.
 */
import { formatRank, generateMarginalString } from './misc';
import type { League } from './league';

/** One team-week row of `ratings_weekly`, the columns the chart reads. */
export interface RatingWeek {
    through_week: number;
    games: number | null;
    adj_net: number | null;
    adj_off_epa: number | null;
    adj_def_epa: number | null;
    net_rank: number | null;
    off_rank: number | null;
    def_rank: number | null;
}

/** The columns of both leagues' weekly ratings; the college read adds the per-drive ranks (utils/ratingsShelf.ts). */
export const RATING_WEEK_COLUMNS = ['through_week', 'games', 'adj_net', 'adj_off_epa', 'adj_def_epa', 'net_rank', 'off_rank', 'def_rank'];
/** The NFL table's: its week column is as_of_week (see the header). */
export const NFL_RATING_WEEK_COLUMNS = ['as_of_week', ...RATING_WEEK_COLUMNS.slice(1)];

/** NFL rows to the chart's: as_of_week W (ratings before week W's games) is the rating after week W - 1. */
export const nflRatingWeeks = (rows: (Omit<RatingWeek, 'through_week'> & { as_of_week: number })[]): RatingWeek[] =>
    rows.map(({ as_of_week, ...r }) => ({ ...r, through_week: as_of_week - 1 }));

// 420 wide so the 14-unit labels still read at ~11px in a phone's ~340px panel
export const TRAJ_W = 420;
export const TRAJ_H = 250;
export const TRAJ_FONT = 14;
// plot box: left for the y labels, top for the rank labels over the highest point, bottom for the x labels and title
const L = 46, R = 12, T = 22, B = 42;

export interface TrajPoint extends RatingWeek {
    adj_net: number; px: number; py: number;
    /** the rank label's baseline: under a dip (the point below its neighbours' mean) it goes below, off the line */
    ly: number;
}
export interface Trajectory {
    points: TrajPoint[];
    /** one polyline `points` attribute per run of consecutive weeks: a missing week breaks the line; a lone week draws none */
    runs: string[];
    xTicks: { v: number; p: number }[];
    yTicks: { v: number; p: number }[];
    /** the zero line's y, when 0 is inside the y range */
    zero: number | null;
    plotBottom: number;
    plotLeft: number;
    plotRight: number;
    last: TrajPoint;
    high: TrajPoint;
    low: TrajPoint;
    /** the best (lowest) rank (national in college, league-wide in the NFL), the first week it was reached; null when no week has a rank */
    best: TrajPoint | null;
    /** label every Nth week's rank (the last always): 2 once a week is under 26 units wide (a 13-week season is ~28), so "#104"s do not collide */
    rankEvery: number;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * A step of 1, 2 or 5 times a power of ten (never under 0.05) giving at most ~5 intervals over `span`. No 2.5: its
 * ticks (0.125, 0.175) would print to two decimals as values they are not.
 */
function niceStep(span: number): number {
    const raw = span / 4;
    const mag = 10 ** Math.floor(Math.log10(raw));
    return Math.max(0.05, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw)!);
}

/**
 * The chart for one team-season: rows with no rating are dropped, the rest sorted by week. Null when no row has a
 * rating (no panel). The x axis runs from week 1 (or the first row, if earlier) to the last row, so a team first rated
 * after week 1 starts to the right and its missing weeks read as missing.
 */
export function ratingTrajectory(rows: RatingWeek[]): Trajectory | null {
    // one row per week (a repeated week keeps its last row), in week order
    const byWeek = new Map(rows
        .filter((r): r is RatingWeek & { adj_net: number } => r.adj_net != null && Number.isFinite(r.adj_net) && Number.isFinite(r.through_week))
        .map((r) => [r.through_week, r]));
    const rated = [...byWeek.values()].toSorted((a, b) => a.through_week - b.through_week);
    if (rated.length === 0) return null;
    const x0 = Math.min(1, rated[0].through_week);
    const x1 = Math.max(rated.at(-1)!.through_week, x0 + 1);
    const lo = Math.min(...rated.map((r) => r.adj_net));
    const hi = Math.max(...rated.map((r) => r.adj_net));
    // a narrow season still gets a step of at least 0.05, so its wiggles are not blown up into cliffs
    const step = niceStep(Math.max(hi - lo, 0.1));
    // round to the step's grid without float drift (0.3 / 0.1 = 2.9999999999999996 would floor a band too low)
    const snap = (v: number) => Number(v.toFixed(6));
    // the floor sits at least a quarter step under the lowest point, so a rank label fits under the season low
    let y0 = snap(Math.floor(snap((lo - step / 4) / step)) * step);
    let y1 = snap(Math.ceil(snap(hi / step)) * step);
    // a perfectly flat season on a tick: one band either side, the line across the middle
    if (y1 === y0) { y0 = snap(y0 - step); y1 = snap(y1 + step); }
    const plotRight = TRAJ_W - R;
    const plotBottom = TRAJ_H - B;
    // half a week of inset at each end: the first week's label clears the lowest y label, and no dot sits on the edge
    const slot = (plotRight - L) / (x1 - x0 + 1);
    const px = (w: number) => r1(L + (w - x0 + 0.5) * slot);
    const py = (v: number) => r1(plotBottom - ((v - y0) / (y1 - y0)) * (plotBottom - T));
    const placed = rated.map((r) => ({ ...r, px: px(r.through_week), py: py(r.adj_net) }));
    const points = placed.map((p, i) => {
        const near = [placed[i - 1], placed[i + 1]].filter((n) => n !== undefined);
        // svg y grows downward: a dip has its neighbours' mean y above (smaller than) its own
        const dip = near.length > 0 && near.reduce((a, n) => a + n.py, 0) / near.length < p.py;
        // below the point only while it clears the x labels (their tops sit ~4 units under the plot)
        const below = r1(p.py + TRAJ_FONT + 4);
        return { ...p, ly: dip && below <= plotBottom + 2 ? below : r1(p.py - 8) };
    });
    const yTicks: { v: number; p: number }[] = [];
    for (let v = y0; v <= y1 + step / 2; v = snap(v + step)) yTicks.push({ v, p: py(v) });
    const weeks = Array.from({ length: x1 - x0 + 1 }, (_, i) => x0 + i);
    // every week while they fit; past 16 (a long postseason run) every other one, keeping the last
    const every = weeks.length > 16 ? 2 : 1;
    const xTicks = weeks.filter((w, i) => i % every === 0 || w === x1).map((v) => ({ v, p: px(v) }));
    const ranked = points.filter((p) => p.net_rank != null);
    const runs: TrajPoint[][] = [];
    for (const p of points) {
        const run = runs.at(-1);
        if (run && p.through_week === run.at(-1)!.through_week + 1) run.push(p); else runs.push([p]);
    }
    return {
        points,
        runs: runs.filter((r) => r.length > 1).map((r) => r.map((p) => `${p.px},${p.py}`).join(' ')),
        xTicks,
        yTicks,
        zero: y0 < 0 && y1 > 0 ? py(0) : null,
        plotBottom,
        plotLeft: L,
        plotRight,
        last: points.at(-1)!,
        // ties go to the earliest week
        high: points.reduce((a, b) => (b.adj_net > a.adj_net ? b : a)),
        low: points.reduce((a, b) => (b.adj_net < a.adj_net ? b : a)),
        best: ranked.length ? ranked.reduce((a, b) => (b.net_rank! < a.net_rank! ? b : a)) : null,
        rankEvery: slot < 26 ? 2 : 1,
    };
}

export const fmtNet = (v: number | null | undefined) => generateMarginalString(v, 2, 2);
export const fmtRank = (rank: number | null | undefined) => (rank == null ? '—' : `#${formatRank(rank)}`);
/** a table cell: a missing value is a dash, as a missing rank is */
export const fmtCell = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? '—' : fmtNet(v));
const withRank = (p: TrajPoint) => (p.net_rank == null ? fmtNet(p.adj_net) : `${fmtNet(p.adj_net)} (${fmtRank(p.net_rank)})`);

/** The point's tooltip: "After week 5: +0.37 Net Adj EPA/Play, #14 nationally, 5 FBS games" (NFL: "#4 in the NFL, 5 games"). */
export function pointTitle(p: TrajPoint, league: League = 'cfb'): string {
    const nfl = league === 'nfl';
    const rank = p.net_rank == null ? '' : `, ${fmtRank(p.net_rank)} ${nfl ? 'in the NFL' : 'nationally'}`;
    const games = p.games == null ? '' : `, ${p.games} ${nfl ? '' : 'FBS '}game${p.games === 1 ? '' : 's'}`;
    return `After week ${p.through_week}: ${fmtNet(p.adj_net)} Net Adj EPA/Play${rank}${games}`;
}

/** The chart in words, for the visible summary and the SVG's <desc>. */
export function trajectorySummary(team: string, t: Trajectory): string {
    const first = t.points[0];
    const now = `${team}'s Net Adj EPA/Play is ${withRank(t.last)} after week ${t.last.through_week}`;
    if (t.points.length === 1) return `${now}, its only rated week so far.`;
    const from = `, from ${withRank(first)} after week ${first.through_week}`;
    const range = ` Season high ${fmtNet(t.high.adj_net)} after week ${t.high.through_week}; low ${fmtNet(t.low.adj_net)} after week ${t.low.through_week}`;
    const best = t.best ? `; best rank ${fmtRank(t.best.net_rank)} after week ${t.best.through_week}` : '';
    return `${now}${from}.${range}${best}.`;
}
