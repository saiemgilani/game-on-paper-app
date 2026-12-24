/** Page-side step of /<league>/lineups/find ('bball-lineup-finder', ACC-2026-0463): ?team=&season=&players=&opponent=&result=&venue=&games=&with=. */
import type { AstroGlobal } from 'astro';
import { teamsThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { retrieveFinder } from '../../resources/lineupFinder';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { fiveOf, finderBoard, gamesLeft, parseFinderFilters, parsePicks, type FinderBoard, type FinderFilters } from '../../utils/lineupFinder';
import { readLineupSum } from './lineupSum';
import type { FiveRatings } from '../../utils/lineupSum';
import { playerCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';

export interface LineupFinderParams {
    league: BasketballLeague;
    season: number;
    seasons: number[];
    current: number;
    teams: Team[];
    team: Team | null;
    filters: FinderFilters;
    /** the team's players, most time on the floor first */
    roster: { id: string; name: string }[];
    picks: string[];
    board: FinderBoard | null;
    /** 'bball-lineup-sum': the league's daily ratings; undefined: off, not this league, or the read failed */
    ratings?: FiveRatings;
}
export type LineupFinderPrep = { notFound: true } | { locked: true } | { unavailable: true } | LineupFinderParams;

export async function prepareLineupFinder(Astro: AstroGlobal, league: BasketballLeague): Promise<LineupFinderPrep> {
    Astro.locals.league = league;
    if (!isFlagLive('bball-lineup-finder', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // a query, not a page: no combination of picks is indexed
    Astro.response.headers.set('X-Robots-Tag', 'noindex');
    // a Plus page once 'gop-plus' launches (BBALL_PLUS_FLAGS): the card, and no read
    if (!isFeatureEnabled('bball-lineup-finder', Astro.locals)) return { locked: true };
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const q = Astro.url.searchParams, teams = teamsThen(league, season);
    const team = teams.find((t) => String(t.team_id) === q.get('team')) ?? null;
    const base = { league, season, seasons, current, teams, team, filters: parseFinderFilters(q) };
    if (!team) {
        setCache(Astro, playerCache(league));
        return { ...base, roster: [], picks: [], board: null };
    }
    try {
        const [{ rows, games, opponents, names }, sum] = await Promise.all([retrieveFinder(league, season, team.team_id), readLineupSum(Astro, league, season)]);
        const time = new Map<string, number>();
        for (const r of rows) for (const id of fiveOf(r)) time.set(id, (time.get(id) ?? 0) + (r.seconds ?? 0));
        const roster = [...time].sort((a, b) => b[1] - a[1]).map(([id]) => ({ id, name: names.get(id) ?? `#${id}` }));
        const picks = parsePicks(q.get('players'), roster.map((p) => p.id));
        const board = rows.length ? finderBoard(rows, picks, gamesLeft(rows, games, opponents, base.filters), opponents, q.get('with')) : null;
        if (rows.length && sum !== null) setCache(Astro, playerCache(league));
        else uncacheable(Astro);
        return { ...base, roster, picks, board, ...(sum ? { ratings: sum } : {}) };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} lineup finder for team ${team.team_id}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
