/**
 * What an NBA rating normally is at each age ('bball-career-arcs', ACC-2026-0471), behind the career chart lined up by age: the middle half and the
 * median of every regular season of 250 minutes or more since 1996-97. The numbers ship with the site (static/nba-age-norms.json, built by
 * python/tools/build_nba_age_norms.py); an age with too few seasons is not in the file, so nothing is drawn there.
 */
import type { CareerLine } from './careerChart';

export interface AgeNorm { age: number; /** player-seasons */ n: number; low: number; mid: number; high: number }
export interface AgeNorms { last: number; least: number; ages: AgeNorm[] }

interface File { first: number; last: number; floor: number; least: number; stats: Record<string, number[][]> }
let file: Promise<File> | undefined;
const load = (): Promise<File> => (file ??= import('../static/nba-age-norms.json').then((m) => m.default as File));

/** The ratings the file has: the pros' impact stats. */
export const ARC_STATS = ['bpm', 'obpm', 'dbpm', 'rapm', 'war'] as const;
export const hasArc = (stat: string): boolean => (ARC_STATS as readonly string[]).includes(stat);

/** One rating's ages between the youngest and oldest drawn; null for a stat without them. */
export async function ageNorms(stat: string, lines: readonly CareerLine[]): Promise<AgeNorms | null> {
    if (!hasArc(stat)) return null;
    const { last, least, stats } = await load(), xs = lines.flatMap((l) => l.points.map((p) => p.x));
    const [from, to] = [Math.min(...xs), Math.max(...xs)];
    return { last, least, ages: stats[stat].filter(([age]) => age >= from && age <= to).map(([age, n, low, mid, high]) => ({ age, n, low, mid, high })) };
}

/** In how many of a career's seasons the rating beat the median for that age, of those at an age with one. */
export function aboveNormal(line: CareerLine, norms: readonly AgeNorm[]): { above: number; of: number } {
    const mid = new Map(norms.map((a) => [a.age, a.mid])), set = line.points.filter((p) => mid.has(p.x));
    return { above: set.filter((p) => p.value > mid.get(p.x)!).length, of: set.length };
}
