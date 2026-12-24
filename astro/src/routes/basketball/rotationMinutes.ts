/** Page-side step of /<league>/teams/rotation ('bball-rotation-minutes', ACC-2026-0521): ?team=&season=&games=, over one team-season's stretches on the floor. */
import type { AstroGlobal } from 'astro';
import { BASKETBALL, regulationFor } from '../../basketball/config';
import type { Team } from '../../nba/data/teams';
import { retrievePeople, retrieveTeamStints } from '../../resources/lineupFinder';
import { isFeatureEnabled } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { pickGames, ROTATION_GAMES, rotationMinutes, type Rotation, type RotationGames } from '../../utils/rotationMinutes';
import { playerCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';

export interface RotationParams { league: BasketballLeague; seasons: number[]; season: number; current: number; teams: Team[]; team: Team | null; last: RotationGames; periods: number; periodMinutes: number; rotation: Rotation | null }
export type RotationPrep = { notFound: true } | { unavailable: true } | RotationParams;

export async function prepareRotation(Astro: AstroGlobal, league: BasketballLeague): Promise<RotationPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-rotation-minutes', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const module = BASKETBALL[league].teams, q = Astro.url.searchParams, last = ROTATION_GAMES.find((g) => g === q.get('games')) ?? 'all';
    const teams = module.all.map((t) => module.inSeason(t.team_id, season)).filter((t): t is Team => t !== undefined).sort((a, b) => a.name.localeCompare(b.name));
    const team = teams.find((t) => String(t.team_id) === q.get('team')) ?? null, { periods, periodMinutes } = regulationFor(league, season);
    const base = { league, seasons, season, current, teams, team, last, periods, periodMinutes };
    if (!team) {
        setCache(Astro, playerCache(league));
        return { ...base, rotation: null };
    }
    try {
        const [stints, { games, names }] = await Promise.all([retrieveTeamStints(league, season, team.team_id), retrievePeople(league, season, team.team_id)]);
        const rotation = rotationMinutes(stints, pickGames(stints, new Map(games.map((g) => [g.id, g.date])), last), names, { periods, periodMinutes });
        if (rotation.players.length) setCache(Astro, playerCache(league));
        else uncacheable(Astro);
        return { ...base, rotation };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} rotation of team ${team.team_id}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
