/** What each hockey page prints for a request: reads, filters, sorting, the cache decision. The flag's gate is in middleware.ts, so a page never runs without it. */
import type { AstroGlobal } from 'astro';
import { setCache, uncacheable } from '../../routes/basketball/cache';
import { forecastRecord, loadGames, loadGoalies, loadRatings, loadSkaters, type ForecastRecord, type Game, type Goalie, type RatingSeason, type Skater, type TeamRating } from './data';
import {
    currentSeason, DEFAULT_MINUTES, etDate, GOALIE_SHOTS, GOALIE_SORTS, GROUPS, groupOf, isDay, oneOf, PAGE_ROWS, parseMin, parseSeason, parseTeam, percentiles, RAPM_SORTS, SKATER_MINUTES,
    TEAM_SORTS, VIEWS, WAR_SORTS, type GoalieSort, type PositionGroup, type SkaterSort, type SkaterView, type TeamSort,
} from './filters';

export type Cell = { value: number | null; pct: number | null };
export type Ranked<T, K extends string> = { row: T; rank: number; cells: Record<K, Cell> };

const HOUR = 60 * 60;
const missing = (Astro: AstroGlobal) => { uncacheable(Astro); return Astro.rewrite('/404'); };
const unavailable = (Astro: AstroGlobal) => {
    uncacheable(Astro);
    return new Response('NHL numbers are temporarily unavailable. Please try again shortly.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' } });
};

/** A season's data, or the season before when none was asked for and this one has no file yet (September, early October). A Response is the page's answer. */
async function seasonOf<T>(Astro: AstroGlobal, read: (season: number, current: number) => Promise<T | null>, maxAge = 3 * HOUR): Promise<Response | { season: number; current: number; data: T }> {
    const current = currentSeason(new Date());
    const asked = parseSeason(Astro.url.searchParams.get('season'), current);
    if (asked === null) return missing(Astro);
    try {
        let season = asked ?? current;
        let data = await read(season, current);
        if (data === null && asked === undefined) data = await read(--season, current);
        if (data === null) return missing(Astro);
        setCache(Astro, { maxAge, swr: maxAge, tags: ['nhl'] });
        return { season, current, data };
    } catch (e) {
        console.error(`the NHL page's read failed: ${e instanceof Error ? e.message : e}`);
        return unavailable(Astro);
    }
}

/** Rows best first by one column, each cell with its share of the listed rows below it (low is good where `lowGood` says so). Blanks sort last. */
export function rankRows<T, K extends string>(rows: readonly T[], keys: readonly K[], get: (row: T, key: K) => number | null, sort: K, ascending: boolean, lowGood: readonly K[] = [], plain: readonly K[] = []): Ranked<T, K>[] {
    const cells = rows.map(() => ({}) as Record<K, Cell>);
    for (const k of keys) {
        const values = rows.map((r) => get(r, k));
        const pct = plain.includes(k) ? values.map(() => null) : percentiles(values.map((v) => (v === null ? null : lowGood.includes(k) ? -v : v)));
        values.forEach((value, i) => { cells[i][k] = { value, pct: pct[i] }; });
    }
    const sign = ascending ? 1 : -1;
    const order = rows.map((row, i) => ({ row, cells: cells[i], i })).sort((a, b) => {
        const x = a.cells[sort].value, y = b.cells[sort].value;
        if (x === null || y === null) return x === y ? a.i - b.i : x === null ? 1 : -1;
        return sign * (x - y) || a.i - b.i;
    });
    let rank = 0;
    return order.map((o, i) => {
        if (i === 0 || o.cells[sort].value !== order[i - 1].cells[sort].value) rank = i + 1;
        return { row: o.row, cells: o.cells, rank };
    });
}

const pageOf = (raw: string | null, rows: number) => {
    const pages = Math.max(1, Math.ceil(rows / PAGE_ROWS));
    const n = /^\d{1,3}$/.test(raw ?? '') ? Number(raw) : 1;
    return { pages, page: Math.min(Math.max(n, 1), pages) };
};
/** The season's teams, and the one asked for even when it did not play then, so the menu names the list on show. */
const teamsIn = (rows: readonly { teams: string[] }[], asked?: string) => [...new Set([...rows.flatMap((r) => r.teams), ...(asked ? [asked] : [])])].sort();

export interface SkatersPage {
    season: number; current: number; updated: string | null; view: SkaterView; pos?: PositionGroup; team?: string; min: number; sort: SkaterSort;
    teams: string[]; rows: Ranked<Skater, SkaterSort>[]; total: number; page: number; pages: number;
}
export async function prepareSkaters(Astro: AstroGlobal): Promise<Response | SkatersPage> {
    const got = await seasonOf(Astro, loadSkaters);
    if (got instanceof Response) return got;
    const q = Astro.url.searchParams;
    const view = oneOf(q.get('view'), VIEWS);
    const pos = GROUPS.find((g) => g === q.get('pos'));
    const team = parseTeam(q.get('team'));
    const min = parseMin(q.get('min'), SKATER_MINUTES, DEFAULT_MINUTES[view]);
    const keys: readonly SkaterSort[] = view === 'war' ? WAR_SORTS : RAPM_SORTS;
    const sort = oneOf(q.get('sort'), keys);
    const { skaters, updated } = got.data;
    // graded and ranked over the league, then cut to a team, so a color means the same on every team's list
    const pool = skaters.filter((s) => (view === 'war' || s.net !== null) && (min === 0 || (s.minutes ?? 0) >= min) && (!pos || groupOf(s.position) === pos));
    const ranked = rankRows(pool, keys, (s, k) => s[k], sort, false, [], ['minutes']).filter((r) => !team || r.row.teams.includes(team));
    const { page, pages } = pageOf(q.get('page'), ranked.length);
    return { season: got.season, current: got.current, updated, view, pos, team, min, sort, teams: teamsIn(skaters, team), rows: ranked.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS), total: ranked.length, page, pages };
}

export interface GoaliesPage { season: number; current: number; updated: string | null; team?: string; min: number; sort: GoalieSort; teams: string[]; rows: Ranked<Goalie, GoalieSort>[] }
export async function prepareGoalies(Astro: AstroGlobal): Promise<Response | GoaliesPage> {
    const got = await seasonOf(Astro, loadGoalies);
    if (got instanceof Response) return got;
    const q = Astro.url.searchParams;
    const team = parseTeam(q.get('team'));
    const min = parseMin(q.get('min'), GOALIE_SHOTS, 0);
    const sort = oneOf(q.get('sort'), GOALIE_SORTS);
    const { goalies, updated } = got.data;
    const rows = rankRows(goalies.filter((g) => g.shots >= min), GOALIE_SORTS, (g, k) => g[k], sort, false, [], ['xga', 'ga', 'shots']).filter((r) => !team || r.row.teams.includes(team));
    return { season: got.season, current: got.current, updated, team, min, sort, teams: teamsIn(goalies, team), rows };
}

export interface TeamsPage { season: number; current: number; before: string; sort: TeamSort; rows: Ranked<TeamRating, TeamSort>[] }
const LOW_GOOD: readonly TeamSort[] = ['xga'];
export const rankTeams = (r: RatingSeason, sort: TeamSort) => rankRows(r.teams, TEAM_SORTS, (t, k) => t[k], sort, LOW_GOOD.includes(sort), LOW_GOOD);
export async function prepareTeams(Astro: AstroGlobal): Promise<Response | TeamsPage> {
    const got = await seasonOf(Astro, loadRatings);
    if (got instanceof Response) return got;
    const sort = oneOf(Astro.url.searchParams.get('sort'), TEAM_SORTS);
    return { season: got.season, current: got.current, before: got.data.before, sort, rows: rankTeams(got.data, sort) };
}

/** The day to open on: today if there are games, else the next day with any, else the season's last. */
export const openingDay = (days: readonly string[], today: string): string | undefined => days.find((d) => d >= today) ?? days.at(-1);

export interface GamesPage {
    season: number; current: number; date: string; previous?: string; next?: string; first: string; last: string; games: Game[];
    record: ForecastRecord | null;
    /** the ratings behind every later forecast stop before this day; null for a finished season or when the ratings can't be read */
    ratedBefore: string | null;
}
export async function prepareGames(Astro: AstroGlobal): Promise<Response | GamesPage> {
    const got = await seasonOf(Astro, loadGames, HOUR / 2);
    if (got instanceof Response) return got;
    const { season, current, data: { games } } = got;
    const days = [...new Set(games.map((g) => g.date))];
    if (!days.length) return missing(Astro);
    const asked = Astro.url.searchParams.get('date');
    if (asked && !(isDay(asked) && asked >= days[0] && asked <= days.at(-1)!)) return missing(Astro);
    const date = asked || openingDay(days, etDate(new Date()))!;
    return {
        season, current, date, previous: days.filter((d) => d < date).at(-1), next: days.find((d) => d > date), first: days[0], last: days.at(-1)!,
        games: games.filter((g) => g.date === date), record: forecastRecord(games), ratedBefore: season === current ? await ratedBefore(season, current) : null,
    };
}
const ratedBefore = (season: number, current: number) => loadRatings(season, current).then((r) => r?.before ?? null, () => null);

export interface HomePage { season: number; current: number; before: string | null; skaters: Ranked<Skater, 'war'>[]; goalies: Ranked<Goalie, 'gsax'>[]; teams: Ranked<TeamRating, TeamSort>[]; day: string | null; games: Game[] }
export async function prepareHome(Astro: AstroGlobal): Promise<Response | HomePage> {
    const got = await seasonOf(Astro, async (season, current) => {
        const [skaters, goalies, ratings, games] = await Promise.all([loadSkaters(season, current), loadGoalies(season, current), loadRatings(season, current), loadGames(season, current)]);
        return skaters && goalies && ratings && games ? { skaters, goalies, ratings, games } : null;
    }, HOUR / 2);
    if (got instanceof Response) return got;
    const { season, current, data } = got;
    const day = season === current ? openingDay(data.games.games.map((g) => g.date), etDate(new Date())) ?? null : null;
    return {
        season, current, before: data.ratings.before,
        skaters: rankRows(data.skaters.skaters, ['war'] as const, (s) => s.war, 'war', false).slice(0, 10),
        goalies: rankRows(data.goalies.goalies, ['gsax'] as const, (g) => g.gsax, 'gsax', false).slice(0, 10),
        teams: rankTeams(data.ratings, 'net').slice(0, 10),
        day, games: data.games.games.filter((g) => g.date === day),
    };
}
