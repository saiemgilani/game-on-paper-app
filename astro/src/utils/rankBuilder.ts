/**
 * Build your own ranking (/rankings/build, 'cfb-rank-builder'): four numbers a team, each put on one scale, weighed by the reader. Everything
 * is through the regular season, so a season's bowls can grade the order. The same code runs on the server and in the browser.
 */
import type { RatedTeam } from './whatIf';

export const PARTS = ['results', 'schedule', 'efficiency', 'margin'] as const;
export type Part = (typeof PARTS)[number];
export type Weights = Record<Part, number>;
export const PART_NAMES: Record<Part, string> = { results: 'Results', schedule: 'Schedule', efficiency: 'Efficiency', margin: 'Margin' };
export const EVEN: Weights = { results: 25, schedule: 25, efficiency: 25, margin: 25 };
export const RANK_FIRST_SEASON = 2004;
/** A blowout counts as four touchdowns at most. */
export const MARGIN_CAP = 28;

export interface RankScheduleRow {
    game_id: number | string; season_type_id: number | null; start_date: string | null; completed: boolean | null;
    home_id: number | string | null; home_points: number | null; away_id: number | string | null; away_points: number | null;
}
export interface RankTeam {
    id: string; name: string; conference: string | null; wins: number; losses: number;
    /** each part in standard deviations from the FBS average, two decimals */
    z: Weights;
    /** place in the poll compared with; null: unranked */
    poll: number | null;
}
/** the winner's and loser's place in `teams` */
export type BowlPair = [number, number];
export interface RankBoard { teams: RankTeam[]; bowls: BowlPair[]; poll: 'cfp' | 'ap' | null }

interface Final { homeId: string; awayId: string; margin: number; bowl: boolean }
function finals(rows: readonly RankScheduleRow[]): Final[] {
    const seen = new Set<string>();
    return [...rows].sort((a, b) => Number(a.game_id) - Number(b.game_id)).flatMap((r): Final[] => {
        const margin = Number(r.home_points) - Number(r.away_points);
        if (!r.completed || !r.start_date || !margin || (r.season_type_id !== 2 && r.season_type_id !== 3)) return [];
        const [homeId, awayId] = [String(r.home_id), String(r.away_id)];
        const key = `${[homeId, awayId].sort().join(':')}:${Number(r.home_points) + Number(r.away_points)}:${r.start_date.slice(0, 7)}`;
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ homeId, awayId, margin, bowl: r.season_type_id === 3 }];
    });
}

export function rankBoard(rows: readonly RankScheduleRow[], rated: readonly RatedTeam[], polls: { name: 'cfp' | 'ap'; ranks: ReadonlyMap<string, number> } | null): RankBoard | null {
    const rating = new Map(rated.map((t) => [t.id, t.rating]));
    const games = finals(rows);
    const lines = rated.map((t) => {
        const mine = games.filter((g) => !g.bowl && (g.homeId === t.id || g.awayId === t.id)).map((g) => ({ margin: g.homeId === t.id ? g.margin : -g.margin, against: rating.get(g.homeId === t.id ? g.awayId : g.homeId) }));
        const met = mine.filter((g) => g.against !== undefined);
        const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
        const wins = mine.filter((g) => g.margin > 0).length;
        return {
            team: t, wins, losses: mine.length - wins, met: met.length,
            raw: {
                results: wins / mine.length, schedule: mean(met.map((g) => g.against!)), efficiency: t.rating,
                margin: mean(mine.map((g) => Math.max(-MARGIN_CAP, Math.min(MARGIN_CAP, g.margin)))),
            } as Weights,
        };
    }).filter((l) => l.met > 0);
    if (lines.length < 25) return null;
    const scale = Object.fromEntries(PARTS.map((p) => {
        const v = lines.map((l) => l.raw[p]);
        const mean = v.reduce((a, b) => a + b, 0) / v.length;
        return [p, { mean, sd: Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) }];
    })) as Record<Part, { mean: number; sd: number }>;
    const teams = lines.map((l): RankTeam => ({
        id: l.team.id, name: l.team.name, conference: l.team.conference, wins: l.wins, losses: l.losses, poll: polls?.ranks.get(l.team.id) ?? null,
        z: Object.fromEntries(PARTS.map((p) => [p, Math.round((100 * (l.raw[p] - scale[p].mean)) / scale[p].sd) / 100])) as Weights,
    }));
    const place = new Map(teams.map((t, i) => [t.id, i]));
    const bowls = games.filter((g) => g.bowl && place.has(g.homeId) && place.has(g.awayId))
        .map((g): BowlPair => (g.margin > 0 ? [place.get(g.homeId)!, place.get(g.awayId)!] : [place.get(g.awayId)!, place.get(g.homeId)!]));
    return { teams, bowls, poll: polls?.name ?? null };
}

export interface RankedLine { team: RankTeam; rank: number; score: number }
const total = (w: Weights) => PARTS.reduce((s, p) => s + w[p], 0);
/** The teams in the reader's order, best first; null when every weight is 0. */
export function buildRanking(teams: readonly RankTeam[], weights: Weights): RankedLine[] | null {
    const sum = total(weights);
    if (!sum) return null;
    return teams.map((team) => ({ team, rank: 0, score: PARTS.reduce((s, p) => s + weights[p] * team.z[p], 0) / sum }))
        .sort((a, b) => b.score - a.score || a.team.name.localeCompare(b.team.name)).map((l, i) => ({ ...l, rank: i + 1 }));
}
/** Bowl and playoff games won by the team the ranking has higher. */
export function bowlsRight(board: Pick<RankBoard, 'teams' | 'bowls'>, ranking: readonly RankedLine[]): number {
    const rank = new Map(ranking.map((l) => [l.team.id, l.rank]));
    return board.bowls.filter(([w, l]) => rank.get(board.teams[w].id)! < rank.get(board.teams[l].id)!).length;
}
/** Teams in both top 25s. */
export const shared = (ranking: readonly RankedLine[]): number => ranking.slice(0, 25).filter((l) => l.team.poll !== null && l.team.poll <= 25).length;

export const encodeWeights = (w: Weights): string => PARTS.map((p) => w[p]).join('-');
export function decodeWeights(text: string | null): Weights {
    const v = (text ?? '').split('-').map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN));
    return v.length === PARTS.length && v.every((x) => x <= 100) ? (Object.fromEntries(PARTS.map((p, i) => [p, v[i]])) as Weights) : { ...EVEN };
}
