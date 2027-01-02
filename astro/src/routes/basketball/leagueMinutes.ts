/** Page-side step of /nba/players/minutes ('bball-league-minutes'): ?team=&sort=, every player's next game. A Plus page once 'gop-plus' launches, like the projected box scores it reads: the card, and no read. */
import type { AstroGlobal } from 'astro';
import { listedSeasons } from '../../basketball/config';
import { retrieveNextGames } from '../../resources/projectedBox';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { easternDate } from '../../utils/gameInfo';
import { MINUTES_SORTS, nextGames, sortMinutes, type MinutesRow, type MinutesSort } from '../../utils/leagueMinutes';
import { setCache, uncacheable } from './cache';

export interface LeagueMinutesParams { sort: MinutesSort; /** the team shown, or null for the league */ team: number | null; /** the teams with a game ahead */ teams: number[]; rows: MinutesRow[]; /** Eastern time without a zone */ built: string | null }
export type LeagueMinutesPrep = { notFound: true } | { locked: true } | { unavailable: true } | { none: true } | LeagueMinutesParams;

export async function prepareLeagueMinutes(Astro: AstroGlobal): Promise<LeagueMinutesPrep> {
    Astro.locals.league = 'nba';
    if (!isFlagLive('bball-league-minutes', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (!isFeatureEnabled('bball-league-minutes', Astro.locals)) return { locked: true };
    const season = listedSeasons('nba').at(-1)!, today = easternDate(new Date().toISOString())!, q = Astro.url.searchParams;
    try {
        const read = await retrieveNextGames(season, today), rows = nextGames(read, today);
        // the offseason, before a season's fourth round of games, or a day the build has not run
        if (!rows.length) { uncacheable(Astro); return { none: true }; }
        const teams = [...new Set(rows.map((r) => r.team))], team = teams.find((t) => String(t) === q.get('team')) ?? null;
        const sort = MINUTES_SORTS.find((s) => s === q.get('sort')) ?? 'minutes';
        setCache(Astro, { maxAge: 30 * 60, swr: 60 * 60, tags: ['nba'] });
        return { sort, team, teams, rows: sortMinutes(team === null ? rows : rows.filter((r) => r.team === team), sort), built: read.map((r) => r.built_at).sort().at(-1) ?? null };
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} league minutes: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
