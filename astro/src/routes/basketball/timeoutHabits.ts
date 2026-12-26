/**
 * Page-side step of /nba/teams/timeouts ('bball-timeout-habits', ACC-2026-0538): ?season= (END year), ?view=coaches, ?sort=. It reads no table: the
 * rows ship with the site (static/nba-timeout-habits-*.json, built by python/tools/build_nba_timeout_habits.py from a release that is rebuilt once a year).
 */
import type { AstroGlobal } from 'astro';
import { isFeatureEnabled } from '../../utils/features';
import { seasonCache, setCache, uncacheable } from './cache';

const HABITS = ['perGame', 'first', 'early', 'down5', 'run', 'left', 'short'] as const;
export type Habit = (typeof HABITS)[number];
/** left and short are null before 2017-18, when the league's count of timeouts left starts. */
export interface HabitRow extends Record<Habit, number | null> { team: number; tricode: string; games: number; /** coaches only */ name?: string; interim?: boolean }
export type HabitView = 'teams' | 'coaches';
/** A coach with fewer games is listed under the rest: a share over a few games says little. */
export const FEW_GAMES = 20;

export interface TimeoutHabitsParams { view: HabitView; season: number; seasons: number[]; sort: Habit; rows: HabitRow[]; /** the average of the season's teams */ average: Record<Habit, number | null>; habits: Habit[] }

interface Saved { columns: string[]; seasons: Record<string, unknown[][]> }
// each file is under 0.1 MB, so it loads with the first request for its view and not with every page
const FILES: Record<HabitView, () => Promise<{ default: unknown }>> = {
    teams: () => import('../../static/nba-timeout-habits-teams.json'),
    coaches: () => import('../../static/nba-timeout-habits-coaches.json'),
};
const saved: Partial<Record<HabitView, Promise<Map<number, HabitRow[]>>>> = {};
export const timeoutHabits = (view: HabitView): Promise<Map<number, HabitRow[]>> => (saved[view] ??= FILES[view]().then(({ default: file }) => {
    const { columns, seasons } = file as Saved;
    return new Map(Object.entries(seasons).map(([season, rows]) => [Number(season), rows.map((r) => {
        const row = Object.fromEntries(columns.map((c, i) => [c, r[i]]));
        return { ...row, interim: row.interim === 1 } as unknown as HabitRow;
    })]));
}));

const mean = (values: (number | null)[]) => (values.length === 0 || values.includes(null) ? null : (values as number[]).reduce((a, b) => a + b, 0) / values.length);

/** Highest first, but for the first timeout, where the lowest is the earliest. */
export const sortHabits = (rows: HabitRow[], sort: Habit): HabitRow[] => [...rows].sort((a, b) =>
    Number(a.games < FEW_GAMES) - Number(b.games < FEW_GAMES) || (sort === 'first' ? a.first! - b.first! : b[sort]! - a[sort]!) || (a.name ?? a.tricode).localeCompare(b.name ?? b.tricode));

export async function prepareTimeoutHabits(Astro: AstroGlobal): Promise<{ notFound: true } | TimeoutHabitsParams> {
    Astro.locals.league = 'nba';
    if (!isFeatureEnabled('bball-timeout-habits', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const q = Astro.url.searchParams, view: HabitView = q.get('view') === 'coaches' ? 'coaches' : 'teams';
    const [teams, shown] = await Promise.all([timeoutHabits('teams'), timeoutHabits(view)]);
    const seasons = [...shown.keys()], asked = Number(q.get('season')), season = shown.has(asked) ? asked : seasons.at(-1)!;
    const average = Object.fromEntries(HABITS.map((h) => [h, mean(teams.get(season)!.map((r) => r[h]))])) as Record<Habit, number | null>;
    const habits = HABITS.filter((h) => average[h] !== null), sort = habits.find((h) => h === q.get('sort')) ?? 'perGame';
    setCache(Astro, seasonCache('nba'));
    return { view, season, seasons, sort, rows: sortHabits(shown.get(season)!, sort), average, habits };
}
