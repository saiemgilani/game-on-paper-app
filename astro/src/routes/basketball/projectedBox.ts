/** Page-side step of /nba/projections ('bball-projected-box', ACC-2026-0426): ?date=&team=, the day and one of its teams. A Plus page once 'gop-plus' launches (BBALL_PLUS_FLAGS): the card, and no read. */
import type { AstroGlobal } from 'astro';
import { listedSeasons } from '../../basketball/config';
import { retrieveProjectedDay, retrieveProjections } from '../../resources/projectedBox';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { easternDate } from '../../utils/gameInfo';
import { gamesOf, gradesOf, type Grades, type ProjectedGame } from '../../utils/projectedBox';
import { setCache, uncacheable } from './cache';

export interface ProjectedBoxParams { gradesUnavailable: boolean; season: number; day: string; previous: string | null; next: string | null; games: ProjectedGame[]; game: ProjectedGame | null; grades: Grades | null }
export type ProjectedBoxPrep = { notFound: true } | { locked: true } | { unavailable: true } | { none: true } | ProjectedBoxParams;

export async function prepareProjectedBox(Astro: AstroGlobal): Promise<ProjectedBoxPrep> {
    Astro.locals.league = 'nba';
    if (!isFlagLive('bball-projected-box', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (!isFeatureEnabled('bball-projected-box', Astro.locals)) return { locked: true };
    const season = listedSeasons('nba').at(-1)!, today = easternDate(new Date().toISOString())!;
    try {
        const { grades, near } = await retrieveProjections(season, today);
        const asked = Astro.url.searchParams.get('date');
        // A missing date index cannot prove an empty season or justify sending
        // a reader following a historical link to a different slate.
        if (grades === null && (!near.length || (asked && !near.some(r => r.game_date === asked)))) {
            uncacheable(Astro);
            return { unavailable: true };
        }
        const days = [...new Set([...(grades ?? []), ...near].map((r) => r.game_date))].sort();
        // before a season's fourth round of games, or before its first build
        if (!days.length) { uncacheable(Astro); return { none: true }; }
        const day = days.find((d) => d === asked) ?? days.find((d) => d >= today) ?? days.at(-1)!, at = days.indexOf(day);
        const here = near.filter((r) => r.game_date === day);
        const games = gamesOf(here.length ? here : await retrieveProjectedDay(season, day));
        // a team plays once a day, so it names the game
        const team = Number(Astro.url.searchParams.get('team'));
        if (grades === null) uncacheable(Astro);
        else setCache(Astro, { maxAge: 30 * 60, swr: 60 * 60, tags: ['nba'] });
        return { season, day, previous: days[at - 1] ?? null, next: days[at + 1] ?? null, games, game: games.find((g) => g.home.id === team || g.away.id === team) ?? games[0] ?? null, gradesUnavailable: grades === null, grades: grades === null ? null : gradesOf(grades) };
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} projected box scores: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
