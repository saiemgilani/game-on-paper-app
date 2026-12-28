// src/routes/basketball/coaches.ts
/**
 * Page-side step of /<league>/coaches (BB-G9, behind 'bball-coaches' or, for MBB/WBB, 'bball-college-coaches', inside the league's flag): the board, the
 * season (none = careers, as football's /coaches) and the sort from the query, then one Data API read. The template is
 * components/routes/BasketballCoachesRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { coachBoardCheck } from '../../resources/sdv/coachChecks';
import { publicationTTL } from '../../resources/sdv/publication';
import { retrieveRows } from '../../resources/sdv';
import { coachOpenDir, parseCoachDir, type CoachRow, type CoachSortDir } from '../../utils/coaches';
import { isFeatureEnabled } from '../../utils/features';
import { BBALL_COACH_FIRST_SEASON, bballCoachBoard, bballCoachSelect, bballCoachSort, type BballCoachLeague } from '../../utils/bballCoaches';
import { LEAGUES } from '../../utils/league';
import { seasonCache, setCache, uncacheable } from './cache';

/** The pros' tables move once a night (the season-products timer), college's when a finished season is built: the season pages' window. */
const TTL = 6 * 60 * 60;
/**
 * Read caps per league, so a bad filter can't page silently: a pro season is at most ~40 coach rows and the pros' careers
 * a few hundred; a college season ~365 (D-I) and its careers ~800 since 2014 (780 MBB, 752 WBB on 2026-12-12).
 */
const SEASON_LIMIT: Record<BballCoachLeague, string> = { nba: '100', wnba: '100', mbb: '500', wbb: '500' };
const CAREERS_LIMIT: Record<BballCoachLeague, string> = { nba: '1000', wnba: '1000', mbb: '2000', wbb: '2000' };

export interface BasketballCoachesParams {
    league: BballCoachLeague;
    /** newest first */
    seasons: number[];
    /** null: the careers board */
    season: number | null;
    board: string;
    sort: string;
    /** the way the rows run, `?dir=` or the column's own; undefined (best first, no second way) with 'coach-sort-dir' off */
    dir?: CoachSortDir;
    rows: CoachRow[];
}

export type BasketballCoachesPrep = { unavailable: true } | BasketballCoachesParams;

export async function prepareBasketballCoaches(Astro: AstroGlobal, league: BballCoachLeague): Promise<BasketballCoachesPrep> {
    Astro.locals.league = league;
    const sp = Astro.url.searchParams;
    const seasons = LEAGUES[league].seasons.filter((s) => s >= BBALL_COACH_FIRST_SEASON[league]).toSorted((a, b) => b - a);
    const asked = Number(sp.get('season'));
    const season = seasons.includes(asked) ? asked : null;
    const board = bballCoachBoard(sp.get('board'));
    const column = bballCoachSort(board, sp.get('sort'));
    const sort = column.key;
    const dir = isFeatureEnabled('coach-sort-dir', Astro.locals) ? parseCoachDir(sp.get('dir')) ?? coachOpenDir(column) : undefined;
    const select = bballCoachSelect(season === null);
    let rows: CoachRow[];
    try {
        const limit = season === null ? CAREERS_LIMIT[league] : SEASON_LIMIT[league];
        const table = season === null ? 'coach_careers' : 'coach_seasons';
        const query: Record<string, string> = season === null ? { select, limit } : { season: String(season), select, limit };
        rows = await retrieveRows<CoachRow>(league, table, query, publicationTTL(TTL), true, coachBoardCheck(season, Number(limit), select));
    } catch {
        console.error(`ERROR while loading the ${league} coach ${season ?? 'careers'} board`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    // an empty season is not ingested yet: never hold the empty page for the season window
    if (rows.length > 0) setCache(Astro, seasonCache(league));
    else uncacheable(Astro);
    return { league, seasons, season, board: board.slug, sort, ...(dir ? { dir } : {}), rows };
}
