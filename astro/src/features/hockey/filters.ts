/** The hockey pages' query strings, seasons and sorting: no reads here. */
import { isNhlTeam } from './teams';

/** The oldest season every file has, named by the year it ends in, as the files are. */
export const FIRST_SEASON = 2011;
export const PAGE_ROWS = 100;

/** The season under way on a day: a new one from September 1, as opening night can fall in September (it did in 2026). Until its files hold results the pages open on the season before. */
export function currentSeason(now: Date): number {
    const [y, m] = etDate(now).split('-').map(Number);
    return m >= 9 ? y + 1 : y;
}
/** The day in New York, YYYY-MM-DD: the league dates its games by it. */
export const etDate = (now: Date): string => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const seasonLabel = (season: number) => `${season - 1}-${String(season % 100).padStart(2, '0')}`;

/** A day that exists, written YYYY-MM-DD. */
export const isDay = (raw: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(raw) && !Number.isNaN(Date.parse(raw)) && new Date(raw).toISOString().startsWith(raw);

/** ?season=: undefined when absent, null when it is not a season we have. */
export function parseSeason(raw: string | null, current: number): number | null | undefined {
    if (raw === null || raw === '') return undefined;
    const n = /^\d{4}$/.test(raw) ? Number(raw) : NaN;
    return n >= FIRST_SEASON && n <= current ? n : null;
}

export const VIEWS = ['war', 'rapm'] as const;
export type SkaterView = (typeof VIEWS)[number];
export const GROUPS = ['F', 'D'] as const;
export type PositionGroup = (typeof GROUPS)[number];
export const GROUP_LABEL: Record<PositionGroup, string> = { F: 'Forwards', D: 'Defensemen' };
export const groupOf = (position: string): PositionGroup => (position === 'D' ? 'D' : 'F');

export const WAR_SORTS = ['war', 'gar', 'evOff', 'evDef', 'pp', 'pk', 'pens', 'faceoffs'] as const;
export const RAPM_SORTS = ['net', 'off', 'def', 'minutes'] as const;
export const GOALIE_SORTS = ['gsax', 'per60', 'xga', 'ga', 'shots'] as const;
export const TEAM_SORTS = ['net', 'xgf', 'xga'] as const;
export type SkaterSort = (typeof WAR_SORTS)[number] | (typeof RAPM_SORTS)[number];
export type GoalieSort = (typeof GOALIE_SORTS)[number];
export type TeamSort = (typeof TEAM_SORTS)[number];

/** One of a list, or the first of it. */
export const oneOf = <T extends string>(raw: string | null, list: readonly T[]): T => list.find((v) => v === raw) ?? list[0];
export const parseTeam = (raw: string | null): string | undefined => (raw && isNhlTeam(raw.toUpperCase()) ? raw.toUpperCase() : undefined);

export const SKATER_MINUTES = [0, 100, 200, 400, 800] as const;
/** RAPM over a few minutes is noise, so its list starts at 200. */
export const DEFAULT_MINUTES: Record<SkaterView, number> = { war: 0, rapm: 200 };
export const GOALIE_SHOTS = [0, 250, 500, 1000, 2000] as const;
export function parseMin(raw: string | null, list: readonly number[], fallback: number): number {
    const n = raw === null || raw === '' ? NaN : Number(raw);
    return list.includes(n) ? n : fallback;
}

/** A page's link: the parameters that differ from the page's defaults, in a fixed order. */
export function hockeyHref(path: string, params: Record<string, string | number | undefined>, defaults: Record<string, string | number> = {}): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '' && String(v) !== String(defaults[k] ?? '')) q.set(k, String(v));
    const s = q.toString();
    return s ? `${path}?${s}` : path;
}

/** The share, 0 to 100, of the other values below each one; equal values share it. For the cell colors. */
export function percentiles(values: readonly (number | null)[]): (number | null)[] {
    const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
    const below = new Map<number, number>();
    sorted.forEach((v, i) => { if (!below.has(v)) below.set(v, i); });
    return values.map((v) => (v === null || sorted.length < 2 ? null : (100 * below.get(v)!) / (sorted.length - 1)));
}
