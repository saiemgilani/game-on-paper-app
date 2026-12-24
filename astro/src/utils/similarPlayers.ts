/**
 * Similar players ('bball-similar-players', ACC-2026-0464): the season's regulars nearest to one player in how he plays, not how
 * well. Two mixes: `style` (usage, assists, rebounds, turnovers and where his shots come from) and `shots` (the shot locations
 * alone). Each stat is put on the season's own scale (standard deviations among the regulars), and the four shot shares
 * together weigh as much as two stats, so the shot chart does not decide the style mix alone.
 */
import { regulars, type AdvancedRow } from './playerRoles';

export interface ZoneRow { player_id: number | string; fga: number | null; rim_fga: number | null; mid_fga: number | null; corner_3_fga: number | null; above_break_3_fga: number | null }
export type SimilarMix = 'style' | 'shots';
export const SIMILAR_SHOWN = 10;

const SHOT = ['rim_fga', 'mid_fga', 'corner_3_fga', 'above_break_3_fga'] as const;
const STYLE = ['usg_pct', 'ast_pct', 'oreb_pct', 'dreb_pct', 'tm_tov_pct'] as const;
type Key = (typeof SHOT)[number] | (typeof STYLE)[number];

export interface SimilarPlayer {
    id: number;
    name: string;
    /** the distance, in standard deviations a stat (0 is the same player) */
    distance: number;
    usage: number;
    assists: number;
    rebounds: number;
    rim: number;
    three: number;
}
export interface SimilarPlayers { self: SimilarPlayer; style: SimilarPlayer[]; shots: SimilarPlayer[]; pool: number }

/** The nearest regulars on both mixes; null when he is not a regular himself (his own rates are too thin to match). */
export function similarPlayers(id: number, advanced: readonly AdvancedRow[], zones: readonly ZoneRow[]): SimilarPlayers | null {
    // a traded player has a zone row a team: the season's shots are their sum
    const shots = new Map<number, number[]>();
    for (const z of zones) {
        const at = shots.get(Number(z.player_id)) ?? [0, 0, 0, 0];
        shots.set(Number(z.player_id), SHOT.map((k, i) => at[i] + Number(z[k] ?? 0)));
    }
    const pool = regulars(advanced).flatMap((r) => {
        const zone = shots.get(Number(r.player_id));
        const located = zone?.reduce((a, b) => a + b, 0) ?? 0;
        if (!zone || !located || STYLE.some((k) => r[k] == null)) return [];
        const v = Object.fromEntries([...STYLE.map((k) => [k, Number(r[k])]), ...SHOT.map((k, i) => [k, zone[i] / located])]) as Record<Key, number>;
        return [{ id: Number(r.player_id), name: r.player_name, v }];
    });
    const me = pool.find((p) => p.id === id);
    if (!me || pool.length < 2) return null;
    const sd = Object.fromEntries([...STYLE, ...SHOT].map((k) => {
        const mean = pool.reduce((n, p) => n + p.v[k], 0) / pool.length;
        return [k, Math.sqrt(pool.reduce((n, p) => n + (p.v[k] - mean) ** 2, 0) / pool.length) || 1];
    })) as Record<Key, number>;
    const gap = (p: (typeof pool)[number], keys: readonly Key[]) => keys.reduce((n, k) => n + ((p.v[k] - me.v[k]) / sd[k]) ** 2, 0);
    const line = (p: (typeof pool)[number], distance: number): SimilarPlayer => ({
        id: p.id, name: p.name, distance, usage: p.v.usg_pct, assists: p.v.ast_pct, rebounds: p.v.oreb_pct + p.v.dreb_pct, rim: p.v.rim_fga, three: p.v.corner_3_fga + p.v.above_break_3_fga,
    });
    const nearest = (distance: (p: (typeof pool)[number]) => number) => pool.filter((p) => p !== me).map((p) => line(p, distance(p))).sort((a, b) => a.distance - b.distance || a.id - b.id).slice(0, SIMILAR_SHOWN);
    return {
        self: line(me, 0), pool: pool.length,
        style: nearest((p) => Math.sqrt((gap(p, STYLE) + gap(p, SHOT) / 2) / (STYLE.length + 2))),
        shots: nearest((p) => Math.sqrt(gap(p, SHOT) / SHOT.length)),
    };
}
