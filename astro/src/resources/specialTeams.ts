/** One read of a `usage_st_*` table for the Special Teams Leaders boards (utils/specialTeams.ts). */
import { leagueSource } from '../utils/league';
import { FG_LONG_MAX, listedSpecial, SPECIAL_BOARDS, SPECIAL_READ, specialSeasons, type SpecialRow, type SpecialView } from '../utils/specialTeams';
import type { FootballLeague } from '../utils/teamLeaders';
import { requestTable, type SdvPin } from './sdv/transport';

export function specialTeamsQuery(league: FootballLeague, { board, sort, season }: SpecialView): URLSearchParams {
    const { count, stats } = SPECIAL_BOARDS[board];
    const [minColumn, min] = stats.find((s) => s.key === sort)!.min ?? [count, 1];
    const q = new URLSearchParams({
        select: [...new Set(['season', 'player_id', 'player_name', 'pos_team', 'pos_team_id', 'games', count, minColumn, ...stats.map((s) => s.key)])].join(','),
        order: `-${sort}`,
        limit: String(SPECIAL_READ),
        // drops the rows without the stat, which a descending order would list first
        [`${sort}__gte`]: '-1000000',
        [`${minColumn}__gte`]: String(min),
    });
    if (sort === 'fg_long') q.set('fg_long__lte', String(FG_LONG_MAX));
    if (season === null) q.set('season__gte', String(specialSeasons(league, board)[0]));
    else q.set('season', String(season));
    return q;
}

/** `null` when the read failed, so the page says the board is unavailable rather than showing an empty one as the truth. */
export async function retrieveSpecialTeams(league: FootballLeague, view: SpecialView, pin?: SdvPin): Promise<SpecialRow[] | null> {
    try {
        const body = await requestTable<SpecialRow>(SPECIAL_BOARDS[view.board].table, {
            source: leagueSource(league), query: specialTeamsQuery(league, view), cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: 20_000, pin,
        });
        return listedSpecial(body.data, view);
    } catch (err) {
        console.error(`ERROR while loading ${league} special teams ${view.board}: ${err}`);
        return null;
    }
}
