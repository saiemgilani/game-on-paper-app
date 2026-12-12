/**
 * Basketball Season Search (ACC-2026-0360, behind 'bball-season-search'): football's stat-threshold search
 * (utils/statSearch.ts) over the Data API's `{lg}.player_season_box_rates` (ESPN-keyed, one row per athlete and
 * season under the athlete's last team; the pros' regular season with the All-Star Game, every college game). Kept free of the Data API client so the middleware can import the path gate.
 *
 * As in football, the whitelist is all that stands between the query string and the API: the generic table route
 * ignores an unknown `<col>__gte`.
 */
import type { BasketballLeague } from './league';

export const BBALL_SEASON_SEARCH_FLAG = 'bball-season-search';

export const BBALL_STAT_FILTERS: Record<string, string> = {
    pts: 'Pts',
    reb: 'Reb',
    ast: 'Ast',
    games: 'Games',
    minutes: 'Min',
};

const PATH_RE = /^\/(nba|wnba|mbb|wbb)\/search\/seasons\/?$/;

/** The league of a basketball Season Search path, or null. */
export function bballSeasonSearchLeague(pathname: string): BasketballLeague | null {
    return (PATH_RE.exec(pathname)?.[1] as BasketballLeague | undefined) ?? null;
}
