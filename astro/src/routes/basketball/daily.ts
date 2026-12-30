// src/routes/basketball/daily.ts
/**
 * Page-side step of /<nba|wnba>/daily, "The Daily" (ACC-2026-0426, behind 'bball-daily'): who moved in the latest ratings
 * update and why, then today's games through the hub's own reads (ESPN's current day, each game's market line). The two
 * halves are independent: a failed ratings read leaves the games up, and the page is then not cached.
 *
 * The ratings are 'bball-current-impact' / 'wnba-current-impact' numbers. They come with the page (owner and Akshay,
 * 2026-12-23), so before Plus launches a visitor sees them here while those flags stay closed everywhere else; only 'off'
 * hides them. Once 'gop-plus' launches, a viewer without Plus gets the Plus card and no ratings read is made for the render.
 */
import type { AstroGlobal } from 'astro';
import { DateTime } from 'luxon';
import { basketball } from '../../basketball/config';
import { proSeasonOf, type ProLeague } from '../../features/playoffPicture/basketball/standings';
import { currentImpactFlag, hasCurrentImpact, retrieveImpactUpdate } from '../../resources/currentImpact';
import { retrieveGameLines, type GameLineRow } from '../../resources/gameLines';
import { IMPACT_FLOOR } from '../../resources/leaderboards';
import type { HubLine } from '../../basketball/hub';
import { movers, type Movers } from '../../utils/bballDaily';
import { FLAGS, isPlusClosed, isPlusLaunched } from '../../utils/features';
import { seasonCache, setCache, uncacheable } from './cache';
import { hubLines } from './hub';
import { prepareBasketballScoreboard, type BasketballScoreboardParams } from './scoreboard';

type DailyRatings =
    /** the league's ratings flag is off: no section */
    | { state: 'hidden' }
    /** Plus has launched and this viewer has none: the Plus card */
    | { state: 'locked' }
    | { state: 'failed' }
    /** no rating date yet this season, or only opening night's (asOf) */
    | { state: 'none'; asOf: string | null }
    | { state: 'ok'; asOf: string; previous: string; movers: Movers; /** the offensive possessions a listed player had by `previous` */ floor: number };

export interface DailyParams {
    league: ProLeague;
    /** the season being played, or about to be (END year) */
    season: number;
    board: BasketballScoreboardParams;
    /** ESPN game id -> its line; a game without one is absent */
    lines: Record<string, HubLine>;
    ratings: DailyRatings;
    /** the live board's games are on the league's own date today: ESPN keeps last night's until about noon, and an off-season
     *  board opens on the next season's first day */
    tonight: boolean;
}

async function prepareRatings(Astro: AstroGlobal, league: ProLeague, season: number): Promise<DailyRatings> {
    const flag = currentImpactFlag(league);
    if (!(Astro.locals.flagOverrides?.[flag] ?? FLAGS[flag] !== 'off') || !hasCurrentImpact(league, season)) return { state: 'hidden' };
    if (isPlusLaunched(Astro.locals) && isPlusClosed(Astro.locals)) return { state: 'locked' };
    try {
        const u = await retrieveImpactUpdate(league, season);
        if (!u.asOf || !u.previous) return { state: 'none', asOf: u.asOf };
        // both dates have players, or the table is mid-reload: never "nobody moved"
        if (!u.now.length || !u.before.length || !u.players.length) throw new Error(`no rows on ${u.previous} or ${u.asOf}`);
        setCache(Astro, seasonCache(league));
        return { state: 'ok', asOf: u.asOf, previous: u.previous, movers: movers(u, IMPACT_FLOOR[league]), floor: IMPACT_FLOOR[league] };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} ratings update for The Daily: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { state: 'failed' };
    }
}

export async function prepareDaily(Astro: AstroGlobal, league: ProLeague, today = new Date()): Promise<DailyParams> {
    const season = proSeasonOf(league, today);
    const [ratings, games] = await Promise.all([
        prepareRatings(Astro, league, season),
        (async () => {
            const board = await prepareBasketballScoreboard(Astro, league, { today: true });
            // `today` sends no ?date= or ?group=, the only inputs a bad-date answer comes from
            if ('badDate' in board) throw new Error(`${league} daily: the scoreboard refused its own current day`);
            const ids = board.games.filter((g) => g.season?.year != null).map((g) => ({ id: g.id, season: g.season.year }));
            const rows: Map<string, GameLineRow> = ids.length ? await retrieveGameLines(league, ids) : new Map();
            return { board, lines: hubLines(board, rows) };
        })(),
    ]);
    const day = DateTime.fromJSDate(today, { zone: basketball(league).scoreboardTimeZone }).toISODate();
    return { league, season, ...games, ratings, tonight: games.board.isLive && games.board.day === day };
}
