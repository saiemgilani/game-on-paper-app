// /<league>/game/[id], topology B: the Data API first (an ingested final never touches ESPN), then
// ESPN's cdn for status and header, then the processor for a live or un-ingested game.
import type { AstroGlobal } from 'astro';
import { DateTime } from 'luxon';
import { BASKETBALL } from '../../basketball/config';
import { gameHref } from '../../nba/links';
import { retrieveGeiLadder, type GeiLadder } from '../../resources/geiLadder';
import { retrieveGameExcitement, retrieveNbaGameRows, retrieveNbaProcessedGame, retrieveNbaSchedule } from '../../resources/nbaGames';
import { drawsGei, fromDataApi, fromProcessor, isTrue, sanityGate, type DataApiGameRows, type NbaGame } from '../../resources/nbaGame';
import { basketballStamp, buildBasketballPack, keepFinal, retrieveKeptFinal, type FinalCopy } from '../../resources/basketballPack';
import { ESPN_INVALID_GAME_STATUS_NAMES, retrieveGamePageGuarded, type ESPNPlayByPlayResponse } from '../../resources/espn';
import { ProcessorError, retrieveGameSources, type GameSources } from '../../resources/python';
import { askRepack } from '../../resources/jobs';
import { isLiveGame } from '../../resources/liveCopy';
import { retrieveGameShotQuality } from '../../resources/shotQuality';
import { getBasketballGameCacheConfig } from '../../utils/config';
import { isSettledFinal } from '../../utils/settledGame';
import { isFeatureEnabled } from '../../utils/features';
import { SOURCE_PARAM } from '../../utils/adminView';
import { gameTeams, type GameShotQuality } from '../../utils/shotQuality';
import { gopStorage } from '../../utils/telemetry';
import type { BasketballLeague } from '../../utils/league';
import { retrieveImpactBox, type ImpactBoxReads } from '../../resources/impactBox';
import { retrieveGameFlow, type GameFlowReads } from '../../resources/gameFlow';
import { retrieveGameStory } from '../../resources/gameStory';
import { basketballStoryHeader, storyMatchesHeader, storyView } from '../../utils/gameStory';
import { hasEpv, retrieveEpvBox, type EpvBoxReads } from '../../resources/epvBox';
import { RATED_PRIOR_TTL, retrieveRatedPrior, type RatedPrior } from '../../resources/pregameProjection';
import { retrieveGarbageTime, type GarbageReads } from '../../resources/garbageTime';
import { PUBLICATION_RETRY_SECONDS } from '../../resources/sdv/publication';
import { retrieveBoxSplits } from '../../resources/boxSplits';
import { pickFrom, splitClock, splitCoverage, type BoxSplitPick, type BoxSplitRow } from '../../utils/boxSplits';
import { hasGameReport, retrieveGameItg, type GameItg } from '../../resources/insideTheGame';
import { leagueContextFromRows } from '../../nba/adapters';
import type { LeagueContext } from '../../nba/dashboard';
import { retrieveGameExpected } from '../../resources/gameExpected';
import { retrieveGameInfo } from '../../resources/gameInfo';
import { retrieveGameStints, retrieveShiftReads, type GameStints, type ShiftReads } from '../../resources/gameStints';
import { retrieveLeagueContextRows } from '../../resources/nbaShots';
import { retrievePlayerProps, type PropRow } from '../../resources/playerProps';
import { PROPS_LEAGUES } from '../../utils/playerProps';
import { retrievePlayerSeasonRates, type PlayerSeasonRate } from '../../resources/playerSeasonRates';
import { retrieveSeasonAverages } from '../../resources/seasonAverages';
import { retrieveTeamGridFinal, retrieveTeamGridSeason, type TeamGridSeason, retrieveTeamGridGame } from '../../resources/teamGrid';
import type { GameInfoReads } from '../../utils/gameInfo';
import type { SeasonAverage } from '../../utils/gameLeaders';
import { retrieveGameLine, settled } from '../../resources/gameLines';
import { hasLine, type GameLine } from '../../utils/gameLines';
import { built, retrieveWpLenses } from '../../resources/wpLenses';
import type { WpLensRow } from '../../utils/wpLenses';
import { seasonCache, setCache, uncacheable } from './cache';
import { retrieveGameSituational } from '../../resources/situational';
import { parseSituation, situationsFor, type GameSituationsTab } from '../../utils/situations';
import { hasTwoForOne, retrieveTwoForOneGame } from '../../resources/twoForOne';
import { wentTwoForOnePlays } from '../../utils/twoForOne';

/** BB-G18's pregame card: the game's `rated_priors` row as published, with its prediction present. */
export type PregameProjection = RatedPrior & { exp_home_margin: number; rated_home_prob: number };

/** The admin source tool's data (components/nba/game/NbaAdminSourceTools.astro); only an admin on the 'source-switch' path gets it. */
export interface BasketballSourceTools {
    /** the contract's registry for the league, ESPN first, from GET /<league>/<id>/sources; ['espn'] when it cannot answer */
    sources: string[]
    /** the `?source=` the page was asked for; null without one (the public render: the Data API for an ingested final) */
    selected: string | null
    /** the ESPN processor payload to compare against, only when another source was selected; null when it failed */
    espn: NbaGame | null
}

export type BasketballGamePrep = { notFound: true } | { unavailable: true }
    /** `projection`: BB-G18, only with 'bball-pregame-projection' on; null when the read failed or a side has no rating (no card).
     * `ourHomeWp`: the same row's home win chance for the Lines panel (#459), only with 'bball-lines' on; null: none to show */
    | { pregame: true; espnGame: ESPNPlayByPlayResponse; projection?: PregameProjection | null; ourHomeWp?: number | null } | {
    game: NbaGame;
    sourceTools?: BasketballSourceTools;
    /** BB-G25, only with 'bball-situational' on and a final: the Situations panel; `reads` null when a read failed */
    situations?: GameSituationsTab;
    /** BB-G15, 'bball-poe' on and an ingested final only; null: the read failed */
    poe?: GameShotQuality | null;
    /** ACC-2026-0628, only with 'bball-gei' on and a final whose GEI the page draws: the season's GEI ladder it is shaded against; null: none, or the read failed (the number stays plain) */
    geiLadder?: GeiLadder | null;
    /** BB-G1, only with 'bball-impact-box' on and a final; null when a read failed (the panel says so) */
    impact?: ImpactBoxReads | null;
    /** 'game-story': null when its read failed, so the outer cache decision sees it (never cached); absent otherwise */
    storyRead?: null;
    /** BB-G28, only with 'bball-game-flow' on and a final; null when its read failed (the lead chart still draws) */
    flow?: GameFlowReads | null;
    /** BB-G26, only with 'bball-epv' on and an NBA final from 2021-22; null when a read failed (the panel says so) */
    epv?: EpvBoxReads | null;
    /** BB-G2, only with 'bball-garbage-time' and 'bball-impact-box' on and a final; `reads` null when the log's read failed */
    garbage?: { reads: GarbageReads | null; out: boolean };
    /** ACC-2026-0227, only with 'bball-box-splits' on and a final: the player box by period and garbage time, and which was asked for; `rows` null when the read failed */
    boxSplits?: { rows: BoxSplitRow[] | null; asked: BoxSplitPick };
    /** 'bball-inside-the-game', an NBA final from 2026-27 only: nba.com's game report; null when a read failed */
    itg?: GameItg | null;
    /** BB-G35, only with 'bball-game-leaders' on and a final; null when the read failed (the panel says so) */
    averages?: SeasonAverage[] | null;
    /** BB-G39, only with 'bball-game-shooting' on and a final: the season's league curve; null when its read failed */
    shooting?: LeagueContext | null;
    /** BB-G38, only with 'bball-shot-filters' on, live or final: a final's stints (ON/OFF); null for a live game or a failed read */
    shotFilters?: { stints: GameStints | null; /** ACC-2026-0531, only with 'bball-shot-views' on: the garbage-time log (null when none was read) */ views?: { garbage: GarbageReads | null } };
    /** BB-G36, only with 'bball-shift-chart' on and a final: the game's mapped stints and minutes; null when the read failed */
    shift?: ShiftReads | null;
    /** BB-G32, only with 'bball-team-grid' on, live or final (a final adds `game`, its counted rows); null when a read failed (the grid draws without it) */
    season?: TeamGridSeason | null;
    /** BB-G34, only with 'bball-player-box-views' on, live or final; null when its read failed (Vs average says so) */
    playerSeason?: PlayerSeasonRate[] | null;
    /** BB-G42, only with 'bball-game-info' on, live or final; null when a read failed (the panel says so) */
    info?: GameInfoReads | null;
    /** BB-G44, only with 'bball-props' on, nba/wnba/mbb, a final or live game; null when its read failed */
    playerProps?: PropRow[] | null;
    /** BB-G43, only with 'bball-lines' on, live or final, and only when the game has a row; null when the read failed */
    lines?: GameLine | null;
    /** #459, beside `lines` only: our pregame home win chance (the game's rated prior, BB-G18's number); null: none to show */
    ourHomeWp?: number | null;
};

/**
 * The game page's Situations panel (BB-G25 review, Q27), for a final only (the producer's per-game rows are built from
 * finals). Off, or not final: undefined, and nothing is read. A failed read keeps the page and is never cached; a Data API
 * final with no rows yet (the nightly per-game build has not reached it) is held for the season pages' 6 hours, not the
 * final's year, so the panel fills once the rows land.
 */
async function readSituations(Astro: AstroGlobal, league: BasketballLeague, game: NbaGame): Promise<{ situations?: GameSituationsTab }> {
    if (!isFeatureEnabled('bball-situational', Astro.locals) || !game.status.completed || game.season == null) return {};
    const options = situationsFor(league, game.season);
    const situation = parseSituation(Astro.url.searchParams.get('situation'), options);
    try {
        const reads = await retrieveGameSituational(league, game.season, game.id, game.home.team.id, game.away.team.id);
        if (game.source === 'data_api' && reads.home.length === 0 && reads.away.length === 0) setCache(Astro, seasonCache(league));
        return { situations: { situation, options, reads } };
    } catch (e) {
        console.error(`ERROR while loading the ${league} game ${game.id} situational splits:`, e);
        uncacheable(Astro);
        return { situations: { situation, options, reads: null } };
    }
}

/** BB-G43: how long after the game a final without a settled market row is still re-read on the nightly's window (a season). */
const LINES_RECENT_MS = 200 * 24 * 60 * 60 * 1000;

/** BB-G2's toggle: `?garbage=out` leaves the garbage-time possessions out; read only with 'bball-garbage-time' on. */
export const GARBAGE_PARAM = 'garbage';

/**
 * The registry and, for a non-ESPN selection, the ESPN side of the compare -- the ordinary no-`source` processor request,
 * the same cache entry a public render of a live or un-ingested game fills. Fail-open: a missing registry is ESPN alone, a
 * failed ESPN side an empty column, never a failed page.
 */
async function sourceTools(id: string, league: BasketballLeague, cacheTTL: number, source: string | undefined, known?: GameSources | null): Promise<BasketballSourceTools> {
    const selected = source ?? null;
    const [registry, espn] = await Promise.all([
        known !== undefined ? known : retrieveGameSources(id, league),
        !selected || selected === 'espn' ? null : retrieveNbaProcessedGame(id, cacheTTL, league).then((j) => fromProcessor(j, league)).catch(() => null),
    ]);
    return { sources: registry?.sources ?? ['espn'], selected, espn };
}

const ID = /^\d{6,12}$/;
/** Only a Data API-served final is immutable; a processor-served one gets a day (getBasketballGameCacheConfig). */
const finalCache = (league: BasketballLeague) => ({ maxAge: 60 * 60 * 24 * 7 * 52, tags: ['game-completed', league] });
export { sanityGate };

function degraded(id: string, message: string, league: BasketballLeague): void {
    const gop = gopStorage.getStore();
    if (!gop) return;
    gop.render_outcome = 'degraded';
    gop.events.push({ table: 'error_log', row: { service: 'astro', level: 'warn', message: message.slice(0, 500), stack: null, path: gameHref(league, id), game_id: id, context: null } });
}

export async function prepareBasketballGame(Astro: AstroGlobal, league: BasketballLeague): Promise<BasketballGamePrep> {
    const started = await prepareGame(Astro, league);
    if (!('game' in started)) return finalPanels(Astro, league, started);
    const { game, beside } = started;
    const r: BasketballGamePrep = { game };
    // BB-G42's Game info and BB-G43's Lines and markets, live or final (the pregame page reads its own)
    const withInfo = isFeatureEnabled('bball-game-info', Astro.locals);
    const withLines = isFeatureEnabled('bball-lines', Astro.locals);
    // BB-G45's WP lenses: a Data API final's play_wp variants, read beside the final's panels; flag off is today's page. Only
    // the Data API's plays share play_wp's game_play_number (the same ingest); a processor-served game keeps our model alone.
    const withLenses = game.source === 'data_api' && game.status.completed && game.season != null && isFeatureEnabled('bball-wp-lenses', Astro.locals);
    const panels = Promise.all([beside, finalPanels(Astro, league, r)]).then(([b, p]) => ({ ...b, ...p }));
    if (!withInfo && !withLines && !withLenses) return panels;
    const [p, info, read, rows] = await Promise.all([
        panels,
        withInfo ? retrieveGameInfo(league, game).catch((e: unknown) => {
            console.error(`ERROR while loading the ${league} game info for game ${game.id}:`, e);
            return null;
        }) : undefined,
        // #459: a line the panel will show reads our pregame WP too (BB-G18's row); no line, no panel and no second read.
        // `ours` null: that read failed (the panel keeps the market alone, never cached)
        withLines ? retrieveGameLine(league, game.season, game.id).then(async (row) => ({ row, ours: row && hasLine(row) ? await readOurs(league, game) : undefined }), (e: unknown) => {
            console.error(`ERROR while loading the ${league} game lines for game ${game.id}:`, e);
            return null;
        }) : undefined,
        withLenses ? readWpLenses(league, game, game.season as number) : undefined,
    ]);
    // decorative like the final's panels: a failed read is never cached. An ingested final's season profiles (Game info) move
    // with the nightly products, and so does a recent final with no settled market row yet (the current season's are mostly
    // unmapped): each follows the nightly's window, unless a panel's failed read (a null) already made it uncacheable.
    // ponytail: "recent" is the game date within LINES_RECENT_MS, not the season; an older unmapped game keeps its year
    const failed = Object.values(p).some((x) => x === null || (x && typeof x === 'object' && 'reads' in x && x.reads === null));
    const recent = Date.now() - Date.parse(game.date) < LINES_RECENT_MS;
    if (info === null || read === null || read?.ours === null || rows === null) uncacheable(Astro);
    // (a recent lined final with no WP of ours yet waits for the nightly rated_priors build the same way)
    else if (game.source === 'data_api' && !failed && (info !== undefined || (read !== undefined && recent && (!settled(read.row) || read.ours?.wp === null)) || (rows !== undefined && !built(rows)))) setCache(Astro, seasonCache(league));
    // a row that never had a quote is no line: no panel (Nov 17 decisions, #459)
    const lines = read === null ? null : read?.row && hasLine(read.row) ? read.row : undefined;
    // BB-G45: an ingested final whose season the nightly has not rebuilt with the variants yet (sdv-db #217's backfill) waits too
    const q = p as Extract<BasketballGamePrep, { game: NbaGame }>;
    return { ...q, ...(rows && built(rows) ? { game: { ...q.game, wpLenses: rows } } : {}), ...(info !== undefined ? { info } : {}), ...(lines !== undefined ? { lines, ourHomeWp: read?.ours?.wp ?? null } : {}) };
}

/** #459's WP of ours for a lined game: `wp` null with no row or prediction; null when the read failed. */
async function readOurs(league: BasketballLeague, game: NbaGame): Promise<{ wp: number | null } | null> {
    try {
        // a row means a season: retrieveGameLine reads nothing without one
        return { wp: ourHomeWp(await retrieveRatedPrior(league, game.season as number, game.id), game.home.team.id) };
    } catch (e) {
        console.error(`ERROR while loading the ${league} rated prior for game ${game.id}:`, e);
        return null;
    }
}

/** BB-G45's variant rows; null when the read failed (the chart keeps our model alone). */
async function readWpLenses(league: BasketballLeague, game: NbaGame, season: number): Promise<WpLensRow[] | null> {
    try {
        return await retrieveWpLenses(league, season, game.id);
    } catch (e) {
        console.error(`ERROR while loading the ${league} WP lenses for game ${game.id}:`, e);
        return null;
    }
}

/** The final's panels (BB-G1, BB-G28, BB-G2): read only once a final will render. */
async function finalPanels(Astro: AstroGlobal, league: BasketballLeague, r: BasketballGamePrep): Promise<BasketballGamePrep> {
    // BB-G18: a pregame page with the flag on spends one rated_priors read; off, nothing is read and the page is today's. The
    // Lines panel ('bball-lines', #459) sets the same row's win chance beside the market's, so either flag reads it.
    if ('pregame' in r) {
        const card = isFeatureEnabled('bball-pregame-projection', Astro.locals);
        const withLines = isFeatureEnabled('bball-lines', Astro.locals);
        if (!card && !withLines) return r;
        const { projection, wp } = await readProjection(Astro, league, r.espnGame);
        return { ...r, ...(card ? { projection } : {}), ...(withLines ? { ourHomeWp: wp } : {}) };
    }
    if (!('game' in r)) return r;
    // BB-G38's shot filters draw on a live game too; only their ON/OFF filter reads, and only a final's stints
    const withStints = isFeatureEnabled('bball-shot-filters', Astro.locals);
    const withShotViews = isFeatureEnabled('bball-shot-views', Astro.locals); // ACC-2026-0531, on the shot filters' bar
    const live = withStints ? { shotFilters: { stints: null, ...(withShotViews ? { views: { garbage: null } } : {}) } } : {};
    // read only once a game will render: a 404, 503 or pregame page never spends the reads, and flag off is today's page.
    // The producer's tables are per season, so a game with no season has nothing to read (no panel, not "unavailable").
    if (r.game.season == null) return { ...r, ...live };
    // BB-G32's season context reads live too (the season table, not the game's); every other panel waits for the final
    const withGrid = isFeatureEnabled('bball-team-grid', Astro.locals);
    // BB-G34's Vs average is per minute, so it reads live too (points so far against minutes so far)
    const withViews = isFeatureEnabled('bball-player-box-views', Astro.locals);
    const final = r.game.status.completed;
    const withImpact = final && isFeatureEnabled('bball-impact-box', Astro.locals);
    const withFlow = final && isFeatureEnabled('bball-game-flow', Astro.locals);
    const withEpv = final && isFeatureEnabled('bball-epv', Astro.locals) && hasEpv(league, r.game.season);
    // the toggle sits beside the Impact box: no box, no toggle and no read
    const withGarbage = withImpact && isFeatureEnabled('bball-garbage-time', Astro.locals);
    // ACC-2026-0227: the Players panel's box by period; it needs neither the toggle nor the Impact box
    const clock = splitClock(league, r.game.season, r.game.regulation, r.game.periods);
    const withBoxSplits = final && isFeatureEnabled('bball-box-splits', Astro.locals);
    const withLeaders = final && isFeatureEnabled('bball-game-leaders', Astro.locals);
    const withShooting = final && isFeatureEnabled('bball-game-shooting', Astro.locals);
    const withFinalStints = final && withStints;
    const withShift = final && isFeatureEnabled('bball-shift-chart', Astro.locals);
    // BB-G33's expected points: the processor payload carries them, so only a Data API final reads {lg}.game_team_expected
    const withExpected = final && r.game.source === 'data_api' && isFeatureEnabled('bball-situational-box', Astro.locals);
    // BB-G33 review Q23: a final with no splits shows the producer's situational rows; the grid's final read carries them
    const withSituational = final && !r.game.home.splits && !r.game.away.splits && !withGrid && isFeatureEnabled('bball-situational-box', Astro.locals);
    // BB-G37's units and on/off ride the Impact box's reads (its ids and names): no box, no read
    const withInGame = withImpact && isFeatureEnabled('bball-ingame-lineups', Astro.locals);
    const withProps = PROPS_LEAGUES.includes(league) && isFeatureEnabled('bball-props', Astro.locals);
    // 'game-story': sdv-db's game story tables (false: no row, so the processor's story stays; a Data API final has none).
    // No row on a recent final is held for the season window (the ingest tail builds its story minutes after its plays);
    // an older final without one keeps its cache (the backfill's to fill); a failed read is never cached
    // (an admin's ?source= render keeps the processor's: the tables are told from the ingested ESPN plays)
    const withStory = final && !r.game.provenance && isFeatureEnabled('game-story', Astro.locals);
    // Inside the Game: nba.com's report of an NBA final from 2026-27, by the stats game id (the Impact box's crosswalk read)
    const withItg = final && isFeatureEnabled('bball-inside-the-game', Astro.locals) && hasGameReport(league, r.game.season);
    // BB-G62's play marker: the pros' possession log flags a final's 2-for-1 possessions
    const withTwoForOne = final && hasTwoForOne(league) && isFeatureEnabled('bball-two-for-one', Astro.locals);
    if (!withImpact && !withFlow && !withShooting && !withFinalStints && !withShift && !withLeaders && !withEpv && !withGrid && !withExpected && !withSituational && !withViews && !withProps && !withStory && !withItg && !withTwoForOne && !withBoxSplits) return { ...r, ...live };
    const [impact, flow, epv, garbage, averages, shooting, stints, shift, season, expected, counted, playerSeason, playerProps, story, itg, twoForOne, boxSplits] = await Promise.all([
        withImpact ? readPanel('impact box', league, r.game, r.game.season, (l, s, g, h, a) => retrieveImpactBox(l, s, g, h, a, withInGame)) : undefined,
        withFlow ? readPanel('game flow', league, r.game, r.game.season, retrieveGameFlow) : undefined,
        withEpv ? readPanel('EPV box', league, r.game, r.game.season, retrieveEpvBox) : undefined,
        withGarbage ? readPanel('garbage-time log', league, r.game, r.game.season, retrieveGarbageTime) : undefined,
        withLeaders ? readPanel('season averages', league, r.game, r.game.season, retrieveSeasonAverages) : undefined,
        withShooting ? readPanel('league shot context', league, r.game, r.game.season, (lg, season) => retrieveLeagueContextRows(season, lg).then(leagueContextFromRows)) : undefined,
        withFinalStints ? readPanel('game stints', league, r.game, r.game.season, retrieveGameStints) : undefined,
        withShift ? readPanel('shift chart', league, r.game, r.game.season, retrieveShiftReads) : undefined,
        // a final adds its counted rows (possessions and ratings), so the game row and the season row share one definition
        withGrid ? readPanel('team grid', league, r.game, r.game.season, final ? retrieveTeamGridFinal : retrieveTeamGridSeason) : undefined,
        withExpected ? readPanel('game expected points', league, r.game, r.game.season, retrieveGameExpected) : undefined,
        withSituational ? readPanel('situational rows', league, r.game, r.game.season, retrieveTeamGridGame) : undefined,
        withViews ? readPanel('player season rates', league, r.game, r.game.season, retrievePlayerSeasonRates) : undefined,
        withProps ? readPanel('player props', league, r.game, r.game.season, retrievePlayerProps) : undefined,
        withStory ? readPanel('game story', league, r.game, r.game.season, (lg, _s, id) => retrieveGameStory(BASKETBALL[lg].gamesSource, id).then((s) => s ?? false)) : undefined,
        withItg ? readPanel('Inside the Game report', league, r.game, r.game.season, (lg, s, id) => retrieveGameItg(lg, s, id)) : undefined,
        withTwoForOne ? readPanel('2-for-1 possessions', league, r.game, r.game.season, (lg, s, id) => retrieveTwoForOneGame(lg, s, id)) : undefined,
        withBoxSplits ? readPanel('player box splits', league, r.game, r.game.season, (l, s, g, h, a) => retrieveBoxSplits(l, s, g, h, a, clock)) : undefined,
    ]);
    // a story row whose teams or final score differ from the game's header (a stale or partial ingest) counts as no row:
    // the processor's story stays, and a recent final waits for tonight's build (utils/gameStory storyMatchesHeader)
    const storyRow = story && story.summary && !storyMatchesHeader(story.summary, basketballStoryHeader(r.game)) ? false : story;
    // the panels are decorative: a failed read renders the rest of the page, never cached; a final the nightly products have
    // not reached yet is held for the season pages' window, not the Data API final's year
    if (impact === null || impact?.inGame === null || flow === null || epv === null || garbage === null || season === null || shooting === null || stints === null || shift === null || averages === null || expected === null || counted === null || playerSeason === null || playerProps === null || story === null || itg === null || twoForOne === null || boxSplits === null) uncacheable(Astro);
    // An empty or partial split read retries in a minute. The document
    // must not hide that retry behind a final or season cache window.
    else if (boxSplits && splitCoverage(boxSplits, clock).pending)
        setCache(Astro, { maxAge: PUBLICATION_RETRY_SECONDS, swr: 0, tags: [league] });
    // season averages move with every game (and arrive after it): a final that reads them follows the nightly ingest too
    // a season with no league curve yet (fgPct null: no total row) draws no signature: held for the season window too; so is a
    // recent final with no stints yet (the nightly build), not an old one (stints start with recent seasons: never coming)
    // (BB-G37's units can land a night after the impact rows: no units yet is the season window too)
    // (BB-G62: nearly every game has a flagged possession, so none means its log's 2-for-1 columns are not loaded yet)
    else if (r.game.source === 'data_api' && (impact?.players.length === 0 || impact?.inGame?.units.length === 0 || (flow && !flow.home && !flow.away) || season !== undefined || shooting?.fgPct === null || (((stints && Object.keys(stints).length === 0) || shift?.stints.length === 0) && recentFinal(r.game)) || averages !== undefined || (expected && (!expected.home || !expected.away)) || (counted && !counted.home.length) || (epv && (epv.players.length === 0 || epv.team.length < 2 || epv.plays.length === 0)) || playerSeason !== undefined || playerProps?.length === 0 || (storyRow === false && recentFinal(r.game)) || (itg && itg.shots.length === 0 && recentFinal(r.game)) || twoForOne?.rows.length === 0)) setCache(Astro, seasonCache(league));
    // the rows ride on the sides, where a processor game already has them
    // a final with no splits: each side's situational rows (Q23), from the grid's read or its own
    const sit = r.game.home.splits || r.game.away.splits ? undefined : (season?.game ?? counted ?? undefined);
    const ride = (s: 'home' | 'away') => ({ ...r.game[s], ...(expected?.[s] ? { expected: expected[s] } : {}), ...(sit?.[s].length ? { situational: sit[s] } : {}) });
    const sided = expected || sit ? { ...r.game, home: ride('home'), away: ride('away') } : r.game;
    const marked = twoForOne ? { ...sided, twoForOnePlays: wentTwoForOnePlays(sided, twoForOne) } : sided;
    const game = storyRow && storyView(storyRow, false) ? { ...marked, story: storyRow } : marked; // a row with no priced edge keeps the processor's
    return { ...r, game, ...(impact !== undefined ? { impact } : {}), ...(flow !== undefined ? { flow } : {}), ...(epv !== undefined ? { epv } : {}),
        ...(garbage !== undefined ? { garbage: { reads: garbage, out: Astro.url.searchParams.get(GARBAGE_PARAM) === 'out' } } : {}),
        ...(boxSplits !== undefined ? { boxSplits: { rows: boxSplits, asked: pickFrom(Astro.url.searchParams, GARBAGE_PARAM) } } : {}),
        ...(season !== undefined ? { season } : {}), ...(shooting !== undefined ? { shooting } : {}),
        ...(withStints ? { shotFilters: { stints: stints ?? null, ...(withShotViews ? { views: { garbage: garbage ?? null } } : {}) } } : {}), ...(shift !== undefined ? { shift } : {}),
        ...(averages !== undefined ? { averages } : {}), ...(playerSeason !== undefined ? { playerSeason } : {}),
        ...(playerProps !== undefined ? { playerProps } : {}), ...(story === null ? { storyRead: null } : {}), ...(itg !== undefined ? { itg } : {}) };
}

/**
 * The pregame card's data, and its home win chance for the Lines panel (#459, `wp`, which needs no margin): the game's
 * `rated_priors` row by the ESPN season and game id, as published. `projection` null (no card) when
 * the producer has no row (a preseason game), its prediction is null (a college side yet to play, a pro game the rated prior
 * did not match), its home side is not ESPN's,
 * or the read failed; a failed read is never held. No hold for the college prior: the producer's college rating already
 * blends it in.
 */
async function readProjection(Astro: AstroGlobal, league: BasketballLeague, espnGame: ESPNPlayByPlayResponse): Promise<{ projection: PregameProjection | null; wp: number | null }> {
    const none = { projection: null, wp: null };
    const header = espnGame.gamepackageJSON.header;
    const comp = header.competitions[0];
    const season = Number(header.season?.year);
    if (!Number.isInteger(season)) return none;
    let row: RatedPrior | null;
    try {
        row = await retrieveRatedPrior(league, season, String(espnGame.gameId));
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} rated prior for game ${espnGame.gameId}:`, e);
        uncacheable(Astro);
        return none;
    }
    const espnHome = comp.competitors.find(c => c.homeAway === 'home')?.team?.id;
    // the Lines panel takes the win chance alone; the card also needs the margin
    const wp = ourHomeWp(row, espnHome);
    return { projection: wp != null && ok(row!.exp_home_margin) ? row as PregameProjection : null, wp };
}

const ok = (x: number | null | undefined): x is number => x != null && Number.isFinite(x);
/** The row's home win chance when its home side is ESPN's (never a flipped one); null with no row or no prediction. */
const ourHomeWp = (row: RatedPrior | null, espnHomeId: unknown): number | null =>
    row && String(row.home_team_id) === String(espnHomeId) && ok(row.rated_home_prob) ? row.rated_home_prob : null;


/** A final from the last three days: the nightly season products (game_stints) may not have reached it yet. */
const recentFinal = (game: NbaGame): boolean => Date.now() - Date.parse(game.date) < 3 * 24 * 60 * 60 * 1000;

/** A game panel's reads (BB-G1's Impact box, BB-G28's Game flow, BB-G26's EPV box, BB-G44's player lines) by the season and the ESPN ids; null when any failed. */
async function readPanel<T>(what: string, league: BasketballLeague, game: NbaGame, season: number,
    read: (league: BasketballLeague, season: number, espnGameId: string, homeId: number, awayId: number) => Promise<T>): Promise<T | null> {
    try {
        return await read(league, season, game.id, Number(game.home.team.id), Number(game.away.team.id));
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${what} for game ${game.id}:`, e);
        return null;
    }
}

type BesideReads = Pick<Extract<BasketballGamePrep, { game: NbaGame }>, 'poe' | 'geiLadder' | 'sourceTools' | 'situations'>;
/** A game to render, with the reads already under way that no panel waits on (readBeside). */
type StartedGame = { game: NbaGame; beside: Promise<BesideReads> };

/**
 * The reads that need only the game, started together and left running, so the caller's panels read beside them rather
 * than after them: each was a round trip or more in front of every panel on an uncached render.
 */
async function readBeside(Astro: AstroGlobal, league: BasketballLeague, game: NbaGame, withPoe: boolean, tools: Promise<BasketballSourceTools> | BasketballSourceTools | undefined): Promise<BesideReads> {
    const [poe, geiLadder, situations, sourceTools] = await Promise.all([
        withPoe ? readGamePoe(game.id, game, league) : undefined,
        isFeatureEnabled('bball-gei', Astro.locals) && game.status.completed && drawsGei(game.excitement) && game.season != null
            ? readGeiLadder(Astro, league, game.season) : undefined,
        readSituations(Astro, league, game),
        tools,
    ]);
    if (poe === null) uncacheable(Astro); // decorative: a failed read keeps the page, never cached
    return { ...(sourceTools ? { sourceTools } : {}), ...(poe !== undefined ? { poe } : {}), ...(geiLadder !== undefined ? { geiLadder } : {}), ...situations };
}

/** Work after the response: the page never waits for a copy. No execution context (a test, dev): the next visit does it. */
function later(locals: App.Locals, what: string, work: () => Promise<unknown>): void {
    const ctx = locals.cfContext;
    if (ctx?.waitUntil) ctx.waitUntil(work().catch((e: unknown) => console.warn(`${what}: ${e instanceof Error ? e.message : String(e)}`)));
}

/** 'bball-packs': keep a settled final this render had to read for, so the next one opens from the copy (resources/basketballPack.ts). */
function keepLater(locals: App.Locals, league: BasketballLeague, id: string, stamp: Promise<string | undefined>, copy: () => Promise<FinalCopy | null>): void {
    const since = Date.now(); // the reads are done: a copy written after this was read as late or later
    later(locals, `${league} game ${id}: not kept`, async () => {
        const [at, read] = [await stamp, await copy()];
        if (at && read) await keepFinal(league, id, read, at, since);
    });
}

const rebuilding = new Set<string>();
/**
 * Build a due copy again once the answer is out: one at a time per game here. The page it was drawn on is held an hour at the
 * edge, so a public page asks about once an hour per colo. A visit that read the old copy (`written`) and gets here after another
 * has built the new one builds nothing; two that overlap elsewhere cost a second read, and either copy is good.
 * With 'queue-repacks' on its queue builds it instead, one game at a time, trying again when a build fails (resources/jobs.ts).
 */
function rebuildLater(locals: App.Locals, league: BasketballLeague, id: string, written: number): void {
    const key = `${league}/${id}`;
    if (rebuilding.has(key)) return;
    later(locals, `${league} game ${id}: copy not rebuilt`, async () => {
        rebuilding.add(key);
        try {
            if (await askRepack({ league, id, seen: written }, 3600)) return; // as long as the page is held
            const r = await buildBasketballPack(league, id, true, false, written);
            if (r.state === 'failed') throw new Error(r.error);
        } finally { rebuilding.delete(key); }
    });
}

async function prepareGame(Astro: AstroGlobal, league: BasketballLeague): Promise<Exclude<BasketballGamePrep, { game: NbaGame }> | StartedGame> {
    Astro.locals.league = league;
    const cfg = BASKETBALL[league];
    const id = Astro.params.id ?? '';
    if (!ID.test(id)) { uncacheable(Astro); return { notFound: true }; }

    // 'source-switch' (preview) AND an admin session, as on the football game page (routes/game.ts). For every other viewer
    // nothing here is read: the reads, the processor request and its cache key are today's. An admin render is uncacheable
    // already (middleware withPreviewCacheGuard).
    const sourceSwitch = isFeatureEnabled('source-switch', Astro.locals) && Astro.locals.adminAuthed === true;
    const source = sourceSwitch ? Astro.url.searchParams.get(SOURCE_PARAM) || undefined : undefined;
    // Nov 17 decisions (#385): a `?source=` the game's registry does not list is Game Not Found, as on football (whose
    // processor refuses it). A registry that cannot answer (null) keeps the request: fail-open, as the tool is.
    const registry = source ? await retrieveGameSources(id, league) : undefined;
    if (source && registry && !registry.sources.includes(source)) { uncacheable(Astro); return { notFound: true }; }

    // 0. 'bball-packs': a settled final's kept copy, read before anything else is asked. Never for an explicit `?source=`,
    // whose feed a copy is not. `stamp` first: it also marks what this render keeps, so it must predate the reads.
    const withGei = isFeatureEnabled('bball-gei', Astro.locals);
    const stamp = !source && isFeatureEnabled('bball-packs', Astro.locals) ? basketballStamp(league) : null;
    if (stamp) {
        const kept = await retrieveKeptFinal(id, league, stamp, withGei);
        if (kept) {
            const { game } = kept;
            setCache(Astro, { ...finalCache(league), maxAge: Math.min(kept.hold, finalCache(league).maxAge) });
            if (kept.due) rebuildLater(Astro.locals, league, id, kept.written);
            return { game, beside: readBeside(Astro, league, game, game.source === 'data_api' && isFeatureEnabled('bball-poe', Astro.locals), sourceSwitch ? sourceTools(id, league, 60, undefined) : undefined) };
        }
    }

    let fellThrough = false;
    // the Data API said what it has of the game (nothing, no final, or rows that fail the gate); false after an outage
    let answered = false;
    // 1. the Data API knows the game and says it is final: render from it, no ESPN. An explicit `?source=` skips it: the
    // warehouse is ESPN's play-by-play, so serving it would hide the feed the admin asked for.
    try {
        const row = source ? null : await retrieveNbaSchedule(id, league);
        answered = true;
        if (isTrue(row?.status_type_completed)) {
            // a failed read of an ingested final is not "not ingested": record it, or a broken
            // nightly stage would quietly send every final back through ESPN
            let rows: DataApiGameRows | null = null;
            let bad: string | null;
            // 'bball-gei': the game's excitement row, read beside the game tables (it never rejects); flag off, no read
            const excitement = withGei ? retrieveGameExcitement(id, league) : undefined;
            try { rows = await retrieveNbaGameRows(id, league); bad = sanityGate(rows, league); }
            catch (e) { bad = `rows read failed: ${e instanceof Error ? e.message : String(e)}`; }
            if (!bad && rows) {
                try {
                    const ex = await excitement;
                    const game = fromDataApi(ex ? { ...rows, game_excitement: ex } : rows, league); // before setCache: an adapter throw falls through like a gate failure
                    // a page the flag asked a GEI of and did not draw one is not given the final's year: a failed read is
                    // uncacheable (decorative, as poe below), a row it cannot draw from (none yet, incomplete) an hour. A later
                    // panel's setCache keeps either (cache.ts: uncacheable sticks, the shortest hold wins, swr included).
                    if (ex === null) uncacheable(Astro);
                    else setCache(Astro, ex && !drawsGei(game.excitement) ? { ...finalCache(league), maxAge: 60 * 60 } : finalCache(league));
                    if (stamp && isSettledFinal({ date: game.date, status: { type: { completed: true } } })) {
                        const read = rows;
                        keepLater(Astro.locals, league, id, stamp, async () => {
                            const own = ex === undefined ? await retrieveGameExcitement(id, league) : ex;
                            return own && { kind: 'data_api', rows: read, excitement: own };
                        });
                    }
                    // BB-G15: shot quality is built at the ingest tail, so only an ingested final reads it; flag off, no read
                    return { game, beside: readBeside(Astro, league, game, isFeatureEnabled('bball-poe', Astro.locals), sourceSwitch ? sourceTools(id, league, 0, undefined) : undefined) };
                } catch (e) { bad = `adapter: ${e instanceof Error ? e.message : String(e)}`; }
            }
            fellThrough = true;
            answered = rows !== null;
            degraded(id, `Data API sanity gate failed (${bad}); falling through to the processor`, league);
        }
    } catch (e) {
        console.warn(`${league} game ${id}: Data API unavailable (${e instanceof Error ? e.message : String(e)}); falling through to ESPN`);
    }

    // 2. ESPN's cdn page for status and header
    let espnGame: ESPNPlayByPlayResponse | null = null;
    let regressed = false;
    let espnFailed = false;
    try {
        const guarded = await retrieveGamePageGuarded(id, league);
        espnGame = guarded.page;
        // the guard swallows a failed fetch and may hand back KV's last copy: render that, never hold it
        espnFailed = guarded.fetchFailed === true;
        regressed = guarded.regressed || (espnFailed && espnGame != null);
        if (regressed) degraded(id, `stale ESPN payload: ${guarded.reason}`, league);
    } catch (e) {
        console.error(`${league} game ${id}: ESPN failed: ${e instanceof Error ? e.message : String(e)}`);
        espnFailed = true;
    }
    // an outage is a 503, never a 404 that tells a crawler the game does not exist
    if (!espnGame) { uncacheable(Astro); return espnFailed ? { unavailable: true } : { notFound: true }; }
    const comp = espnGame?.gamepackageJSON?.header?.competitions?.[0];
    if (!comp?.status?.type) { uncacheable(Astro); return { notFound: true }; }
    const config = getBasketballGameCacheConfig(comp.date, comp.status, cfg.scoreboardRefresh, league);
    const espnCompleted = comp.status.type.completed === true;
    // a regressed payload is rendered (nothing fresher exists) but never held
    const cache = (c = config) => {
        if (regressed || c.maxAge == null || !c.tags) return uncacheable(Astro);
        setCache(Astro, { maxAge: c.maxAge, tags: c.tags, swr: c.swr });
    };
    if (['STATUS_SCHEDULED', 'STATUS_DELAYED'].includes(comp.status.type.name) || ESPN_INVALID_GAME_STATUS_NAMES.includes(comp.status.type.name)) {
        // the pregame card reads a rated_priors row held 6 h: a day-out page (a day's hold) must not outlive it
        cache({ ...config, maxAge: Math.min(config.maxAge ?? RATED_PRIOR_TTL, RATED_PRIOR_TTL) });
        return { pregame: true, espnGame };
    }

    // 3. live, or final but not ingested: the processor
    try {
        const ttl = config.maxAge || 30;
        const [payload, tools] = await Promise.all([
            // an admin source request holds a minute at most: a failed-over (ESPN) answer must not outlive the outage by a day
            retrieveNbaProcessedGame(id, source ? Math.min(ttl, 60) : ttl, league, source, isLiveGame(comp)),
            sourceSwitch ? sourceTools(id, league, ttl, source, registry) : undefined,
        ]);
        const game = fromProcessor(payload, league);
        // a sanity-gate fall-through must not be pinned, nor a live payload the processor cached
        // moments before ESPN called the game final (it would read "LIVE" for the final's day)
        if (fellThrough || (espnCompleted && !game.status.completed)) uncacheable(Astro); else cache();
        // kept only when the Data API answered: a copy made in its outage would stand in for its rows for a week
        if (stamp && answered && !regressed && game.status.completed && isSettledFinal(comp)) keepLater(Astro.locals, league, id, stamp, async () => ({ kind: 'processor', payload }));
        return { game, beside: readBeside(Astro, league, game, false, tools) };
    } catch (e) {
        // a 404 is "no plays yet" only before the game ends; on a final it is a broken payload
        if (e instanceof ProcessorError && e.status === 404 && !espnCompleted) { cache(); return { pregame: true, espnGame }; }
        console.error(`${league} game ${id}: processor failed: ${e instanceof Error ? e.message : String(e)}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}

/**
 * The game as its page renders it, without a page (ACC-2026-0360's CSV export; football's routes/game.ts
 * retrieveProcessedGameAsPage): an ingested final that passes the sanity gate from the Data API (the page's step 1), else
 * ESPN's status (step 2) and the processor under the page's own TTL (step 3), the same cached request, so an export of a
 * game someone just opened costs no second play-by-play run. Null before the tip (the states the page renders as pregame);
 * an outage or a failed processor throws. Never an admin `?source=`: the export is the public page's game.
 * With 'bball-packs' on for the viewer, a settled final's kept copy first, as the page does.
 */
export async function retrieveBasketballGameAsPage(id: string, league: BasketballLeague, viewer?: App.Locals): Promise<NbaGame | null> {
    if (viewer && isFeatureEnabled('bball-packs', viewer)) {
        const kept = await retrieveKeptFinal(id, league, basketballStamp(league), false);
        if (kept?.due) rebuildLater(viewer, league, id, kept.written);
        if (kept) return kept.game;
    }
    try {
        if (isTrue((await retrieveNbaSchedule(id, league))?.status_type_completed)) {
            const rows = await retrieveNbaGameRows(id, league);
            if (!sanityGate(rows, league)) return fromDataApi(rows, league);
        }
    } catch (e) {
        console.warn(`${league} game ${id} (as page): Data API unavailable (${e instanceof Error ? e.message : String(e)}); falling through to the processor`);
    }
    const guarded = await retrieveGamePageGuarded(id, league);
    if (!guarded.page) {
        if (guarded.fetchFailed) throw new Error('ESPN unavailable'); // an outage, never "no such game"
        return null;
    }
    const comp = guarded.page?.gamepackageJSON?.header?.competitions?.[0];
    if (!comp?.status?.type || ['STATUS_SCHEDULED', 'STATUS_DELAYED', ...ESPN_INVALID_GAME_STATUS_NAMES].includes(comp.status.type.name)) {
        // a cached pregame page served through an outage may be stale (the game may have tipped since): an outage
        if (guarded.fetchFailed) throw new Error('ESPN unavailable');
        return null;
    }
    const config = getBasketballGameCacheConfig(comp.date, comp.status, BASKETBALL[league].scoreboardRefresh, league);
    try {
        return fromProcessor(await retrieveNbaProcessedGame(id, config.maxAge || 30, league, undefined, isLiveGame(comp)), league);
    } catch (e) {
        // no plays yet before ESPN calls the game is "nothing to export", as the page's pregame
        if (e instanceof ProcessorError && e.status === 404 && comp.status.type.completed !== true) return null;
        throw e;
    }
}

/** The season's GEI ladder. Decorative: a failed read leaves the number unshaded, on a page that is not held. */
async function readGeiLadder(Astro: AstroGlobal, league: BasketballLeague, season: number): Promise<GeiLadder | null> {
    try {
        return await retrieveGeiLadder(league, season);
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} GEI ladder:`, e);
        uncacheable(Astro);
        return null;
    }
}

/** BB-G15: the game's two team rows. No pair (a playoff game, the model's warm-up season) is `{}`; a failed read is null. */
async function readGamePoe(id: string, game: NbaGame, league: BasketballLeague): Promise<GameShotQuality | null> {
    const cfg = BASKETBALL[league];
    if (game.season == null) return {};
    // college keys the tables by ESPN's game id; the NBA/WNBA by the stats id, so the read is the game's day in the league's zone
    const by = cfg.currentMembers ? { gameId: id } : { date: DateTime.fromISO(game.date, { zone: 'utc' }).setZone(cfg.scoreboardTimeZone).toISODate() ?? game.date.slice(0, 10) };
    try {
        return gameTeams(await retrieveGameShotQuality(league, game.season, by), league, Number(game.home.team.id), Number(game.away.team.id)) ?? {};
    } catch (e) {
        console.error(`ERROR while loading the ${league} game ${id} shot quality:`, e);
        return null;
    }
}
