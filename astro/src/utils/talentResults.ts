/**
 * Recruiting talent against results ('cfb-talent-results'): every FBS team's talent composite beside its opponent-adjusted net EPA a
 * play, the least-squares line through that season's teams, and how far each team finished from it. Pure, with the geometry of a
 * server-drawn SVG, so nothing shifts and no script loads.
 */
import { numberOrNull } from './numberDisplay';

export const TALENT_FIRST_SEASON = 2004;
/** Fewer teams than this is a season that has not started: no line. */
const MIN_TEAMS = 30;
export const TALENT_W = 640;
export const TALENT_H = 420;
const LEFT = 48, RIGHT = 14, TOP = 14, BOTTOM = 40;

export interface TalentTeamRow { team_id: number; talent_composite: number | null }
export interface ResultTeamRow { team_id: number; pos_team: string; net_adj_epa: number | null }
export interface TalentTeam {
    id: number; name: string; talent: number; talentRank: number; net: number; netRank: number;
    /** the line's net EPA a play at his talent, and the result less it */
    expected: number; over: number; x: number; y: number;
}
export interface TalentResults {
    /** most above the line first */
    teams: TalentTeam[];
    /** the share of the spread in results that talent accounts for (r squared) */
    share: number;
    line: { x1: number; y1: number; x2: number; y2: number };
    xTicks: { v: number; x: number }[]; yTicks: { v: number; y: number }[];
    left: number; right: number; top: number; bottom: number;
}

const round1 = (v: number) => Math.round(v * 10) / 10;
const rankOf = (values: readonly number[], v: number) => 1 + values.filter((o) => o > v).length;
function ticks(low: number, high: number, step: number): number[] {
    const out: number[] = [];
    for (let k = Math.ceil(low / step); k <= Math.floor(high / step); k++) out.push(Number((k * step).toFixed(4)));
    return out;
}

/** Null until enough teams have both numbers. A talent of zero is a school whose classes are missing, not one without talent. */
export function talentResults(talent: readonly TalentTeamRow[], results: readonly ResultTeamRow[]): TalentResults | null {
    const by = new Map(talent.map((t) => [Number(t.team_id), numberOrNull(t.talent_composite)]));
    const both = results.flatMap((r) => {
        const t = by.get(Number(r.team_id)) ?? null, net = numberOrNull(r.net_adj_epa);
        return t !== null && t > 0 && net !== null ? [{ id: Number(r.team_id), name: r.pos_team, talent: t, net }] : [];
    });
    if (both.length < MIN_TEAMS) return null;
    const n = both.length, xs = both.map((t) => t.talent), ys = both.map((t) => t.net);
    const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    let sxx = 0, sxy = 0, syy = 0;
    for (const t of both) { sxx += (t.talent - mx) ** 2; sxy += (t.talent - mx) * (t.net - my); syy += (t.net - my) ** 2; }
    if (sxx === 0 || syy === 0) return null;
    const slope = sxy / sxx, at = (v: number) => my + slope * (v - mx);
    const lowX = Math.floor(Math.min(...xs) / 100) * 100, highX = Math.ceil(Math.max(...xs) / 100) * 100;
    const lowY = Math.floor(Math.min(...ys) / 0.1) * 0.1, highY = Math.ceil(Math.max(...ys) / 0.1) * 0.1;
    const right = TALENT_W - RIGHT, bottom = TALENT_H - BOTTOM;
    const x = (v: number) => round1(LEFT + ((v - lowX) / (highX - lowX)) * (right - LEFT));
    const y = (v: number) => round1(TOP + ((highY - v) / (highY - lowY)) * (bottom - TOP));
    const teams = both.map((t): TalentTeam => ({
        ...t, talentRank: rankOf(xs, t.talent), netRank: rankOf(ys, t.net), expected: at(t.talent), over: t.net - at(t.talent), x: x(t.talent), y: y(t.net),
    })).sort((a, b) => b.over - a.over || a.name.localeCompare(b.name));
    const ends = [Math.min(...xs), Math.max(...xs)];
    return {
        teams, share: (sxy * sxy) / (sxx * syy),
        line: { x1: x(ends[0]), y1: y(at(ends[0])), x2: x(ends[1]), y2: y(at(ends[1])) },
        xTicks: ticks(lowX, highX, 200).map((v) => ({ v, x: x(v) })), yTicks: ticks(lowY, highY, 0.2).map((v) => ({ v, y: y(v) })),
        left: LEFT, right, top: TOP, bottom,
    };
}
