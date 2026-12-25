/** Page-side step of /<mbb|wbb>/teams/preseason ('bball-preseason', ACC-2026-0316): the season's outlook and today's ratings. The template is components/routes/PreseasonRoute.astro. */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import { retrieveRows, retrieveRowsFrom } from '../../resources/sdv';
import { isFeatureEnabled } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { OUTLOOK_COLUMNS, PRESEASON_SORTS, preseasonBoard, sortPreseason, type NowRow, type OutlookRow, type PreseasonLine, type PreseasonSort } from '../../utils/preseasonBoard';
import { seasonCache, setCache, uncacheable } from './cache';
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
}

export async function preparePreseason(Astro: AstroGlobal, league: BasketballLeague): Promise<{ notFound: true } | { unavailable: true } | PreseasonParams> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-preseason', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const q = Astro.url.searchParams, s = String(season), sort = PRESEASON_SORTS.find((k) => k === q.get('sort')) ?? 'rank';
    let board: PreseasonLine[];
    try {
        const [outlook, strength] = await Promise.all([
            retrieveRowsFrom<OutlookRow>(BASKETBALL[league].gamesSource, 'preseason_outlook', { season: s, select: OUTLOOK_COLUMNS, limit: '500' }, TTL, true),
            retrieveRows<NowRow>(league, 'team_strength', { season: s, select: 'team_id,wins,losses,adj_net_rtg_rank', limit: '500' }, TTL, true),
        ]);
        board = preseasonBoard(outlook, strength);
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} preseason outlook: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    if (board.length) setCache(Astro, seasonCache(league));
    else uncacheable(Astro);
    const names = new Map(board.flatMap((l) => (l.conferenceId ? [[l.conferenceId, l.conference ?? l.conferenceId] as const] : [])));
    const asked = q.get('conference'), conference = asked && names.has(asked) ? asked : null;
    return {
        season, seasons, current, sort, conference,
        conferences: [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
        lines: sortPreseason(conference ? board.filter((l) => l.conferenceId === conference) : board, sort),
        scale: [Math.min(...board.map((l) => l.lo)), Math.max(...board.map((l) => l.hi))], teams: board.length,
    };
}
