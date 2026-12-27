/**
 * The game page's data step, shared by the explicit per-league pages
 * (`pages/game/[id].astro`, `pages/nfl/game/[id].astro`).
 *
 * Why a function and not a component: a page may `return Astro.redirect(...)`
 * from its frontmatter; a component may not (a rewrite/redirect inside a
 * component aborts the stream into an empty 200 -- see the manifest gate
 * history in the page). So the redirect DECISION is returned to the page, and
 * everything else -- fetch, cache policy, telemetry -- happens here once.
 */
import type { AstroGlobal } from 'astro';
import { GAME_PAGE_MANIFEST, evaluateManifest } from '../utils/manifest';
import { retrieveGamePageGuarded, type ESPNPlayByPlayResponse, type GuardedGamePage } from '../resources/espn';
import { gopStorage } from '../utils/telemetry';
import { AIR_YARDS_WAIT, fallbackContext, isStaleLiveCopy, NoPlaysError, olderCopyMaxAge, ProcessorError, retrieveProcessedGame, retrieveSettledGame, type ProcessedGame } from '../resources/python';
import { askRepack } from '../resources/jobs';
import { isLiveGame, recentFinalCopyOn } from '../resources/liveCopy';
import { getGameCacheConfig, type GameCacheStatus } from '../utils/config';
import { isFeatureEnabled } from '../utils/features';
import { isArchiveGame, setNoindex } from '../utils/seo';
import { SOURCE_PARAM } from '../utils/adminView';
import { gameSourceRead } from '../utils/sourceOverride';
import { hasPlaceholderCompetitor, isSettledFinal, processable, recentFinalTtl, secondsToSettle, type GameComp } from '../utils/settledGame';
import { leaguePath, type League } from '../utils/league';
import { warmShareCards } from './shareCard';
import { retrieveFirstFinal } from '../resources/sdv';
import { finalScoreFirst, firstFinalLabel } from '../utils/finalScore';
import { retrieveGameExcitement } from '../resources/footballBestGames';
import { rankSettlesAt } from '../utils/footballGei';
import { PREGAME_MODELS_FLAG, type PregameModels } from '../utils/pregameModels';
import { readPregameModels } from './pregameModels';
import { readPregameTalent, type PregameTalent } from './pregameTalent';

export { isSettledFinal, processable };

export interface GameRouteData {
    league: League;
    id: string;
    espnGame: ESPNPlayByPlayResponse | null;
    game: ProcessedGame | null;
    /** scheduled/delayed with no processed plays: render the pregame page */
    pregameState: boolean;
    /** processed game carries every dataset GamePage requires */
    gameRenderable: boolean;
    /** ESPN's own status name, for the invalid-status branch */
    statusName: string | undefined;
    /** the header came from the API's payload because ESPN's cdn had nothing */
    headerFallback: boolean;
    /** the source the game was processed from (an admin's ?source= or the game's pin behind 'source-switch'); none: the default */
    source?: string;
    /** 'pregame-models': the pregame page's Model Ratings; none: not read */
    pregameModels?: PregameModels;
    /** 'pregame-talent': the pregame page's Roster Talent, null when its read failed; none: not read */
    pregameTalent?: PregameTalent;
}

export type GameRouteResult = { redirect: string } | GameRouteData;

export async function loadGameRoute(Astro: AstroGlobal, league: League): Promise<GameRouteResult> {
    // shared components (header, links, logos) read the league from locals
    Astro.locals.league = league;
    const { id } = Astro.params;
    if (!id) {
        Astro.cache.set(false);
        Astro.response.headers.set("Cache-Control", "no-store");
        return { redirect: leaguePath(league, "/") };
    }
    // 'source-switch' (preview, utils/features.ts). This is the ONLY path that
    // sends `?source=` to the API and the only one that renders without ESPN's
    // cdn; with the flag off nothing below runs and the page, its request and
    // its cache key are byte-for-byte what they were before the switch.
    const sourceSwitch = isFeatureEnabled('source-switch', Astro.locals);
    // `?source=` is an ADMIN tool (utils/adminView.ts), so it needs BOTH the
    // flag path and an authenticated admin session. Without one, the game's
    // pinned override (utils/sourceOverride.ts, KV) decides; with neither, the
    // request is the one it is today.
    const explicitSource = (sourceSwitch && Astro.locals.adminAuthed === true)
        ? Astro.url.searchParams.get(SOURCE_PARAM)
        : null;
    // started here so the pin's KV read runs alongside ESPN's; it never rejects (a failed read is `unknown`)
    const sourceRead = gameSourceRead(league, id, sourceSwitch, explicitSource);
    // only a pin falls back to ESPN when the processor refuses it; an admin's ?source= errors
    const pinned = !explicitSource;
    let espnGame: ESPNPlayByPlayResponse | null = null;
    let game: ProcessedGame | null = null;
    let headerFallback = false;
    let renderSource: string | undefined;
    let modelsRead: Promise<PregameModels> | undefined;
    let talentRead: Promise<PregameTalent> | undefined;
    try {
        // pinUnknown: KV failed, so the source is a guess and the render is never cached (below)
        // the kept copy's read (it never rejects) runs beside the pin's, and is waited for only when it can be used
        const keptRead = explicitSource ? null : retrieveSettledGame(league, id);
        const { source, unknown: pinUnknown } = await sourceRead;
        renderSource = source;
        // a settled final we keep needs nothing from ESPN: its copy carries the header read below. A pin, or not knowing
        // whether there is one, reads as before: the copy is ESPN's plays.
        if (!source && !pinUnknown) game = await keptRead;
        const guarded: GuardedGamePage = game ? { page: { gameId: Number(id), gamepackageJSON: { header: game.header } }, regressed: false, reason: null }
            : await retrieveGamePageGuarded(id, league);
        espnGame = guarded.page;
        // fetchFailed: an outage, not ESPN saying the game does not exist. A made-up id stays
        // "Game Not Found" without a processor call.
        if (!espnGame && sourceSwitch && guarded.fetchFailed === true) {
            // ESPN's cdn failed AND the KV mirror was empty. The API can still
            // process the game (from an alternate source, or from its own ESPN
            // fetch, which is not rate-limited the way Worker egress is -- see
            // resources/espn.ts on the 403s), and its payload carries the same
            // `header` the page reads. Render from that instead of 500ing into
            // "Game Not Found".
            game = await retrieveProcessedGame(id, 30, league, source, pinned);
            espnGame = { gameId: Number(id), gamepackageJSON: { header: game.header } };
            headerFallback = true;
        }
        if (!espnGame) {
            throw new Error(`Game ID ${id} had no data`);
        }
        if (guarded.regressed) {
            // ESPN served a payload older than one we have already shown. Render it
            // (there is nothing fresher to render) but never let it be cached, or
            // the backwards state would persist for the whole TTL.
            console.warn(`stale ESPN payload for game ${id}: ${guarded.reason}`);
            const gop = gopStorage.getStore();
            if (gop) {
                gop.render_outcome = 'degraded';
                gop.events.push({ table: 'error_log', row: {
                    service: 'astro', level: 'warn',
                    message: `stale ESPN payload: ${guarded.reason}`.slice(0, 500),
                    stack: null, path: leaguePath(league, `/game/${id}`), game_id: String(id), context: null } });
            }
        }

        const config = getGameCacheConfig(espnGame.gamepackageJSON.header.competitions[0].date, espnGame.gamepackageJSON.header.competitions[0].status)
        const comp0 = espnGame.gamepackageJSON.header.competitions[0];
        const toSettle = secondsToSettle(comp0); // before the reads: the game may settle while they run
        // 'pregame-models' (S18): read here, beside the processor call and before the cache policy, so a failed read holds the
        // page 5 minutes. A snapshot from after this kickoff is never shown. Never rejects. Off, or the NFL: no read.
        if (league === 'cfb' && PREGAME_STATUSES.includes(comp0.status?.type?.name ?? '') && isFeatureEnabled(PREGAME_MODELS_FLAG, Astro.locals)) {
            const { season, week } = espnGame.gamepackageJSON.header;
            const [home, away] = comp0.competitors.map((c) => ({ season: season.year, teamId: c.team.id }));
            modelsRead = readPregameModels(home, away, { kickoff: comp0.date, seasonType: season.type, week });
        }
        // 'pregame-talent' (S16): the same, for the game's own season
        if (PREGAME_STATUSES.includes(comp0.status?.type?.name ?? '')) {
            talentRead = readPregameTalent(league, Astro.locals, espnGame.gamepackageJSON.header.season.year, comp0.competitors.map((c) => c.team.id));
        }
        let noPlaysYet = false;
        if (!game && processable(comp0)) {
            const read = processorRead(comp0);
            try {
                game = await retrieveProcessedGame(id, read.ttl, league, source, pinned, read.notFoundTtl, read.settled, read.live, read.recentTtl);
            } catch (e) {
                // no plays yet (the processor's 200 with none) before the game starts: the pregame page under the game's
                // own cache policy. Thrown on, it was no-store, so every view of a scheduled game re-fetched ESPN and called
                // the processor (401862844, 2026-12-05). Anything else still throws, a 404 included: the processor also
                // answers 404 for a malformed ESPN payload and for every source failing, which must not be cached. ESPN's
                // state 'pre' keeps a mid-game delay (STATUS_DELAYED, state 'in') out.
                const notStarted = PREGAME_STATUSES.includes(comp0.status?.type?.name ?? '') && comp0.status?.type?.state === 'pre';
                if (!(e instanceof NoPlaysError) || !notStarted) throw e;
                noPlaysYet = true;
            }
        }

        // 'football-best-games' (ACC-2026-0363): the final's game_excitement row, read here before the cache policy as the
        // chip's is, and alongside it. The table fills nightly, so a final whose row is missing or not yet completed in its
        // first 3 days is "not ingested yet" and the render takes an hour, not the year; a failed read takes 5 minutes.
        // A render that is never cached (below) skips the read, and so does one processed from another source (an admin's
        // ?source= or a pin): the row is ESPN's plays, so its numbers would not describe that chart. A row whose season rank
        // is not settled yet (utils/footballGei.ts rankSettlesAt) holds the page until it is, so the rank then appears.
        // GamePage reads Astro.locals.gameExcitement.
        const comp = espnGame.gamepackageJSON.header.competitions[0];
        const excitementRead = (league === 'cfb' || league === 'nfl') && comp.status?.type?.completed === true
            && !(guarded.regressed || headerFallback || pinUnknown) && !source && isFeatureEnabled('football-best-games', Astro.locals)
            ? retrieveGameExcitement(league, id).then((row) => ({ row, failed: false }), (e) => {
                console.error(`ERROR while loading the ${league} game excitement for ${id}: ${e}`);
                return { row: null, failed: true };
            })
            : null;

        // 'final-score-first': the chip's lookup runs here, before the cache policy, so a FAILED
        // lookup caches this render for 5 minutes only. Cached for the final-game TTL, a game that
        // really is first would stay chipless; not cached at all, a Data API outage would send every
        // final to the processor on every view. GameHeader reads the label.
        let firstFinalFailed = false;
        let firstFinalPending = false;
        if (isFeatureEnabled('final-score-first', Astro.locals) && comp.status?.type?.completed === true) {
            const [a, b] = (comp.competitors ?? []).map((c) => (c?.score == null ? NaN : Number(c.score)));
            if (Number.isInteger(a) && Number.isInteger(b)) {
                const rows = await retrieveFirstFinal(league, a, b);
                firstFinalFailed = rows === null;
                // ESPN marks a game final before the next schedule ingest has it: no rows at all for a game
                // that ended in the last 3 days is "not known yet", so the render takes an hour, not the year.
                firstFinalPending = rows !== null && rows.length === 0 && Date.now() - Date.parse(comp.date) < 3 * 24 * 60 * 60 * 1000;
                Astro.locals.firstFinal = rows && finalScoreFirst(rows, id) ? firstFinalLabel(league, a, b) : null;
            }
        }

        let excitementFailed = false;
        let excitementPending = false;
        let rankUnsettled: number | null = null;
        if (excitementRead) {
            const { row, failed } = await excitementRead;
            Astro.locals.gameExcitement = row;
            excitementFailed = failed;
            excitementPending = !failed && row?.completed !== true && Date.now() - Date.parse(comp.date) < 3 * 24 * 60 * 60 * 1000;
            if (row?.completed === true && row.season != null && Date.now() < rankSettlesAt(row.season)) {
                rankUnsettled = Math.max(60 * 60, Math.ceil((rankSettlesAt(row.season) - Date.now()) / 1000));
            }
        }

        // the processor call failed and the page renders a final's copy from an older generation (resources/python.ts
        // retrieveProcessedGame): kept for the final-game TTL, that old copy would outlive the failure by a year. Kept as
        // long as the failure's hold (5 minutes for a busy processor, olderCopyHold), so the next view after it asks the
        // processor again, and a busy processor is not asked on every view.
        const olderCopyAge = olderCopyMaxAge(game);
        const olderCopy = olderCopyAge !== null;
        if (olderCopy && game) {
            const gop = gopStorage.getStore();
            if (gop) {
                gop.render_outcome = 'degraded';
                gop.events.push({ table: 'error_log', row: {
                    service: 'astro', level: 'warn', message: isStaleLiveCopy(game) ? `${comp0.status?.type?.completed ? 'recent final' : 'live game'} served from its last shared copy` : 'settled final served from an older generation copy',
                    stack: null, path: leaguePath(league, `/game/${id}`), game_id: String(id),
                    context: JSON.stringify({
                        league, gameState: comp0.status?.type?.state, ...fallbackContext(game, league),
                        policyTags: guarded.regressed || headerFallback || pinUnknown ? [] : config.tags,
                    }) } });
            }
        }

        if (guarded.regressed || headerFallback || pinUnknown) {
            // Astro.cache.set(false) emits NO header, and Workers Caching treats a
            // header-less 200 as cacheable for a heuristic two hours -- longer than any
            // live TTL here. Opting out has to be explicit.
            Astro.cache.set(false);
            Astro.response.headers.set("Cache-Control", "no-store");
        } else {
            // the shortest hold that applies; none: the game's own policy. A TBD team: an hour, not a scheduled game's
            // day, so the preview shows the teams within the hour of ESPN naming them (bowl selections). A pregame page with
            // no plays yet: 6 h at most, as basketball's (owner, 2026-12-05): PreGamePage renders through failed Data API
            // lookups, and its line and weather go stale, so a hollow or old preview must not stand for a day
            const [models, talent] = isPregame(comp0, game) ? await Promise.all([modelsRead, talentRead]) : [];
            const holds = [olderCopyAge, source ? null : recentFinalHold(toSettle, game), models?.failed || talent === null ? 5 * 60 : null, firstFinalFailed ? 5 * 60 : null, firstFinalPending ? 60 * 60 : null, excitementFailed ? 5 * 60 : null, excitementPending ? 60 * 60 : null, rankUnsettled, game?.airYardsSource === 'waiting' ? AIR_YARDS_WAIT : null, hasPlaceholderCompetitor(comp0) ? 60 * 60 : null, noPlaysYet ? PREGAME_HOLD : null].filter((n): n is number => n !== null);
            Astro.cache.set(holds.length ? { ...config, maxAge: Math.min(config.maxAge ?? Infinity, ...holds) } : config); // a hold only shortens
            // 'queue-repacks' (resources/jobs.ts): build this final's copy for good just after it settles, so no visitor waits for it
            if (game && toSettle > 0 && (league === 'cfb' || league === 'nfl')) {
                Astro.locals.cfContext?.waitUntil?.(askRepack({ league, id: String(id), at: Date.now() + toSettle * 1000 }, toSettle + 3600, toSettle));
            }
            // 'share-card': keep this game's played card in KV, drawn from the game
            // just processed, after the page is sent (routes/shareCard.ts); never from an older copy, which a kept
            // card would outlive
            if (game && !olderCopy && isFeatureEnabled('share-card', Astro.locals)) {
                Astro.locals.cfContext?.waitUntil?.(warmShareCards(id, league, espnGame.gamepackageJSON.header, game, source));
            }
        }
    } catch (e) {
        console.error(`ERROR while retrieving game data: ${e instanceof Error ? e.stack : String(e)}`);
        Astro.cache.set(false);
        Astro.response.headers.set("Cache-Control", "no-store");
        // a processor outage (a busy worker after its retries, a 5xx) is a 503, as basketball's, never a 200 error page
        if (e instanceof ProcessorError && e.status >= 500) {
            Astro.response.status = 503;
            Astro.response.headers.set("Retry-After", "60");
        }
        // no ESPN page (nor the processor's header): the error render has no game and no season, so nothing to index --
        // and an archive game's season cannot be read below, so it is covered here
        if (!espnGame) setNoindex(Astro);
    }

    // 2004-2009 college games stay out of search (utils/seo isArchiveGame): any render of one, pregame and errors included
    if (isArchiveGame(league, espnGame?.gamepackageJSON?.header?.season?.year)) setNoindex(Astro);

    const statusName = espnGame?.gamepackageJSON?.header?.competitions?.[0]?.status?.type?.name;
    // A game with no processed plays before/at kickoff is a pregame state, not a
    // GamePage render (401858212, 2026-09-07: DELAYED with an empty plays payload).
    const pregameState = isPregame(espnGame?.gamepackageJSON?.header?.competitions?.[0], game);
    const gameRenderable = !!game && evaluateManifest(GAME_PAGE_MANIFEST, game).requiredMissing.length === 0;
    return { league, id, espnGame, game, pregameState, gameRenderable, statusName, headerFallback, source: renderSource, ...(pregameState && modelsRead ? { pregameModels: await modelsRead } : {}), ...(pregameState && talentRead ? { pregameTalent: await talentRead } : {}) };
}

function isPregame(comp: GameComp | undefined, game: ProcessedGame | null): boolean {
    return PREGAME_STATUSES.includes(comp?.status?.type?.name ?? '') && (!game || !Array.isArray(game.plays) || game.plays.length === 0);
}

/** ESPN's statuses for a game not started: with no processed plays, the page is its pregame preview. */
const PREGAME_STATUSES = ['STATUS_SCHEDULED', 'STATUS_DELAYED'];
/** The longest a pregame page with no plays yet is held (basketball's RATED_PRIOR_TTL is the same 6 h). */
const PREGAME_HOLD = 6 * 60 * 60;

/**
 * How long the edge holds this game's processor 404: ten minutes for a final that kicked off two
 * days ago or more (a crawl of dead old games re-asks for them), a second for anything newer, since
 * ESPN can serve a partial payload right at the final whistle and the next request should retry.
 * ponytail: kickoff + 2 days stands in for "ended over a day ago"; ESPN gives no end time here.
 */
function notFoundTtl(comp: GameComp): number {
    return isSettledFinal(comp) ? 10 * 60 : 1;
}

/**
 * 'recent-final-copy': how long a page of a final that has not settled is kept. Its numbers may come from a copy a few hours
 * old, so it is held until the game settles, when the next view reads the copy kept for good with ESPN's corrections in it,
 * not for the final's year. A minute when the processor's own read was not final yet. Null: flag off, or any other game.
 */
function recentFinalHold(toSettle: number, game: ProcessedGame | null): number | null {
    if (!game || toSettle === 0 || !recentFinalCopyOn()) return null;
    return game?.header?.competitions?.[0]?.status?.type?.completed === true ? Math.max(60 * 60, toSettle) : 60;
}

/** The processor call the game page makes for a game ESPN's header describes: its cache TTL, its 404 TTL, and whether
 * it is a settled final (read from the kept copy). One place, so another reader of the same game asks the same way. */
export function processorRead(comp: { date: string; status: GameCacheStatus }): { ttl: number; notFoundTtl: number; settled: boolean; live: boolean; recentTtl: number } {
    return { ttl: getGameCacheConfig(comp.date, comp.status).maxAge || 30, notFoundTtl: notFoundTtl(comp), settled: isSettledFinal(comp), live: isLiveGame(comp), recentTtl: recentFinalTtl(comp) };
}

/**
 * A game's processed payload asked for the way the game page asks (Plus's CSV export): the kept copy of a settled final
 * first, else ESPN's header (through the same regression guard) sets the processor call. Null where the page would not
 * process the game: an invalid status (postponed, abandoned; ESPN_INVALID_GAME_STATUS_NAMES) or a TBD team (processable), or no header unless ESPN's fetch failed with 'source-switch'
 * on (the page's no-header fallback is for an ESPN outage; ESPN's "no such game" is null). A scheduled game is processed, as the page does: ESPN's status can lag a
 * game that already has plays. `source` is the game's pin,
 * if any (utils/sourceOverride.ts gameSourceRead), with the page's fall-back-on-retired behaviour; `pinUnknown` says the
 * pin could not be read, and ESPN is then asked first, as the page does.
 */
export async function retrieveProcessedGameAsPage(id: string, league: League, source: string | undefined, sourceSwitch: boolean, pinUnknown = false): Promise<ProcessedGame | null> {
    if (!source && !pinUnknown) {
        const kept = await retrieveSettledGame(league, id); // as the page: a settled final we keep is not asked of ESPN
        if (kept) return kept;
    }
    const guarded = await retrieveGamePageGuarded(id, league);
    const comp0 = guarded.page?.gamepackageJSON?.header?.competitions?.[0];
    if (!comp0) return sourceSwitch && guarded.fetchFailed === true ? retrieveProcessedGame(id, 30, league, source, true) : null;
    if (!processable(comp0)) return null;
    const read = processorRead(comp0);
    return retrieveProcessedGame(id, read.ttl, league, source, true, read.notFoundTtl, read.settled, read.live, read.recentTtl);
}
