/**
 * Page-side step of /<league>/players/ranks ('bball-player-rank-table', ACC-2026-0227), all four leagues: ?season=, ?view= (per game, per 36
 * minutes, shooting), ?sort= and, in college, ?conference=. A rank is always the player's place among every qualified player of the season, a
 * conference's list included. The template is components/routes/PlayerRanksRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { filterByConference, scatterConferenceOptions, type ConferenceOption } from '../../basketball/dashboards';
import { retrieveConferenceRows } from '../../resources/nbaShots';
import { retrievePlayerRanks, retrieveRankLinks, retrieveRankNames, type PlayerRankRow } from '../../resources/playerSeasonRanks';
import { isFeatureEnabled } from '../../utils/features';
import { PRO_LEAGUES, type BasketballLeague } from '../../utils/league';
import { byRank, RANK_VIEWS, rankScales, type RankScale, type RankView } from '../../utils/playerRanks';
import { seasonCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';

/** ESPN's player box scores start here; a season before it has no ranks. */
const FIRST_SEASON = 2002;
/** The most players the table lists. */
export const RANK_ROWS = 100;

export interface PlayerRanksParams {
    season: number; seasons: number[]; current: number; view: RankView; sort: string;
    rows: PlayerRankRow[];
    /** players ranked in the sorted stat, after the conference filter */
    listed: number;
    /** each stat's ranked players, league-wide */
    scales: Map<string, RankScale>;
    /** the minutes that qualify, and how many players have them */
    minMinutes: number; qualified: number;
    names: Map<number, string>;
    /** null in college, whose player pages take the ESPN id */
    links: Map<number, number> | null;
    /** college; absent when the conference read failed, and then nothing is filtered */
    conference?: { options: ConferenceOption[]; selected: string };
}

export async function preparePlayerRanks(Astro: AstroGlobal, league: BasketballLeague): Promise<{ notFound: true } | { unavailable: true } | PlayerRanksParams> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-player-rank-table', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const { season: asked, seasons: listed, current } = resolveBasketballSeason(Astro, league);
    const q = Astro.url.searchParams, seasons = listed.filter((s) => s >= FIRST_SEASON);
    const view: RankView = (['per36', 'shooting'] as const).find((v) => v === q.get('view')) ?? 'game';
    const { stats, first } = RANK_VIEWS[view], sort = stats.find((s) => s.ranked !== false && s.key === q.get('sort'))?.key ?? first;
    let season = Math.max(asked, FIRST_SEASON), degraded = false;
    const soft = <T>(what: string, p: Promise<T>): Promise<T | undefined> => p.catch((e: any) => { console.error(`ERROR while loading the ${league} ${season} ${what} for the player ranks: ${e}`); degraded = true; return undefined; });
    try {
        let all = await retrievePlayerRanks(league, season, view);
        // before a season's first games the bare page shows the last one's; an asked season is never swapped
        if (!all.length && !q.get('season') && seasons.includes(season - 1)) all = await retrievePlayerRanks(league, --season, view);
        const [names, links, conf] = await Promise.all([
            all.length ? retrieveRankNames(league, season) : new Map<number, string>(),
            all.length ? soft('player ids', retrieveRankLinks(league, season)) : null,
            PRO_LEAGUES.includes(league) ? undefined : soft('conferences', retrieveConferenceRows(season, league)),
        ]);
        let rows = all, conference: PlayerRanksParams['conference'];
        if (conf) {
            const options = scatterConferenceOptions(conf.teams, conf.groups, season, league);
            const selected = options.find((o) => o.slug === q.get('conference'))?.slug ?? 'all';
            conference = { options, selected };
            if (selected !== 'all') rows = filterByConference(all.map((r) => ({ ...r, team_id: Number(r.team_id) })) as (PlayerRankRow & { team_id: number })[], conf.teams, selected);
        }
        const ranked = byRank(rows, sort);
        if (all.length && !degraded) setCache(Astro, seasonCache(league));
        else uncacheable(Astro);
        return {
            season, seasons, current, view, sort, names, conference, rows: ranked.slice(0, RANK_ROWS), listed: ranked.length,
            links: links === undefined ? new Map() : links, scales: rankScales(all, stats), minMinutes: all[0]?.min_minutes ?? 0, qualified: all.length,
        };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} player ranks: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
