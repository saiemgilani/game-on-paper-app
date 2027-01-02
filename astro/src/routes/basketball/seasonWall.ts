/** Page-side step of /<league>/teams/wall ('bball-season-wall', ACC-2026-0715): ?season= every team's season, small; ?team= one team's, a row a game; and with
 * 'bball-wall-group' (ACC-2026-0716, Plus) ?players=&with= when one group of its players was on the floor. */
import type { AstroGlobal } from 'astro';
import { regulationFor } from '../../basketball/config';
import { teamsThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { retrieveFinder, retrieveSpans, retrieveTeamStints } from '../../resources/lineupFinder';
import { retrieveMargins, retrieveWallSchedule } from '../../resources/seasonWall';
import { retrieveGameIds } from '../../resources/teamSeason';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { PRO_LEAGUES, type BasketballLeague } from '../../utils/league';
import { fiveOf, parsePicks, together, type Together } from '../../utils/lineupFinder';
import { averageRow, groupSides, groupWall, wallGames, type Clock, type GroupWall, type WallGame } from '../../utils/seasonWall';
import { scheduleRows } from '../../utils/teamSeason';
import { playerCache, seasonCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';

/** The group asked for, and everyone there is to ask for, most time on the floor first. */
export interface WallGroup { roster: { id: string; name: string }[]; players: string[]; on: boolean[]; /** the days all of them were with the team; null: all season */ window: Together | null; /** null: nobody picked */ wall: GroupWall | null }
export interface LeagueWallTeam { team: Team; games: WallGame[]; wins: number; losses: number }
export interface SeasonWallParams {
    league: BasketballLeague; seasons: number[]; season: number; current: number; teams: Team[]; clock: Clock;
    team: Team | null;
    /** one team's games, with ?team= */
    games: WallGame[]; average: number[] | null;
    /** every team, best record first: the pros without ?team= */
    all: LeagueWallTeam[] | null;
    /** false: nobody has the minute-by-minute scores of this season yet */
    ready: boolean;
    /** undefined: the flag is off or there is nothing to lay over; 'locked': Plus's; null: the read failed */
    group?: WallGroup | 'locked' | null;
}
export type SeasonWallPrep = { notFound: true } | { unavailable: true } | SeasonWallParams;

const espnOf = (t: Team) => t.espn_id || t.team_id;

export async function prepareSeasonWall(Astro: AstroGlobal, league: BasketballLeague): Promise<SeasonWallPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-season-wall', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const q = Astro.url.searchParams, teams = teamsThen(league, season), team = teams.find((t) => String(t.team_id) === q.get('team')) ?? null;
    const { periods, periodMinutes } = regulationFor(league, season), clock = { periods, periodMinutes };
    const base = { league, seasons, season, current, teams, team, clock, games: [], average: null, all: null, ready: true };
    if (!team && !PRO_LEAGUES.includes(league)) {
        setCache(Astro, playerCache(league));
        return base;
    }
    try {
        const espnId = team ? espnOf(team) : null;
        const [margins, schedule] = await Promise.all([retrieveMargins(league, season, espnId), retrieveWallSchedule(league, season, espnId)]);
        // empty is "not built yet", which the nightly job or a load can change at any time
        if (margins.length) setCache(Astro, team ? playerCache(league) : seasonCache(league));
        else uncacheable(Astro);
        if (!team) {
            const sides = new Map<number, typeof schedule>();
            for (const g of schedule) for (const id of [Number(g.home_id), Number(g.away_id)]) { const own = sides.get(id); if (own) own.push(g); else sides.set(id, [g]); }
            const all = teams.map((t): LeagueWallTeam => {
                const games = wallGames(scheduleRows(sides.get(espnOf(t)) ?? [], [], espnOf(t)), margins, espnOf(t)), wins = games.filter((g) => g.us > g.them).length;
                return { team: t, games, wins, losses: games.length - wins };
            }).filter((t) => t.games.length).sort((a, b) => b.wins / b.games.length - a.wins / a.games.length || a.team.name.localeCompare(b.team.name));
            return { ...base, all, ready: margins.length > 0 };
        }
        const games = wallGames(scheduleRows(schedule, [], espnId!), margins, espnId!);
        const group = games.some((g) => g.cells) && isFlagLive('bball-wall-group', Astro.locals) ? await readGroup(Astro, league, season, team, games, clock) : undefined;
        return { ...base, games, average: averageRow(games, clock), ready: margins.length > 0, ...(group !== undefined ? { group } : {}) };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} season wall${team ? ` of team ${team.team_id}` : ''}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}

/** The group over the wall. Decorative: a failed read leaves the wall standing, uncached. Nothing is read for a viewer without Plus. */
async function readGroup(Astro: AstroGlobal, league: BasketballLeague, season: number, team: Team, games: WallGame[], clock: Clock): Promise<WallGroup | 'locked' | null> {
    if (!isFeatureEnabled('bball-wall-group', Astro.locals)) return 'locked';
    const q = Astro.url.searchParams;
    try {
        const asked = !!q.get('players');
        const [{ rows, games: played, names }, stints, ids, spans] = await Promise.all([
            retrieveFinder(league, season, team.team_id), asked ? retrieveTeamStints(league, season, team.team_id) : [], asked ? retrieveGameIds(league, season, espnOf(team)) : new Map<string, string>(),
            asked ? retrieveSpans(league, season, team.team_id) : new Map()]);
        const time = new Map<string, number>();
        for (const r of rows) for (const id of fiveOf(r)) time.set(id, (time.get(id) ?? 0) + (r.seconds ?? 0));
        const roster = [...time].sort((a, b) => b[1] - a[1]).map(([id]) => ({ id, name: names.get(id) ?? `#${id}` }));
        const players = parsePicks(q.get('players'), roster.map((p) => p.id)), dropped = players.length !== (q.get('players') ?? '').split(',').length;
        // `with` is a digit a player in the link's order, so it means nothing once a player was dropped from it
        const on = groupSides(players, dropped ? null : q.get('with'));
        // the Lineup Finder's games: a player's time with another team is not time off this floor
        const window = together(rows, played, players, spans), theirs = window ? rows.filter((r) => !window.out.has(r.game_id)) : rows;
        return { roster, players, on, window, wall: players.length ? groupWall(stints, theirs, games, ids, players, on, clock) : null };
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} group over the wall of team ${team.team_id}: ${e}`);
        uncacheable(Astro);
        return null;
    }
}
