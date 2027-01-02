/**
 * Page-side steps of four boards whose rows ship with the site (static/*.json), so they read no table. The first three are built by
 * python/tools/build_bball_static_boards.py from releases of finished seasons, the last by python/tools/build_nba_multi_year.py:
 *   /nba/players/stretches     'bball-best-stretches' (ACC-2026-0471)   ?seasons= (2 to 5), ?decade=
 *   /mbb/pros                  'bball-college-pros' (ACC-2026-0465)     ?school= (ESPN id), ?from= (class year), ?sort=
 *   /nba/players/shot-defense  'bball-shot-defense' (ACC-2026-0257)     ?season= (END year), ?pos=, ?sort=
 *   /nba/players/multi-year    'bball-multi-year-impact'                 ?window=, ?sort=, ?active=1, ?page=
 */
import type { AstroGlobal } from 'astro';
import type { FlagName } from '../../features/flags/registry';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { seasonCache, setCache, uncacheable } from './cache';

interface Table { columns: string[]; rows: unknown[][] }
const unpack = <T>({ columns, rows }: Table): T[] => rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])) as T);
const oneOf = <T extends string>(all: readonly T[], asked: string | null, otherwise: T): T => all.find((v) => v === asked) ?? otherwise;

/** The league and cache of a page behind `flag`; false: the page is the site's 404. */
function open(Astro: AstroGlobal, league: BasketballLeague, flag: FlagName): boolean {
    Astro.locals.league = league;
    if (isFeatureEnabled(flag, Astro.locals)) return true;
    uncacheable(Astro);
    return false;
}

// ---- best stretches

/** A player's best run of `years` straight seasons ending in a decade: points per 100 possessions against that run's league average. */
export interface StretchRow { years: number; decade: number; /** END year of the last season */ last: number; id: number; name: string; rating: number; off: number; def: number; /** one standard error */ error: number; poss: number }
export const STRETCH_YEARS = [2, 3, 4, 5] as const;
export const STRETCH_DECADES = [2020, 2010, 2000, 1990] as const;
export const STRETCH_TOP = 50;

let stretchRows: Promise<StretchRow[]> | undefined;
export const savedStretches = (): Promise<StretchRow[]> => (stretchRows ??= import('../../static/nba-best-stretches.json').then(({ default: file }) => unpack<StretchRow>(file as Table)));

/** One row a player, best first. Without a decade it is their best of any; the file holds the first 50 of each decade, which include the first 50 of all. */
export function topStretches(rows: StretchRow[], years: number, decade: number | null): StretchRow[] {
    const seen = new Set<number>();
    return rows.filter((r) => r.years === years && (decade === null || r.decade === decade)).sort((a, b) => b.rating - a.rating)
        .filter((r) => !seen.has(r.id) && !!seen.add(r.id)).slice(0, STRETCH_TOP);
}

/** How many of the players behind the first are within one standard error of the difference between the two. */
export const nearFirst = ([first, ...rest]: StretchRow[]): number => rest.filter((r) => first.rating - r.rating <= Math.hypot(first.error, r.error)).length;

export interface StretchesParams { years: number; decade: number | null; /** the decades with a stretch that long: none of four seasons ends in the 1990s */ decades: number[]; rows: StretchRow[]; near: number }
export async function prepareStretches(Astro: AstroGlobal): Promise<{ notFound: true } | StretchesParams> {
    if (!open(Astro, 'nba', 'bball-best-stretches')) return { notFound: true };
    const q = Astro.url.searchParams;
    const years = STRETCH_YEARS.find((y) => y === Number(q.get('seasons'))) ?? 5, all = await savedStretches();
    const decades = STRETCH_DECADES.filter((d) => all.some((r) => r.years === years && r.decade === d)), decade = decades.find((d) => d === Number(q.get('decade'))) ?? null;
    const rows = topStretches(all, years, decade);
    setCache(Astro, seasonCache('nba'));
    return { years, decade, decades, rows, near: nearFirst(rows) };
}

// ---- college programs' NBA players

export interface ProRow { /** ESPN id of the last Division I school */ school: number; id: number; name: string; /** draft year; for an undrafted player, the year they reached the NBA */ entered: number; pick: number | null; round: number | null; first: number; last: number; games: number; minutes: number; war: number }
export interface SchoolRow { school: number; players: number; drafted: number; firstRound: number; minutes: number; war: number; best: ProRow }
export const PRO_SORTS = ['players', 'drafted', 'firstRound', 'minutes', 'war'] as const;
export type ProSort = (typeof PRO_SORTS)[number];
/** The first class year a reader can count from. */
export const PRO_FROM = [2003, 2010, 2015, 2020] as const;
export const SCHOOLS_SHOWN = 100;

let proRows: Promise<{ through: number; rows: ProRow[] }> | undefined;
export const savedPros = () => (proRows ??= import('../../static/mbb-college-pros.json').then(({ default: file }) => ({ through: file.through, rows: unpack<ProRow>(file as Table) })));

export function schoolRows(rows: ProRow[], sort: ProSort): SchoolRow[] {
    const total = (all: ProRow[], of: (r: ProRow) => number) => all.reduce((sum, r) => sum + of(r), 0);
    return [...Map.groupBy(rows, (r) => r.school)].map(([school, all]) => ({
        school, players: all.length, drafted: all.filter((r) => r.pick !== null).length, firstRound: all.filter((r) => r.round === 1).length,
        minutes: total(all, (r) => r.minutes), war: total(all, (r) => r.war), best: all.reduce((a, b) => (b.war > a.war ? b : a)),
    })).sort((a, b) => b[sort] - a[sort] || b.war - a.war);
}

export interface ProsParams { through: number; from: number; sort: ProSort; /** every school with a player since `from`, sorted */ schools: SchoolRow[]; school: number | null; /** the chosen school's, best first */ players: ProRow[] }
export async function preparePros(Astro: AstroGlobal): Promise<{ notFound: true } | ProsParams> {
    if (!open(Astro, 'mbb', 'bball-college-pros')) return { notFound: true };
    const q = Astro.url.searchParams, { through, rows: all } = await savedPros();
    const from = PRO_FROM.find((y) => y === Number(q.get('from'))) ?? PRO_FROM[0], sort = oneOf(PRO_SORTS, q.get('sort'), 'players');
    // a school keeps its page when its players all came before `from`
    const asked = Number(q.get('school')), school = all.some((r) => r.school === asked) ? asked : null;
    const rows = all.filter((r) => r.entered >= from);
    setCache(Astro, seasonCache('mbb'));
    return { through, from, sort, schools: schoolRows(rows, sort), school, players: rows.filter((r) => r.school === school).sort((a, b) => b.war - a.war) };
}

// ---- shot defense

/** A season of shots with the player as the closest defender. *Diff: made of shot, less what the same shooters usually make from there. */
export interface DefenseRow { id: number; name: string; team: number; tricode: string; pos: string; games: number; rim: number; rimPct: number; rimDiff: number; two: number; twoDiff: number; three: number }
export const DEFENSE_SORTS = ['rimDiff', 'rim', 'rimPct', 'twoDiff', 'two', 'three'] as const;
export type DefenseSort = (typeof DEFENSE_SORTS)[number];
export const DEFENSE_POS = { G: 'Guards', F: 'Forwards', C: 'Centers' } as const;
export type DefensePos = keyof typeof DEFENSE_POS;
export type DefenseAverage = Record<'rimPct' | 'rimDiff' | 'twoDiff', number>;

interface SavedDefense { floor: number; average: Record<string, DefenseAverage>; columns: string[]; seasons: Record<string, unknown[][]> }
let defenseFile: Promise<SavedDefense> | undefined;
const loadDefense = () => (defenseFile ??= import('../../static/nba-shot-defense.json').then(({ default: file }) => file as unknown as SavedDefense));
export const savedDefense = async (season: number): Promise<DefenseRow[]> => { const { columns, seasons } = await loadDefense(); return unpack<DefenseRow>({ columns, rows: seasons[season] ?? [] }); };

/** The position a listing leads with: G-F is a guard, F-G a forward, PG a guard. */
export const mainPos = (pos: string): DefensePos => (pos.startsWith('C') ? 'C' : pos.startsWith('F') ? 'F' : 'G');
/** Shots a game, most first; what the shooters made, lowest first. */
export function sortDefense(rows: DefenseRow[], sort: DefenseSort): DefenseRow[] {
    const count = sort === 'rim' || sort === 'two' || sort === 'three';
    return [...rows].sort((a, b) => (count ? b[sort] / b.games - a[sort] / a.games : a[sort] - b[sort]) || b.rim - a.rim);
}

export interface ShotDefenseParams { season: number; seasons: number[]; pos: DefensePos | null; sort: DefenseSort; floor: number; average: DefenseAverage; /** the season's players, which the shading ranks */ all: DefenseRow[]; rows: DefenseRow[] }
export async function prepareShotDefense(Astro: AstroGlobal): Promise<{ notFound: true } | ShotDefenseParams> {
    if (!open(Astro, 'nba', 'bball-shot-defense')) return { notFound: true };
    const q = Astro.url.searchParams, file = await loadDefense(), seasons = Object.keys(file.seasons).map(Number);
    const season = seasons.find((s) => s === Number(q.get('season'))) ?? seasons.at(-1)!, sort = oneOf(DEFENSE_SORTS, q.get('sort'), 'rimDiff');
    const pos = (Object.keys(DEFENSE_POS) as DefensePos[]).find((p) => p === q.get('pos')) ?? null, all = await savedDefense(season);
    setCache(Astro, seasonCache('nba'));
    return { season, seasons, pos, sort, floor: file.floor, average: file.average[season], all, rows: sortDefense(pos ? all.filter((r) => mainPos(r.pos) === pos) : all, sort) };
}

// ---- several seasons at once

export const MULTI_YEAR_WINDOWS = ['three', 'five', 'recent', 'all'] as const;
export type MultiYearWindow = (typeof MULTI_YEAR_WINDOWS)[number];
export const MULTI_YEAR_SORTS = ['rating', 'offense', 'defense'] as const;
export type MultiYearSort = (typeof MULTI_YEAR_SORTS)[number];
export const MULTI_YEAR_PAGE = 100;
/** Points per 100 possessions against the league average of the window, each with one standard error. first, last: the END years the player spans in it. */
export interface MultiYearRow { window: MultiYearWindow; id: number; name: string; first: number; last: number; rating: number; error: number; offense: number; offenseError: number; defense: number; defenseError: number; possessions: number }
interface SavedMultiYear extends Table { through: string; season: number; halfLifeDays: number; windows: Record<MultiYearWindow, { first: number; floor: number }> }

let multiYearFile: Promise<Omit<SavedMultiYear, 'columns' | 'rows'> & { rows: MultiYearRow[] }> | undefined;
export const savedMultiYear = () => (multiYearFile ??= import('../../static/nba-multi-year.json').then(({ default: file }) => ({ ...(file as unknown as SavedMultiYear), rows: unpack<MultiYearRow>(file as Table) })));

/** The standard error of the number the board is sorted by. */
export const multiYearError = (r: MultiYearRow, sort: MultiYearSort): number => (sort === 'rating' ? r.error : sort === 'offense' ? r.offenseError : r.defenseError);

export interface MultiYearParams { window: MultiYearWindow; sort: MultiYearSort; active: boolean; /** from 1 */ page: number; pages: number; /** this page's players; the first is number `offset` + 1 */ rows: MultiYearRow[]; offset: number; leader: string; /** of every player listed, how many the leader is not clear of */ near: number; /** the window's first season (END year) and the possessions on offense a player needs in it */ first: number; floor: number; season: number; through: string; halfLifeDays: number }
export async function prepareMultiYear(Astro: AstroGlobal): Promise<{ notFound: true } | { locked: true } | MultiYearParams> {
    Astro.locals.league = 'nba';
    if (!isFlagLive('bball-multi-year-impact', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (!isFeatureEnabled('bball-multi-year-impact', Astro.locals)) return { locked: true };
    const q = Astro.url.searchParams, { rows: all, windows, season, through, halfLifeDays } = await savedMultiYear();
    const window = oneOf(MULTI_YEAR_WINDOWS, q.get('window'), 'three'), sort = oneOf(MULTI_YEAR_SORTS, q.get('sort'), 'rating'), active = q.get('active') === '1';
    const listed = all.filter((r) => r.window === window && (!active || r.last === season)).sort((a, b) => b[sort] - a[sort] || b.possessions - a.possessions);
    const pages = Math.ceil(listed.length / MULTI_YEAR_PAGE), asked = Number(q.get('page')), page = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), pages) : 1, offset = (page - 1) * MULTI_YEAR_PAGE;
    const [leader, ...rest] = listed, near = rest.filter((r) => leader[sort] - r[sort] <= Math.hypot(multiYearError(leader, sort), multiYearError(r, sort))).length;
    setCache(Astro, seasonCache('nba'));
    return { window, sort, active, page, pages, rows: listed.slice(offset, offset + MULTI_YEAR_PAGE), offset, leader: leader.name, near, ...windows[window], season, through, halfLifeDays };
}
