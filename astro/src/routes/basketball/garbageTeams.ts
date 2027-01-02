/** Page-side step of /<league>/teams/garbage-time ('bball-garbage-free'): ?season=&sort=, every team without garbage time. A Plus page once 'gop-plus' launches, like the on/off and lineup splits: the card, and no read. */
import type { AstroGlobal } from 'astro';
import { teamThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { retrieveLeagueGarbage } from '../../resources/situational';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { GARBAGE_SORTS, garbageTeams, sortGarbageTeams, type GarbageSort, type GarbageTeam } from '../../utils/garbageFree';
import type { BasketballLeague } from '../../utils/league';
import { playerCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';

export interface GarbageTeamsParams { league: BasketballLeague; seasons: number[]; season: number; current: number; sort: GarbageSort; rows: (GarbageTeam & { info: Team })[] }
export type GarbageTeamsPrep = { notFound: true } | { locked: true } | { unavailable: true } | GarbageTeamsParams;

export async function prepareGarbageTeams(Astro: AstroGlobal, league: BasketballLeague): Promise<GarbageTeamsPrep> {
    Astro.locals.league = league;
    if (!isFlagLive('bball-garbage-free', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (!isFeatureEnabled('bball-garbage-free', Astro.locals)) return { locked: true };
    const { season, seasons, current } = resolveBasketballSeason(Astro, league), sort = GARBAGE_SORTS.find((s) => s === Astro.url.searchParams.get('sort')) ?? 'net';
    try {
        // college's rows include opponents from outside Division I, which have no page and no season of their own
        const rows = garbageTeams(await retrieveLeagueGarbage(league, season)).flatMap((r) => { const info = teamThen(league, r.team, season); return info ? [{ ...r, info }] : []; });
        if (rows.length) setCache(Astro, playerCache(league));
        else uncacheable(Astro);
        return { league, seasons, season, current, sort, rows: sortGarbageTeams(rows, sort) };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} teams without garbage time: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
