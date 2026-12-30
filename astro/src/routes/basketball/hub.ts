/**
 * Page-side step of BB-G47's league hub (/<league> behind 'bball-hub'): ESPN's current day through the scoreboard's own
 * prepare (same read, same cache policy, the default college group), each game's market line from game_lines, and the page
 * index. The template is components/routes/BasketballHubRoute.astro.
 *
 * Extension points: BB-G48 ("Tonight": standouts, the most dramatic games) and BB-G49 (snapshots, matchup predictor, follow a
 * team) add their own fields to BasketballHubParams and their own sections to the template; nothing here needs to change.
 */
import type { AstroGlobal } from 'astro';
import { prepareBasketballScoreboard, type BasketballScoreboardParams } from './scoreboard';
import { retrieveGameLines, type GameLineRow } from '../../resources/gameLines';
import { followTeams, hubIndex, hubLine, sparkline, standouts, warLeaders, type FollowTeam, type HubLine, type HubLink, type Standout, type WarLeader } from '../../basketball/hub';
import { latestBoxDay, retrieveDayBox, retrieveFinalsWp } from '../../resources/hubTonight';
import { retrieveFollowSchedule, retrieveFollowStandings, retrieveFollowStrength, retrieveWarLeaders } from '../../resources/hubDashboards';
import { retrieveTrending } from '../../resources/hubTrending';
import { isFeatureEnabled } from '../../utils/features';
import { trendResults, trendStart, type TrendResult } from '../../utils/hubTrending';
import { cleanAbbreviation } from '../../utils/misc';
import { LEAGUES, PRO_LEAGUES, type BasketballLeague } from '../../utils/league';
import { uncacheable } from './cache';

export interface BasketballHubParams {
    board: BasketballScoreboardParams;
    /** ESPN game id -> its line; a game without one is absent */
    lines: Record<string, HubLine>;
    index: HubLink[];
    /** BB-G48, behind 'bball-hub-tonight'; absent with the flag off */
    tonight?: HubTonight;
    /** BB-G49, behind 'bball-hub-dashboards'; absent with the flag off */
    dashboards?: HubDashboards;
    /** ACC-2026-0510, behind 'bball-hub-trending'; absent with the flag off */
    trending?: HubTrending;
}

interface HubTrending {
    /** the window's first and last day, the day before the board's */
    from: string;
    to: string;
    /** null when a read behind them failed; both empty (the offseason): no section */
    results: TrendResult[] | null;
    games: (Standout & { day: string })[] | null;
}

interface HubDashboards {
    /** the WAR board's season (end year) */
    warSeason: number;
    war: WarLeader[];
    /** every team the "follow a team" picker offers, with what its card shows; the browser keeps the choice */
    follow: FollowTeam[];
}

interface HubTonight {
    /** the day the standouts are from: the board's, or the last ingested day within the preceding week */
    day: string | null;
    standouts: Standout[];
    /** ESPN game id -> its card's sparkline points; a final without ingested play_wp is absent */
    sparklines: Record<string, string>;
}

/** The standouts read: the board's day when it has a final, else (or when that day is not ingested yet) the last available day within the week. */
async function prepareTonight(league: BasketballLeague, board: BasketballScoreboardParams): Promise<HubTonight> {
    const finals = board.games.filter((g) => (g.competitions[0].status ?? g.status)?.type?.completed === true && g.season?.year != null)
        .map((g) => ({ id: g.id, season: g.season.year }));
    const seasons = LEAGUES[league].seasons;
    const season = board.games.find((g) => g.season?.year != null)?.season.year ?? seasons[seasons.length - 1];
    const dayBox = async () => {
        if (finals.length) { const r = await retrieveDayBox(league, season, board.day); if (r.length) return { day: board.day, r }; }
        const r = await retrieveDayBox(league, season, board.nav.prev);
        if (r.length) return { day: board.nav.prev, r };
        const day = await latestBoxDay(league, season, trendStart(board.nav.prev), board.nav.prev);
        return { day, r: day ? await retrieveDayBox(league, season, day) : [] };
    };
    const [box, wp] = await Promise.all([dayBox(), finals.length ? retrieveFinalsWp(league, finals) : new Map<string, (number | null)[]>()]);
    const sparklines: Record<string, string> = {};
    for (const [id, v] of wp) { const pts = sparkline(v); if (pts) sparklines[id] = pts; }
    return { day: box.day, standouts: standouts(box.r), sparklines };
}

/** The week before the board's day: its finals reach the nightly tables, the board's own day does not until the morning after. */
async function prepareTrending(league: BasketballLeague, board: BasketballScoreboardParams): Promise<HubTrending> {
    const to = board.nav.prev;
    const from = trendStart(to);
    const seasons = LEAGUES[league].seasons;
    const season = board.games.find((g) => g.season?.year != null)?.season.year ?? seasons[seasons.length - 1];
    const { schedule, priors, box } = await retrieveTrending(league, season, from, to);
    const dayOf = new Map((box ?? []).map((r) => [String(r.game_id), r.game_date]));
    return {
        from, to,
        results: schedule && priors && trendResults(schedule, priors),
        games: box && standouts(box).map((g) => ({ ...g, day: dayOf.get(g.gameId)! })),
    };
}

/** Each game's market line as the cards print it, by ESPN game id; a game without a game_lines row is absent. */
export function hubLines(board: BasketballScoreboardParams, rows: ReadonlyMap<string, GameLineRow>): Record<string, HubLine> {
    const lines: Record<string, HubLine> = {};
    for (const g of board.games) {
        const comp = g.competitions[0];
        const side = (ha: string) => comp.competitors.find((c) => c.homeAway === ha)!;
        const home = side('home'), away = side('away');
        const done = (comp.status ?? g.status)?.type?.completed === true;
        const hs = Number(home.score ?? 0), as = Number(away.score ?? 0);
        const line = hubLine(rows.get(g.id), { home: cleanAbbreviation(home.team), away: cleanAbbreviation(away.team) }, done && hs !== as ? (hs > as ? 'home' : 'away') : null);
        if (line) lines[g.id] = line;
    }
    return lines;
}

export async function prepareBasketballHub(Astro: AstroGlobal, league: BasketballLeague): Promise<BasketballHubParams> {
    const board = await prepareBasketballScoreboard(Astro, league, { today: true });
    // `today` sends no ?date= or ?group=, the only inputs a bad-date answer comes from
    if ('badDate' in board) throw new Error(`${league} hub: the scoreboard refused its own current day`);
    const games = board.games.filter((g) => g.season?.year != null).map((g) => ({ id: g.id, season: g.season.year }));
    // a degraded board's day is the server's guess, so it gets no "Tonight" reads
    const tonightOn = isFeatureEnabled('bball-hub-tonight', Astro.locals) && !board.degraded;
    const dashboardsOn = isFeatureEnabled('bball-hub-dashboards', Astro.locals);
    const trendingOn = isFeatureEnabled('bball-hub-trending', Astro.locals) && !board.degraded;
    const [rows, tonight, dashboards, trending] = await Promise.all([
        games.length ? retrieveGameLines(league, games) : new Map(),
        tonightOn ? prepareTonight(league, board) : undefined,
        dashboardsOn ? prepareDashboards(league, board, isFeatureEnabled('bball-war-boards', Astro.locals)) : undefined,
        trendingOn ? prepareTrending(league, board) : undefined,
    ]);
    if (trending && (!trending.results || !trending.games)) uncacheable(Astro);
    const lines = hubLines(board, rows);
    return { board, lines, index: hubIndex(league, (f) => isFeatureEnabled(f, Astro.locals)), ...(tonight ? { tonight } : {}), ...(dashboards ? { dashboards } : {}), ...(trending ? { trending } : {}) };
}

/**
 * The WAR board is the site's current season (college: the last full one until the site's season turns); "follow a team" is
 * the board's season. A board with no games names no season, so it offers no team to follow. The WAR board is Plus's
 * ('bball-war-boards'): a viewer without it keeps "follow a team" and no WAR is read.
 */
async function prepareDashboards(league: BasketballLeague, board: BasketballScoreboardParams, warOn: boolean): Promise<HubDashboards> {
    const seasons = LEAGUES[league].seasons;
    const warSeason = seasons[seasons.length - 1];
    // ponytail: an off day (no games on the board) has no ESPN season, so no follow block; a date-to-season helper if that bites
    const season = board.games.find((g) => g.season?.year != null)?.season.year ?? null;
    const [war, sched, standings, strength] = await Promise.all([
        warOn ? retrieveWarLeaders(league, warSeason) : [],
        season === null ? [] : retrieveFollowSchedule(league, season),
        season === null || !PRO_LEAGUES.includes(league) ? [] : retrieveFollowStandings(league, season),
        season === null ? [] : retrieveFollowStrength(league, season),
    ]);
    return { warSeason, war: warLeaders(league, war), follow: followTeams(league, sched, board.today, { standings, strength }) };
}
