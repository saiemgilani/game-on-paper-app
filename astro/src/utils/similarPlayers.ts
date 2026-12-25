/**
 * Similar players ('bball-similar-players', ACC-2026-0464): the regulars nearest to one player in how he plays, not how well, among
 * his own season's or every season's. Two mixes: `style` (the nine rates below and where his shots come from) and `shots` (the shot
 * locations alone). Each stat is put on its own season's scale (standard deviations among that season's regulars), so a 1998
 * season and a 2026 one compare by where they stood in their league. The four shot shares weigh half a stat each in the style mix.
 *
 * The nine were picked by how often a player's nearest regular of the season before is himself, over the NBA's 2013-14 to 2019-20:
 * blocks, fouls, free throws per shot and steals each raised it. On 2020-21 to 2025-26, not used to pick, he is the nearest 56% of
 * the time, 41% without those four; in the WNBA (2015 to 2026), which picked nothing, 53% and 40%. A random regular is 0.3%.
 */
import { regulars, type AdvancedRow } from './playerRoles';

export interface ZoneRow { player_id: number | string; season?: number | string; fga: number | null; rim_fga: number | null; mid_fga: number | null; corner_3_fga: number | null; above_break_3_fga: number | null }
/** The season's totals (player_stats_base) */
export interface TotalsRow { player_id: number | string; season?: number | string; stl: number | null; blk: number | null; pf: number | null; fta: number | null; fga: number | null }
export interface SimilarRows { advanced: readonly AdvancedRow[]; base: readonly TotalsRow[]; zones: readonly ZoneRow[] }
export type SimilarMix = 'style' | 'shots';
export const SIMILAR_SHOWN = 10;
/** `age=2`: only seasons at which the other player was within this many years of his age. */
export const AGE_GAP = 2;

const SHOT = ['rim_fga', 'mid_fga', 'corner_3_fga', 'above_break_3_fga'] as const;
const RATES = ['usg_pct', 'ast_pct', 'oreb_pct', 'dreb_pct', 'tm_tov_pct'] as const;
/** a minute, and free throws a shot */
const TOTALS = ['stl', 'blk', 'pf', 'fta'] as const;
const STYLE = [...RATES, ...TOTALS] as const;
const KEYS = [...STYLE, ...SHOT] as const;
type Key = (typeof KEYS)[number];

export interface SimilarPlayer {
    id: number;
    name: string;
    season: number;
    /** the distance, in standard deviations a stat (0 is the same player) */
    distance: number;
    usage: number;
    assists: number;
    rebounds: number;
    rim: number;
    three: number;
}
/** `pool`: the regulars he was matched with, one a season */
export interface SimilarPlayers { self: SimilarPlayer; style: SimilarPlayer[]; shots: SimilarPlayer[]; pool: number }

interface Standing { id: number; name: string; season: number; age: number | null; v: Record<Key, number>; /** in the season's standard deviations from its average */ z: Record<Key, number> }

/** One season's regulars on every stat; one without a stat or a located shot is left out. */
function seasonOf(season: number, { advanced, base, zones }: SimilarRows): Standing[] {
    // a traded player has a zone row a team: the season's shots are their sum
    const shots = new Map<number, number[]>();
    for (const z of zones) {
        const at = shots.get(Number(z.player_id)) ?? [0, 0, 0, 0];
        shots.set(Number(z.player_id), SHOT.map((k, i) => at[i] + Number(z[k] ?? 0)));
    }
    const totals = new Map(base.map((r) => [Number(r.player_id), r]));
    const pool = regulars(advanced).flatMap((r) => {
        const zone = shots.get(Number(r.player_id)), sum = totals.get(Number(r.player_id)), minutes = r.gp! * r.min!;
        const located = zone?.reduce((a, b) => a + b, 0) ?? 0;
        if (!zone || !located || !sum || !Number(sum.fga) || RATES.some((k) => r[k] == null) || TOTALS.some((k) => sum[k] == null)) return [];
        const v = Object.fromEntries([...RATES.map((k) => [k, Number(r[k])]), ...TOTALS.map((k) => [k, Number(sum[k]) / (k === 'fta' ? Number(sum.fga) : minutes)]), ...SHOT.map((k, i) => [k, zone[i] / located])]) as Record<Key, number>;
        return [{ id: Number(r.player_id), name: r.player_name, season, age: r.age == null ? null : Number(r.age), v }];
    });
    const scale = KEYS.map((k) => {
        const mean = pool.reduce((n, p) => n + p.v[k], 0) / pool.length;
        return [k, mean, Math.sqrt(pool.reduce((n, p) => n + (p.v[k] - mean) ** 2, 0) / pool.length) || 1] as const;
    });
    return pool.map((p) => ({ ...p, z: Object.fromEntries(scale.map(([k, mean, sd]) => [k, (p.v[k] - mean) / sd])) as Record<Key, number> }));
}

/**
 * The nearest regulars on both mixes, each other player once at his nearest season. The rows are one season's, or every season's
 * (their `season` says which). Null when he is not a regular that season himself: his own rates are too thin to match.
 */
export function similarPlayers(id: number, season: number, rows: SimilarRows, sameAge = false): SimilarPlayers | null {
    const of = <T extends { season?: number | string }>(list: readonly T[]) => Map.groupBy(list, (r) => Number(r.season ?? season));
    const [advanced, base, zones] = [of(rows.advanced), of(rows.base), of(rows.zones)];
    const all = [...advanced].flatMap(([s, list]) => seasonOf(s, { advanced: list, base: base.get(s) ?? [], zones: zones.get(s) ?? [] }));
    const me = all.find((p) => p.id === id && p.season === season);
    const pool = me ? all.filter((p) => p.id !== id && (!sameAge || (p.age !== null && me.age !== null && Math.abs(p.age - me.age) <= AGE_GAP))) : [];
    if (!me || !all.some((p) => p.id !== id)) return null;
    const gap = (p: Standing, keys: readonly Key[]) => keys.reduce((n, k) => n + (p.z[k] - me.z[k]) ** 2, 0);
    const line = (p: Standing, distance: number): SimilarPlayer => ({
        id: p.id, name: p.name, season: p.season, distance, usage: p.v.usg_pct, assists: p.v.ast_pct, rebounds: p.v.oreb_pct + p.v.dreb_pct, rim: p.v.rim_fga, three: p.v.corner_3_fga + p.v.above_break_3_fga,
    });
    const nearest = (distance: (p: Standing) => number) => {
        const seen = new Set<number>();
        return pool.map((p) => ({ p, d: distance(p) })).sort((a, b) => a.d - b.d || a.p.id - b.p.id).filter(({ p }) => !seen.has(p.id) && seen.add(p.id)).slice(0, SIMILAR_SHOWN).map(({ p, d }) => line(p, d));
    };
    return {
        self: line(me, 0), pool: pool.length,
        style: nearest((p) => Math.sqrt((gap(p, STYLE) + gap(p, SHOT) / 2) / (STYLE.length + 2))),
        shots: nearest((p) => Math.sqrt(gap(p, SHOT) / SHOT.length)),
    };
}

/** `pool=all` and `age=2`: the card's two choices, Plus's once it launches. */
export interface SimilarChoice { every: boolean; sameAge: boolean }
export const parseSimilar = (params: URLSearchParams): SimilarChoice => ({ every: params.get('pool') === 'all', sameAge: params.get('age') === String(AGE_GAP) });
