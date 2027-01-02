/** Page-side step of /<league>/lineups/find ('bball-lineup-finder', ACC-2026-0463): ?team=&season=&players=&opponent=&result=&venue=&games=&with=&unit=, and
 * inside a game &period=&left=&score=&garbage=&luck= (utils/lineupFinderLog.ts). */
import type { AstroGlobal } from 'astro';
import { courtFor, regulationFor } from '../../basketball/config';
import { teamsThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { retrieveFinder, retrieveSpans, retrieveTeamLog, retrieveTeammateShots } from '../../resources/lineupFinder';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { fiveOf, finderBoard, gamesLeft, GRID_PLAYERS, pairGrid, parseFinderFilters, parsePicks, together, type FinderBoard, type FinderFilters, type PairCell, type Together } from '../../utils/lineupFinder';
import { parseUnit } from '../../utils/lineups';
import { needsLog, parseLogFilters, rowsFromLog, teamPossessions, type LogFilters } from '../../utils/lineupFinderLog';
import { teammateShots } from '../../utils/teammateShots';
import { isNcaaDashboards } from '../../basketball/dashboards';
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
    /** the filters inside a game: one of them set is a second read, the team's possessions */
    log: LogFilters;
    /** the team's players, most time on the floor first */
    roster: { id: string; name: string }[];
    picks: string[];
    /** the pros: the days every pick was with the team, when some of its games fall outside them */
    window: Together | null;
    board: FinderBoard | null;
    /** every two of the most used players together */
    pairs: PairCell[][];
    /** the pros, two picks and no filter inside a game: each one's shots with the other on and off; null: not asked for, or the read failed */
    shots: ReturnType<typeof teammateShots>;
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
    const regulation = regulationFor(league, season), log = parseLogFilters(q, league, regulation);
    const base = { league, season, seasons, current, teams, team, filters: parseFinderFilters(q), log };
    if (!team) {
        setCache(Astro, playerCache(league));
        return { ...base, roster: [], picks: [], window: null, board: null, pairs: [], shots: null };
    }
    try {
        const [{ rows, games, opponents, names }, sum, possessions, spans] = await Promise.all([
            retrieveFinder(league, season, team.team_id), readLineupSum(Astro, league, season), needsLog(log) ? retrieveTeamLog(league, season, team.team_id) : null,
            q.get('players') ? retrieveSpans(league, season, team.team_id) : new Map()]);
        const time = new Map<string, number>();
        for (const r of rows) for (const id of fiveOf(r)) time.set(id, (time.get(id) ?? 0) + (r.seconds ?? 0));
        const roster = [...time].sort((a, b) => b[1] - a[1]).map(([id]) => ({ id, name: names.get(id) ?? `#${id}` }));
        const picks = parsePicks(q.get('players'), roster.map((p) => p.id));
        // before the filters, so the last five games are the last five they were all there for
        const window = together(rows, games, picks, spans), theirs = window ? rows.filter((r) => !window.out.has(r.game_id)) : rows;
        let counted = rows, left = gamesLeft(theirs, games, opponents, base.filters);
        if (possessions) {
            // the games are still picked on their whole result; the possessions inside them are what is counted
            const foes = new Map(rows.map((r) => [r.game_id, r.opp_team_id]));
            counted = rowsFromLog(teamPossessions(possessions, team.team_id, league, regulation), log, regulation, foes);
            const played = new Set(counted.map((r) => r.game_id));
            left = new Set([...left].filter((id) => played.has(id)));
        }
        const board = rows.length ? finderBoard(counted, picks, left, opponents, q.get('with'), isFeatureEnabled('bball-lineup-sizes', Astro.locals) ? parseUnit(q.get('unit'), true) : 5) : null;
        // with days left out, the grid is for who played in the rest
        const there = window && new Set(theirs.flatMap(fiveOf));
        const pairs = board?.combos.length ? pairGrid(counted, roster.filter((p) => !there || there.has(p.id)).slice(0, GRID_PLAYERS).map((p) => p.id), left, opponents) : [];
        // a possession filter has no shot to match it with, and college's shots start in 2026-27 with stats.ncaa.org ids only
        const asked = !!board?.combos.length && picks.length === 2 && !possessions && !isNcaaDashboards(league);
        // decorative: without the shots the rest of the page stands, uncached so that the next request tries again
        const fired = asked ? await retrieveTeammateShots(league, season, team.team_id).catch((e) => { console.error(`ERROR while loading the ${league} ${season} teammate shots for team ${team.team_id}: ${e}`); return null; }) : null;
        const shots = board && fired?.length ? teammateShots(fired, board, picks, left, season, courtFor(league, season)) : null;
        if (rows.length && sum !== null && !(asked && fired === null)) setCache(Astro, playerCache(league));
        else uncacheable(Astro);
        return { ...base, roster, picks, window, board, pairs, shots, ...(sum ? { ratings: sum } : {}) };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} lineup finder for team ${team.team_id}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
