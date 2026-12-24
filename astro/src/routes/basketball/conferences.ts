/**
 * Page-side step of /<mbb|wbb>/conferences ('bball-conferences', ACC-2026-0506): the season's team ratings, conference members and
 * conference games, joined by utils/conferenceStrength.ts. The template is components/routes/ConferencesRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import { retrieveConferenceRows } from '../../resources/nbaShots';
import { retrieveRows, retrieveRowsFrom } from '../../resources/sdv';
import { conferenceBoard, type ConferenceGameRow, type ConferenceLine, type StrengthRow } from '../../utils/conferenceStrength';
import { isFeatureEnabled } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { seasonCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';

/** Nightly tables. */
const TTL = 6 * 60 * 60;

export interface ConferencesParams {
    season: number;
    seasons: number[];
    current: number;
    board: ConferenceLine[];
    /** ?conference=: the one whose standings show */
    selected: ConferenceLine | null;
}

export type ConferencesPrep = { notFound: true } | { unavailable: true } | ConferencesParams;

export async function prepareConferences(Astro: AstroGlobal, league: BasketballLeague): Promise<ConferencesPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-conferences', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const s = String(season);
    let board: ConferenceLine[];
    try {
        const [strength, groups, games] = await Promise.all([
            retrieveRows<StrengthRow>(league, 'team_strength', { season: s, select: 'team_id,wins,losses,adj_net_rtg,adj_net_rtg_rank', limit: '500' }, TTL, true),
            retrieveConferenceRows(season, league),
            // conference tournament games carry TRNMNT and never count in the standings
            retrieveRowsFrom<ConferenceGameRow>(BASKETBALL[league].gamesSource, 'schedule', { season: s, conference_competition: 'true', type_abbreviation: 'STD',
                select: 'home_id,away_id,home_score,away_score,status_type_completed', limit: '8000' }, TTL, true),
        ]);
        board = conferenceBoard(strength, groups.teams, groups.groups, games);
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} conferences: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    if (board.length) setCache(Astro, seasonCache(league));
    else uncacheable(Astro);
    const id = Astro.url.searchParams.get('conference');
    return { season, seasons, current, board, selected: board.find((c) => c.id === id) ?? null };
}
