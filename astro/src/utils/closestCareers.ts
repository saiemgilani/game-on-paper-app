/**
 * The careers closest to a player's so far ('bball-career-chart', ACC-2026-0518): the players who came into the league within a year of the same
 * age and were still in it as many seasons later, by how near their BPM and minutes were season by season. A description of the past, not a forecast.
 */
import { CAREER_FLOOR } from './careerChart';
import type { SourceRow } from './playerTable';

export const CLOSEST_SHOWN = 5;
const DEBUT_AGE_GAP = 1;
/** A season a player sat out, or barely played: a replacement player's BPM and no minutes. */
const AWAY = { bpm: -2, mpg: 0 };

interface Season { bpm: number; mpg: number; total: number; age: number }
export interface ClosestCareer { id: string; name: string; bpm: number; mpg: number; gap: number }
/** `seasons`: how many of his were compared. `self`: his own averages over them. `list` null: his career began before the data does. */
export interface Closest { id: string; seasons: number; self: { bpm: number; mpg: number }; list: ClosestCareer[] | null }

const sd = (v: number[]) => { const mean = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) || 1; };

/** `advanced` (age, games, minutes a game) and `impact` (name, BPM): every player's every regular season. `since`: the data's first season, when careers were already under way in it. */
export function closestCareers(id: string, advanced: readonly SourceRow[], impact: readonly SourceRow[], since: number | null): Closest {
    const rated = new Map(impact.map((r) => [`${r.player_id}|${r.season}`, r]));
    const careers = new Map<string, { name: string; seasons: Map<number, Season> }>();
    for (const r of advanced) {
        const own = rated.get(`${r.player_id}|${r.season}`), mpg = Number(r.min ?? 0), total = mpg * Number(r.gp ?? 0);
        if (typeof own?.bpm !== 'number' || r.age == null || !(total > 0)) continue;
        const key = String(r.player_id), c = careers.get(key) ?? careers.set(key, { name: '', seasons: new Map() }).get(key)!;
        c.name = String(own.player_name ?? key);
        c.seasons.set(Number(r.season), { bpm: own.bpm, mpg, total, age: Number(r.age) });
    }
    const span = (c: { seasons: Map<number, Season> }) => { const s = [...c.seasons.keys()]; return { first: Math.min(...s), last: Math.max(...s) }; };
    const mine = careers.get(id);
    if (!mine) return { id, seasons: 0, self: { bpm: 0, mpg: 0 }, list: [] };
    const { first, last } = span(mine), debut = mine.seasons.get(first)!.age;
    // years since he came in, for the seasons he played enough in
    const years = [...mine.seasons].filter(([, s]) => s.total >= CAREER_FLOOR).map(([season, s]) => ({ year: season - first, s }));
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    if (first === since) return { id, seasons: years.length, self: { bpm: 0, mpg: 0 }, list: null };
    if (!years.length) return { id, seasons: 0, self: { bpm: 0, mpg: 0 }, list: [] };
    const full = [...careers.values()].flatMap((c) => [...c.seasons.values()]).filter((s) => s.total >= CAREER_FLOOR);
    const unit = { bpm: sd(full.map((s) => s.bpm)), mpg: sd(full.map((s) => s.mpg)) };
    const list = [...careers].flatMap(([other, c]): ClosestCareer[] => {
        const o = span(c);
        if (other === id || o.first === since || o.last - o.first < last - first || Math.abs(c.seasons.get(o.first)!.age - debut) > DEBUT_AGE_GAP) return [];
        const his = years.map(({ year }) => { const s = c.seasons.get(o.first + year); return s && s.total >= CAREER_FLOOR ? s : AWAY; });
        const gap = Math.sqrt(mean(years.map(({ s }, i) => ((s.bpm - his[i].bpm) / unit.bpm) ** 2 + ((s.mpg - his[i].mpg) / unit.mpg) ** 2)));
        return [{ id: other, name: c.name, bpm: mean(his.map((s) => s.bpm)), mpg: mean(his.map((s) => s.mpg)), gap }];
    }).sort((a, b) => a.gap - b.gap).slice(0, CLOSEST_SHOWN);
    return { id, seasons: years.length, self: { bpm: mean(years.map((y) => y.s.bpm)), mpg: mean(years.map((y) => y.s.mpg)) }, list };
}
