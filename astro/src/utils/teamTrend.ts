/**
 * ACC-2026-0067's trend board ('bball-team-trend'): where a team's record sits against its scoring margin, next to every
 * other team of the board (the league, or a college conference). x is the point margin per game, y the win%, both from the
 * producer's team_luck row (BB-D22); the curve joins each team's producer expectation, exp_wins / games, in x order, so the
 * page evaluates no Pythagorean formula. The team is drawn with its logo; the two teams furthest above the curve and the two
 * furthest below (luck_wins) are labeled. Layout is in viewBox units, so the logo overlay and the labels scale together.
 */
import type { TeamLuckRow } from '../resources/teamSeason';
import { generateMarginalString, ordinal, roundNumber } from './misc';

export const TREND_W = 480;
export const TREND_H = 320;
const L = 40, R = 18, T = 10, B = 34;
export const TREND_FONT = 14;
/** the logo's side in viewBox units */
export const TREND_LOGO = 28;
/** under this many games the note says the line is noisy */
export const TREND_EARLY = 10;

export interface TrendDot {
    id: number;
    abbr: string;
    games: number;
    wins: number;
    losses: number;
    /** margin per game, win%, the producer's expected win% */
    x: number;
    y: number;
    exp: number;
    expWins: number;
    luck: number;
    pbpGames: number | null;
    /** viewBox position of (x, y) and of (x, exp) */
    px: number;
    py: number;
    pe: number;
}
export interface TrendLabel { id: number; text: string; x: number; y: number; anchor: 'start' | 'end' }
export interface Box { x0: number; y0: number; x1: number; y1: number }
export interface TrendBoard {
    dots: TrendDot[];
    team: TrendDot;
    /** the producer's expectation, joined in x order: an SVG polyline's points */
    curve: string;
    labels: TrendLabel[];
    xTicks: { v: number; p: number }[];
    yTicks: { v: number; p: number }[];
    /** rows whose team the league's module does not name, left out */
    dropped: number;
}

const finite = (...v: unknown[]) => v.every((n) => typeof n === 'number' && Number.isFinite(n));
const r1 = (v: number) => Math.round(v * 10) / 10;

/** the luck order: furthest above first; ties: more games, then the lower team id (spec §4) */
const byLuck = (a: TrendDot, b: TrendDot) => b.luck - a.luck || b.games - a.games || a.id - b.id;

export const labelBox = (l: TrendLabel): Box => {
    const w = l.text.length * TREND_FONT * 0.62;
    const x0 = l.anchor === 'start' ? l.x : l.x - w;
    return { x0, y0: l.y - TREND_FONT * 0.8, x1: x0 + w, y1: l.y + TREND_FONT * 0.25 };
};
export const logoBox = (d: TrendDot): Box => ({ x0: d.px - TREND_LOGO / 2, y0: d.py - TREND_LOGO / 2, x1: d.px + TREND_LOGO / 2, y1: d.py + TREND_LOGO / 2 });
export const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * The board for `teamId` over `rows` (already scoped to the board's teams). `abbrOf` names a row's team; a row it cannot name
 * is dropped and counted (logged once). Null when the team has no row or no game: no board.
 */
export function trendBoard(rows: readonly TeamLuckRow[], teamId: number, abbrOf: (id: number) => string | undefined): TrendBoard | null {
    let dropped = 0;
    const dots: Omit<TrendDot, 'px' | 'py' | 'pe'>[] = [];
    for (const r of rows) {
        const id = Number(r.team_id);
        if (!finite(r.games, r.wins, r.losses, r.pts, r.opp_pts, r.exp_wins, r.luck_wins) || r.games <= 0) continue;
        const abbr = abbrOf(id);
        if (!abbr) { dropped++; continue; }
        dots.push({ id, abbr, games: r.games, wins: r.wins, losses: r.losses, x: (r.pts - r.opp_pts) / r.games, y: r.wins / r.games, exp: r.exp_wins / r.games, expWins: r.exp_wins, luck: r.luck_wins, pbpGames: finite(r.pbp_games) ? r.pbp_games : null });
    }
    if (dropped) console.warn(`trend board: ${dropped} team_luck row(s) name no team in the league's module; dropped`);
    if (!dots.some((d) => d.id === teamId)) return null;

    const m = Math.max(...dots.map((d) => Math.abs(d.x)));
    const xStep = m <= 6 ? 2 : m <= 15 ? 5 : 10;
    const xMax = Math.max(xStep, Math.ceil(m / xStep) * xStep);
    let lo = Math.max(0, Math.floor(Math.min(...dots.flatMap((d) => [d.y, d.exp])) * 10) / 10);
    let hi = Math.min(1, Math.ceil(Math.max(...dots.flatMap((d) => [d.y, d.exp])) * 10) / 10);
    if (hi - lo < 0.2) { lo = Math.max(0, lo - 0.1); hi = Math.min(1, hi + 0.1); }
    const yStep = hi - lo <= 0.6 ? 0.1 : 0.2;
    const px = (x: number) => r1(L + ((x + xMax) / (2 * xMax)) * (TREND_W - L - R));
    const py = (y: number) => r1(T + ((hi - y) / (hi - lo)) * (TREND_H - T - B));
    const placed: TrendDot[] = dots.map((d) => ({ ...d, px: px(d.x), py: py(d.y), pe: py(d.exp) }));
    const team = placed.find((d) => d.id === teamId)!;
    const curve = [...placed].sort((a, b) => a.x - b.x || a.id - b.id).map((d) => `${d.px},${d.pe}`).join(' ');

    const ranked = [...placed].sort(byLuck);
    const picks = [...new Set([...ranked.slice(0, 2), ...ranked.slice(-2)])].filter((d) => d.id !== teamId);
    const avoid: Box[] = [logoBox(team)];
    const labels: TrendLabel[] = [];
    for (const d of picks) {
        const at = (dx: number, dy: number): TrendLabel => ({ id: d.id, text: d.abbr, x: r1(d.px + dx), y: r1(d.py + dy), anchor: dx >= 0 ? 'start' : 'end' });
        const tries = [at(6, 4), at(-6, 4), at(6, -8), at(-6, -8), at(6, 16), at(-6, 16), at(0.1, -14), at(0.1, 26)];
        const inside = (b: Box) => b.x0 >= 0 && b.x1 <= TREND_W && b.y0 >= 0 && b.y1 <= TREND_H - B + 8;
        const best = tries.find((t) => inside(labelBox(t)) && !avoid.some((a) => overlaps(a, labelBox(t))))
            // past the plot edge before on top of the logo or another label
            ?? tries.find((t) => !avoid.some((a) => overlaps(a, labelBox(t))))
            ?? tries.find((t) => !overlaps(avoid[0], labelBox(t))) ?? tries[0];
        labels.push(best);
        avoid.push(labelBox(best));
    }
    const xTicks = Array.from({ length: (2 * xMax) / xStep + 1 }, (_, i) => -xMax + i * xStep).map((v) => ({ v, p: px(v) }));
    const yTicks: { v: number; p: number }[] = [];
    for (let v = Math.ceil(lo / yStep - 1e-9) * yStep; v <= hi + 1e-9; v += yStep) yTicks.push({ v: r1(v * 10) / 10, p: py(v) });
    return { dots: placed, team, curve, labels, xTicks, yTicks, dropped };
}

/** College boards show the team's conference by default, `?trend=d1` every Division I team. */
export type TrendScope = 'conference' | 'd1';

/**
 * College: the board's rows. Division I is the teams with a conference row (team_luck also rates D-I's non-D-I opponents);
 * the conference view keeps the team's conference, and falls back to D-I for a team with no conference row.
 */
export function scopeTrendRows(rows: readonly TeamLuckRow[], teams: readonly { team_id: string | number; conference_id: string }[], groups: readonly { group_id: string; short_name: string }[], teamId: number, scope: TrendScope): { rows: TeamLuckRow[]; view: TrendScope; conference: string | null } {
    const confOf = new Map(teams.filter((r) => /^\d+$/.test(String(r.team_id))).map((r) => [Number(r.team_id), String(r.conference_id)]));
    const mine = confOf.get(teamId);
    const inConf = scope === 'conference' && mine !== undefined;
    return {
        rows: rows.filter((r) => (inConf ? confOf.get(Number(r.team_id)) === mine : confOf.has(Number(r.team_id)))),
        view: inConf ? 'conference' : 'd1',
        conference: mine === undefined ? null : groups.find((g) => String(g.group_id) === mine)?.short_name ?? null,
    };
}

const rankText = (rank: number) => `${String(rank).includes('.5') ? 'T-' : ''}${ordinal(Math.floor(rank))}`;

/** "18-6, +4.1 per game. Margin says 16.2 wins (+1.8 above). 9th in adjusted net rating." (spec §2) */
export function trendSentence(d: TrendDot, adjNetRank: number | null | undefined): string {
    const luck = Math.abs(d.luck) < 0.05 ? 'on the line' : `${generateMarginalString(d.luck, 1, 1)} ${d.luck > 0 ? 'above' : 'below'}`;
    const rank = adjNetRank == null ? '' : ` ${rankText(adjNetRank)} in adjusted net rating.`;
    return `${d.wins}-${d.losses}, ${generateMarginalString(d.x, 1, 1)} per game. Margin says ${roundNumber(d.expWins, 1, 1)} wins (${luck}).${rank}`;
}

/** the coverage and early-season notes beside the sentence */
export function trendNotes(d: TrendDot): string[] {
    const out: string[] = [];
    if (d.pbpGames !== null && d.pbpGames < d.games) out.push(`Possessions are published for ${d.pbpGames} of its ${d.games} games.`);
    if (d.games < TREND_EARLY) out.push(`${d.games} games: the margin line is noisy this early.`);
    return out;
}
