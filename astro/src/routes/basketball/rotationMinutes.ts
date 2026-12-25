/** Page-side step of /<league>/teams/rotation ('bball-rotation-minutes', ACC-2026-0521): ?team=&season=&games=&player=, over one team-season's stretches on the floor. */
import type { AstroGlobal } from 'astro';
import { regulationFor } from '../../basketball/config';
import { teamsThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { retrieveBuilds, retrievePeople, retrieveTeamStints } from '../../resources/lineupFinder';
import { isFeatureEnabled } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { spotMinutes, type SpotMinutes } from '../../utils/positionMinutes';
import { pickGames, playerShifts, ROTATION_GAMES, rotationMinutes, type Rotation, type RotationGames, type ShiftGame } from '../../utils/rotationMinutes';
import { playerCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';

export interface RotationParams { league: BasketballLeague; seasons: number[]; season: number; current: number; teams: Team[]; team: Team | null; last: RotationGames; periods: number; periodMinutes: number; rotation: Rotation | null; /** ?player=: one player's stretches, game by game; null for the whole team, or someone who was not on it */ shifts: { id: string; name: string; games: ShiftGame[] } | null; /** the minutes by position; undefined with no team or one player, 'none' when too few are listed, null when the read failed */ spots?: SpotMinutes | 'none' | null }
export type RotationPrep = { notFound: true } | { unavailable: true } | RotationParams;

export async function prepareRotation(Astro: AstroGlobal, league: BasketballLeague): Promise<RotationPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-rotation-minutes', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const q = Astro.url.searchParams, last = ROTATION_GAMES.find((g) => g === q.get('games')) ?? 'all';
    const teams = teamsThen(league, season);
    const team = teams.find((t) => String(t.team_id) === q.get('team')) ?? null, { periods, periodMinutes } = regulationFor(league, season);
    const base = { league, seasons, season, current, teams, team, last, periods, periodMinutes };
    if (!team) {
        setCache(Astro, playerCache(league));
        return { ...base, rotation: null, shifts: null };
    }
    try {
        const [stints, { games, names }] = await Promise.all([retrieveTeamStints(league, season, team.team_id), retrievePeople(league, season, team.team_id)]);
        const picked = pickGames(stints, new Map(games.map((g) => [g.id, g.date])), last), reg = { periods, periodMinutes };
        const rotation = rotationMinutes(stints, picked, names, reg), asked = q.get('player') ?? '', id = stints.some((s) => String(s.player_id) === asked) ? asked : null;
        const shifts = id ? { id, name: names.get(id) ?? `#${id}`, games: playerShifts(stints, picked, games, id, reg) } : null;
        let spots: RotationParams['spots'];
        if (rotation.players.length && !shifts) {
            try {
                spots = spotMinutes(stints, picked, names, await retrieveBuilds(league, season, team.team_id)) ?? 'none';
            } catch (e) {
                console.error(`ERROR while loading the ${league} ${season} positions of team ${team.team_id}: ${e}`);
                spots = null;
            }
        }
        if (rotation.players.length && spots !== null) setCache(Astro, playerCache(league));
        else uncacheable(Astro);
        return { ...base, rotation, shifts, ...(spots !== undefined ? { spots } : {}) };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} rotation of team ${team.team_id}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
