/**
 * Behind 'cfb-rating-trajectory' (CFBE-4): the college football team-season page's weekly rating chart, from the
 * producer's `cfb_ratings_weekly` release (served as the Data API's `ratings_weekly`). One row per team per
 * `through_week`; `adj_net` is the season-to-date Net Adj EPA/Play (adj_off_epa - adj_def_epa) and `net_rank` its
 * national rank, 1 = best. Nothing is fitted here, only drawn.
 *
 * `through_week` W INCLUDES week W's games: measured 2026-12-01 on the 2026 rows, `games` equals the team's completed
 * FBS-vs-FBS games in weeks <= W on every one of the 1,749 rows. So each point is the rating after that week's games,
 * and the axis says "After week". The last point is the season value the page's TeamCard shows (same number, same rank).
 */
import { formatRank, generateMarginalString } from './misc';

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

/** The columns `retrieveTeamRatingsWeekly` asks for. */
export const RATING_WEEK_COLUMNS = ['through_week', 'games', 'adj_net', 'adj_off_epa', 'adj_def_epa', 'net_rank', 'off_rank', 'def_rank'];

export const TRAJ_W = 480;
export const TRAJ_H = 260;
export const TRAJ_FONT = 13;
// plot box: left for the y labels, top for the rank labels over the highest point, bottom for the x labels and title
const L = 44, R = 12, T = 22, B = 40;

export interface TrajPoint extends RatingWeek { adj_net: number; px: number; py: number }
export interface Trajectory {
    points: TrajPoint[];
    /** the polyline's `points` attribute; one point draws no line */
    line: string;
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
    /** the best (lowest) national rank, the first week it was reached; null when no week has a rank */
    best: TrajPoint | null;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** A step of 1, 2, 2.5 or 5 times a power of ten giving at most ~5 intervals over `span`. */
function niceStep(span: number): number {
    const raw = span / 4;
    const mag = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
}

/**
 * The chart for one team-season: rows with no rating are dropped, the rest sorted by week. Null when no row has a
 * rating (no panel). The x axis runs from week 1 (or the first row, if earlier) to the last row, so a team first rated
 * after week 1 starts to the right and its missing weeks read as missing.
 */
export function ratingTrajectory(rows: RatingWeek[]): Trajectory | null {
    const rated = rows
        .filter((r): r is RatingWeek & { adj_net: number } => r.adj_net != null && Number.isFinite(r.adj_net) && Number.isFinite(r.through_week))
        .toSorted((a, b) => a.through_week - b.through_week);
    if (rated.length === 0) return null;
    const x0 = Math.min(1, rated[0].through_week);
    const x1 = Math.max(rated.at(-1)!.through_week, x0 + 1);
    let lo = Math.min(...rated.map((r) => r.adj_net));
    let hi = Math.max(...rated.map((r) => r.adj_net));
    if (hi - lo < 0.1) { const mid = (hi + lo) / 2; lo = mid - 0.05; hi = mid + 0.05; }
    const step = niceStep(hi - lo);
    // round to the step's grid without float drift (0.30000000000000004)
    const snap = (v: number) => Number(v.toFixed(6));
    const y0 = snap(Math.floor(lo / step) * step);
    const y1 = snap(Math.ceil(hi / step) * step);
    const plotRight = TRAJ_W - R;
    const plotBottom = TRAJ_H - B;
    const px = (w: number) => r1(L + ((w - x0) / (x1 - x0)) * (plotRight - L));
    const py = (v: number) => r1(plotBottom - ((v - y0) / (y1 - y0)) * (plotBottom - T));
    const points = rated.map((r) => ({ ...r, px: px(r.through_week), py: py(r.adj_net) }));
    const yTicks: { v: number; p: number }[] = [];
    for (let v = y0; v <= y1 + step / 2; v = snap(v + step)) yTicks.push({ v, p: py(v) });
    const weeks = Array.from({ length: x1 - x0 + 1 }, (_, i) => x0 + i);
    // every week while they fit; past 16 (a long postseason run) every other one, keeping the last
    const every = weeks.length > 16 ? 2 : 1;
    const xTicks = weeks.filter((w, i) => i % every === 0 || w === x1).map((v) => ({ v, p: px(v) }));
    const ranked = points.filter((p) => p.net_rank != null);
    return {
        points,
        line: points.map((p) => `${p.px},${p.py}`).join(' '),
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
    };
}

export const fmtNet = (v: number | null | undefined) => generateMarginalString(v, 2, 2);
export const fmtRank = (rank: number | null | undefined) => (rank == null ? '' : `#${formatRank(rank)}`);
const withRank = (p: TrajPoint) => (p.net_rank == null ? fmtNet(p.adj_net) : `${fmtNet(p.adj_net)} (${fmtRank(p.net_rank)})`);

/** The point's tooltip: "After week 5: +0.37 Net Adj EPA/Play, #14 nationally, 5 FBS games". */
export function pointTitle(p: TrajPoint): string {
    const rank = p.net_rank == null ? '' : `, ${fmtRank(p.net_rank)} nationally`;
    const games = p.games == null ? '' : `, ${p.games} FBS game${p.games === 1 ? '' : 's'}`;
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
