/** Page-side step of /<mbb|wbb>/teams/preseason ('bball-preseason', ACC-2026-0316): the season's outlook and today's ratings. The template is components/routes/PreseasonRoute.astro. */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import { NBA_READ_TIMEOUT_MS } from '../../resources/nbaGames';
import { retrieveRows, retrieveRowsFrom } from '../../resources/sdv';
import { isFeatureEnabled } from '../../utils/features';
import { OUTLOOK_COLUMNS, PRESEASON_SORTS, preseasonBoard, sortPreseason, type NowRow, type OutlookRow, type PreseasonLine, type PreseasonSort } from '../../utils/preseasonBoard';
import { seasonCache, setCache, uncacheable } from './cache';
import type { CollegeLeague } from './runs';
import { resolveBasketballSeason } from './season';

/** Nightly tables. */
const TTL = 6 * 60 * 60;

export interface PreseasonParams {
    season: number; seasons: number[]; current: number; sort: PreseasonSort;
    /** the conference shown, or null for all */
    conference: string | null;
    conferences: { id: string; name: string }[];
    lines: PreseasonLine[];
    /** every team's lowest and highest range end, so a conference's strips keep the league's scale */
    scale: [number, number];
    teams: number;
    /** false before the season's first games: nobody is known to be back or gone, and the schedule may still be filling in */
    started: boolean;
}

export async function preparePreseason(Astro: AstroGlobal, league: CollegeLeague): Promise<{ notFound: true } | { unavailable: true } | PreseasonParams> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-preseason', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const { season: asked, seasons, current } = resolveBasketballSeason(Astro, league);
    const q = Astro.url.searchParams, sort = PRESEASON_SORTS.find((k) => k === q.get('sort')) ?? 'rank';
    const read = async (of: number) => {
        const s = String(of);
        const [outlook, strength] = await Promise.all([
            retrieveRowsFrom<OutlookRow>(BASKETBALL[league].gamesSource, 'preseason_outlook', { season: s, select: OUTLOOK_COLUMNS, limit: '500' }, TTL, true, NBA_READ_TIMEOUT_MS),
            retrieveRows<NowRow>(league, 'team_strength', { season: s, select: 'team_id,wins,losses,adj_net_rtg_rank', limit: '500' }, TTL, true, undefined, NBA_READ_TIMEOUT_MS),
        ]);
        return preseasonBoard(outlook, strength);
    };
    let season = asked, board: PreseasonLine[];
    try {
        board = await read(season);
        // the bare page, before the newest season has its outlook, is last season's; an asked season is never swapped
        if (!board.length && !q.get('season') && seasons.includes(season - 1)) board = await read(--season);
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} preseason outlook: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    if (board.length) setCache(Astro, seasonCache(league));
    else uncacheable(Astro);
    const names = new Map(board.flatMap((l) => (l.conferenceId ? [[l.conferenceId, l.conference ?? l.conferenceId] as const] : [])));
    const wanted = q.get('conference'), conference = wanted && names.has(wanted) ? wanted : null;
    return {
        season, seasons, current, sort, conference,
        conferences: [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
        lines: sortPreseason(conference ? board.filter((l) => l.conferenceId === conference) : board, sort),
        scale: [Math.min(...board.map((l) => l.lo)), Math.max(...board.map((l) => l.hi))], teams: board.length,
        started: board.some((l) => l.back !== null),
    };
}
