import type { ProcessedGame, ProcessedPlay } from './footballGame';
export type { ProcessedGame, ProcessedDrive, ProcessedPlay } from './footballGame';
import { getSecret } from "astro:env/server"
import { env } from 'cloudflare:workers'
import cacheGenerationFile from '../../../python/CACHE_GENERATION?raw'
import { apiHeaders, wrappedFetch } from "../utils/telemetry"
import { BASKETBALL_LEAGUES, type League } from "../utils/league"
export type * from './footballBox';
import { CARD_MAX_AGE, cardState, type CardState, type CardVariant } from "../utils/shareTags"
import { decodeFootballGame } from './footballResponse'
import { currentPaperIndex } from "../utils/paperIndex"
import { NoPlaysError, ProcessorError } from "./processorErrors"
import { isSettledFinal, processable } from "../utils/settledGame"
import { FINAL_RETRY_MS, liveCopyOn, recentFinalCopyOn, sharedLiveCopy, type LiveRead } from "./liveCopy"

export { NoPlaysError, ProcessorError }

const PYTHON_HTTP_URL = getSecret("PYTHON_HTTP_URL") || 'http://python:5000';
const PYTHON_HTTP_TOKEN = getSecret("PYTHON_HTTP_TOKEN");
// nginx refuses an API call without it (utils/telemetry.ts apiHeaders)
const GOP_ORIGIN_KEY = getSecret("GOP_ORIGIN_KEY");
export const APP_VERSION = getSecret("APP_VERSION") || "dev";
// What the API's responses depend on: the python/ tree and the sportsdataverse-py
// the deployed API reports installing (deploy.yml). Keying the API-layer cache on this, not on
// APP_VERSION, keeps a deploy that changes neither from re-processing every game:
// on 2026-10-29 each deploy sent the whole crawl to a cold, ~17-games-a-minute API.
export const PROCESSOR_VERSION = getSecret("PROCESSOR_VERSION") || APP_VERSION;
// A processed game keys on its sport's own version, a hash of the code that sport runs (python/processor_version.py), so
// a basketball change in sportsdataverse-py keeps every processed football game.
const FOOTBALL_VERSION = getSecret("PROCESSOR_VERSION_FOOTBALL") || PROCESSOR_VERSION;
const BASKETBALL_VERSION = getSecret("PROCESSOR_VERSION_BASKETBALL") || PROCESSOR_VERSION;
export const processorVersion = (league: string): string =>
    league === 'cfb' || league === 'nfl' ? FOOTBALL_VERSION : (BASKETBALL_LEAGUES as readonly string[]).includes(league) ? BASKETBALL_VERSION : PROCESSOR_VERSION;

// The processor mixes offense, defense and official rows. The latter may have no
// possession key. Leave those in their original order and accept string or numeric ids.
function cleanUpBoxScores(rows: object[], pbp: ProcessedGame): void {
    const key = rows.length && Object.hasOwn(rows[0], 'def_pos_team') ? 'def_pos_team' : 'pos_team';
    const id = (row: object) => (row as Partial<Record<typeof key, unknown>>)[key];
    const { home, away } = pbp.teamInfo;
    rows.sort((a, b) => {
        if (id(a) == away.id && id(b) == home.id) return -1;
        if (id(b) == away.id && id(a) == home.id) return 1;
        return 0;
    });
}

// Payloads retrieveProcessedGame served from an older generation's copy because today's processing failed, with how long
// a page rendered from one may be kept (routes/game.ts): cached for the final-game TTL, the old copy would outlive the
// failure by a year. How long depends on why it failed (olderCopyHold).
const OLDER_COPY = new WeakMap<object, number>();
/** seconds a page rendered from `game` may be cached, when it is an older generation's copy; null when it is not one */
export const olderCopyMaxAge = (game: ProcessedGame | null | undefined): number | null => (game != null ? OLDER_COPY.get(game) ?? null : null);
// 'live-shared-copy': the older copies that are a live game's last shared copy (resources/liveCopy.ts), or a recent final's, not an older generation's
const STALE_LIVE = new WeakSet<object>();
const fallbackInfo = new WeakMap<object, { source: 'live' | 'recent-final' | 'settled'; ageMs?: number; generationKey?: string; reason?: LiveRead['copyReason'] | 'invalid-payload' | 'processor-error' | 'read-failed'; status?: number }>();
/** Expose only metadata, never the payload, URL or raw processor error. */
export function fallbackContext(game: ProcessedGame, league: League) {
    return { processor: processorVersion(league), retrySeconds: olderCopyMaxAge(game), ...fallbackInfo.get(game) };
}
export const isStaleLiveCopy = (game: ProcessedGame | null | undefined): boolean => game != null && STALE_LIVE.has(game);

/**
 * How long a page rendered from an older copy is kept, by why today's processing failed. A busy, timed-out or unreachable
 * processor passes: asked again in 5 minutes. Another 5xx may be this game crashing the processor every time: an hour, so
 * a crawl does not send it to the processor every 5 minutes for good. A game that no longer processes (a 4xx, or an answer
 * the page cannot shape, such as one without plays) is asked again in a day.
 */
export function olderCopyHold(answered: boolean, e: unknown): number {
    if (answered) return 24 * 60 * 60;
    if (!(e instanceof ProcessorError)) return 5 * 60;
    if (e.status === 503 || e.status === 504) return 5 * 60;
    return e.status >= 500 ? 60 * 60 : 24 * 60 * 60;
}

/**
 * `fallbackOnRetired`: `source` is a pin (utils/sourceOverride.ts), so a 400 falls back to ESPN; see requestProcess.
 * `notFoundTtl`: how long the edge holds a processor 404 (requestProcessor).
 * `settled`: the game is a settled final, so its payload is read from and kept in R2 (settledKey).
 * `live`: ESPN calls the game in progress, so with 'live-shared-copy' on it is read through the shared live copy
 * (requestProcessLive); a refresh that failed renders the last copy, marked like an older generation's (olderCopyMaxAge).
 * `recentTtl`: seconds a final's shared copy serves in its first two days (utils/settledGame.ts recentFinalTtl), 0 for any
 * other game; used only with 'recent-final-copy' on.
 */
export async function retrieveProcessedGame(gameId: string | number, cacheTTL: number, league: League = 'cfb', source?: string, fallbackOnRetired = false, notFoundTtl = 1, settled = false, live = false, recentTtl = 0): Promise<ProcessedGame> {
    // a `source` (the 'source-switch' path: an admin's ?source= or a pin) never reaches R2: the key carries none
    const key = settled && !source ? settledKey(league, gameId) : null;
    const read = key ? await readSettled(key) : null;
    const stored = typeof read === 'string' ? read : null;
    if (stored !== null) {
        try {
            return shapeProcessedGame(notWaiting(decodeFootballGame(stored, league, gameId)), league);
        } catch (e) {
            // an unusable copy is processed again below, and the fresh payload replaces it
            console.warn(`settled-final ${key} unusable, processing again: ${e}`);
        }
    }
    let content: string;
    let pbp: ProcessedGame;
    let answered = false;
    try {
        const got = await requestProcessLive(gameId, cacheTTL, league, source, fallbackOnRetired, notFoundTtl, live, false, recentTtl, key !== null);
        content = got.text;
        answered = true;
        pbp = shapeProcessedGame(got.game ?? decodeFootballGame(content, league, gameId), league);
        if (got.stale) {
            OLDER_COPY.set(pbp, recentTtl ? FINAL_RETRY_MS / 1000 : cacheTTL);
            STALE_LIVE.add(pbp);
            fallbackInfo.set(pbp, { source: recentTtl ? 'recent-final' : 'live', ageMs: got.copyAgeMs, reason: got.copyReason, status: got.refreshStatus });
        }
        await got.keep(); // a live payload is shared only once it has shaped
    } catch (e) {
        // A re-key (a CACHE_GENERATION bump) must not cost a page its last good copy: a final ESPN no longer serves,
        // or that no longer processes, renders from the previous generation's copy. It is served, never carried
        // forward, and marked (olderCopyMaxAge) so the page that renders it is cached briefly: the next render asks the
        // processor again.
        // Newest first, and only while R2 answers: a read that failed is not a missing copy, so walking past it could
        // serve an older generation's numbers (the ones its bump replaced) when a newer copy exists. Stopping there also
        // keeps a stalled R2 to one wait here, however many generations there are.
        for (const previous of key && read !== READ_FAILED ? previousSettledKeys(league, gameId) : []) {
            const old = await readSettled(previous);
            if (old === READ_FAILED) break;
            if (old === null) continue;
            try {
                const fallback = shapeProcessedGame(decodeFootballGame(old, league, gameId), league);
                console.warn(`settled-final ${key} could not be processed again, serving ${previous}: ${e}`);
                OLDER_COPY.set(fallback, olderCopyHold(answered, e));
                fallbackInfo.set(fallback, {
                    source: 'settled', generationKey: previous,
                    reason: answered ? 'invalid-payload' : e instanceof ProcessorError ? 'processor-error' : 'read-failed',
                    status: e instanceof ProcessorError ? e.status : undefined,
                });
                return fallback;
            } catch { /* this old copy is no better: try an older one, else the original error stands */ }
        }
        throw e;
    }
    // kept only once it has rendered: a payload this cannot shape must not be kept for good. Nor is one still waiting for the
    // NFL's air yards (python/nfl_air_yards.py): the kept copy would never get them
    if (key && pbp.airYardsSource !== 'waiting') await writeSettled(league, key, content);
    return pbp;
}

// saved finals name a digest of the box scores as this leaves them (utils/leanGameHtml.ts): changing that needs a purge
// (CLAUDE.md, Feature flags; test/leanGameHtml.test.ts pins it)
function shapeProcessedGame(processed: ProcessedGame, league: League): ProcessedGame {
    const pbp: ProcessedGame = {
        ...processed,
        // a copy kept before a refit is scored again with today's weights, so its page agrees with the season pages
        ...(processed.paperIndex ? { paperIndex: currentPaperIndex(processed.paperIndex, league) } : {}),
        scoringPlays: processed.plays.filter((p: ProcessedPlay) => ("scoringPlay" in p) && (p.scoringPlay == true)),
    };

    pbp.advBoxScoreSpans ??= {};
    for (const score of [pbp.advBoxScore, ...Object.values(pbp.advBoxScoreSpans)]) {
        for (const rows of Object.values(score ?? {})) cleanUpBoxScores(rows, pbp);
    }

    pbp.advBoxScoreSpans["all"] = pbp.advBoxScore;

    for (const baseData of Object.values(pbp.advBoxScoreNonGarbage ?? {})) {
        cleanUpBoxScores(baseData, pbp);
    }

    const homeTeamId = parseInt(pbp.teamInfo.home.id);
    const awayTeamId = parseInt(pbp.teamInfo.away.id);
    const status = pbp.header.competitions[0].status
    if (pbp != null && status.type.completed == true) {
        if (pbp.plays[pbp.plays.length - 1].pos_team == homeTeamId && (pbp.plays[pbp.plays.length - 1].homeScore > pbp.plays[pbp.plays.length - 1].awayScore)) {
            pbp.plays[pbp.plays.length - 1].winProbability.after = 1.0
        } else if (pbp.plays[pbp.plays.length - 1].pos_team == awayTeamId && (pbp.plays[pbp.plays.length - 1].homeScore < pbp.plays[pbp.plays.length - 1].awayScore)) {
            pbp.plays[pbp.plays.length - 1].winProbability.after = 1.0
        } else {
            pbp.plays[pbp.plays.length - 1].winProbability.after = 0.0
        }

        pbp.gei = calculateGEI(pbp.plays, homeTeamId)
    }

    return pbp;
}

function calculateGEI(plays: ProcessedPlay[], homeTeamId: string | number): number {
    const wpDiffs: number[] = []
    for (var i = 0; i < plays.length; i++) {
        let play = plays[i]

        var nextPlay = null;
        if ((i + 1) >= plays.length) {
            nextPlay = null
        } else {
            nextPlay = plays[i + 1]
        }
        
        function calculateHomeWP(play: ProcessedPlay) {
            let offWP = play != null ? play.winProbability.before : 0.0
            if (offWP == null) return null // an overtime try with no WP (footballResponse.ts)
            let defWP = 1.0 - offWP
            
            let homeWP = (play.pos_team == homeTeamId) ? offWP : defWP
            return homeWP
        }
        
        // The last play's "next" home WP is the result, whoever has the ball:
        // keying it on possession flipped it whenever the away team took the
        // final snap. 0.5 for a tie (NFL).
        const finalWP = (play.homeScore > play.awayScore) ? 1.0 : (play.homeScore < play.awayScore) ? 0.0 : 0.5
        let nextPlayWP = (nextPlay != null) ? calculateHomeWP(nextPlay) : finalWP
        
        const playWP = calculateHomeWP(play)
        // a swing needs both ends, as python/excitement.py counts it
        if (playWP != null && nextPlayWP != null) wpDiffs.push(nextPlayWP - playWP)
    }

    let normalizeFactor = (plays.length == 0) ? 0 : (179.01777401608126 / plays.length)
    let gei = wpDiffs.map(p => Math.abs(p)).reduce((acc, val) => acc + val, 0)
    return normalizeFactor * gei
}

/** What `GET /{league}/{id}/sources` answers: the contract's registry. */
export interface GameSources {
    /** the league's failover order, ESPN first and terminal */
    sources: string[]
    contract_version: string | null
    contract_sha: string | null
}

/**
 * The processing sources the deployed sportsdataverse-py offers for a league.
 *
 * Only the admin tools call this, and it is a small static list per deploy, so
 * it is keyed on PROCESSOR_VERSION exactly like the processed-game response: a build
 * carrying a new adapter invalidates it with no purge. Fail-open -- the admin
 * toolbar renders with ESPN alone if the API cannot answer.
 */
const SOURCES_TIMEOUT_MS = 10_000;

export async function retrieveGameSources(gameId: string | number, league: League = 'cfb'): Promise<GameSources | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/${gameId}/sources`, {
            // bounded: the pin endpoint (pages/admin/api/source-override.ts) awaits this before
            // writing, so a stalled processor must become an error, not a hung admin request
            signal: AbortSignal.timeout(SOURCES_TIMEOUT_MS),
            headers: {
                "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`,
                "Referer": "gameonpaper.com",
                ...apiHeaders(GOP_ORIGIN_KEY),
            },
            cf: {
                cacheEverything: true,
                cacheTtlByStatus: { "200-299": 3600, 404: 1, "500-599": 0 },
                // Per GAME, not per league: the body echoes `game_id`, so a
                // league-wide key served /cfb/1/sources for /cfb/2/sources.
                // See the route's docstring -- the echo is kept for the id-map
                // follow-up, which makes the body vary per game for real.
                cacheKey: `${PYTHON_HTTP_URL}/${league}/${gameId}/sources?v=${PROCESSOR_VERSION}`,
            }
        });
        const body: GameSources = JSON.parse(await req.text());
        return Array.isArray(body?.sources) && body.sources.length ? body : null;
    } catch (e) {
        console.error(`ERROR while listing sources for ${league} ${gameId}: ${e}`);
        return null;
    }
}

/** What a card draws from the page's processed game: the plays' win-probability track and the Paper Index. */
export interface CardPage {
    plays: Record<string, unknown>[], paperIndex?: { homeShare: number }, state: CardState,
    /** drawn from a recent final's old copy (its refresh running or failed): the card is served, never kept */
    oldCopy?: true,
}
const CARD_PLAY_KEYS = ['scrimmage_play', 'winProbability', 'period', 'pos_team', 'homeScore', 'awayScore', 'scoringPlay'] as const satisfies readonly (keyof ProcessedPlay)[];

/** A processed game slimmed to what a card reads (copies: the page may mutate its plays while rendering). */
export function cardPage(game: ProcessedGame): CardPage {
    const homeShare = game.paperIndex?.homeShare;
    return {
        plays: game.plays.map((p) => Object.fromEntries(CARD_PLAY_KEYS.filter((k) => k in p).map((k) => [k, p[k]]))),
        paperIndex: typeof homeShare === 'number' ? { homeShare } : undefined,
        state: cardState(game.header.competitions[0].status),
    };
}

/**
 * The game page's own processed game, slimmed to what a card reads, or null when the API has
 * none. It is the page's `/process` request (same path, same cache entry, same TTL), so a card
 * costs the API drawing only: the play-by-play pipeline runs once per page cache window, for the
 * page, and never again for a card. `state` is the state that payload was processed in.
 */
export async function retrieveCardPage(gameId: string | number, league: League, cacheTTL: number, source?: string, fallbackOnRetired = false, live = false, recentTtl = 0, settled = false): Promise<CardPage | null> {
    try {
        const got = await requestProcessLive(gameId, cacheTTL, league, source, fallbackOnRetired, 1, live, true, recentTtl, settled && !source);
        const game = got.game ?? decodeFootballGame(got.text, league, gameId, true);
        const page = cardPage(game);
        if (page.plays.length && game.plays.every(p => p.winProbability)) await got.keep();
        return got.stale && recentTtl > 0 ? { ...page, oldCopy: true } : page;
    } catch (e) {
        console.error(`ERROR while fetching the processed game for a share card, ${league} ${gameId}: ${e}`);
        return null;
    }
}

/**
 * A game's share card from the API (python/share_card.py) as PNG bytes, or null when
 * the API cannot render one. `pregame` is GOP's projection: home-relative margin and the
 * home side's win probability. A pregame card is the API's GET, cached at the edge for as
 * long as the card may be (CARD_MAX_AGE), keyed per deploy, state, variant and projection,
 * so a new renderer redraws every card. A played game's card is a POST carrying `page` (the
 * plays the game page already processed, retrieveCardPage), which has no edge cache of its
 * own: the route keeps it in KV and its `cache.set` for CARD_MAX_AGE, both per deploy
 * (routes/shareCard.ts).
 */
export async function retrieveShareCard(gameId: string | number, league: League, state: CardState, variant: CardVariant, pregame?: { margin: number, homeWinProb: number | null }, logos?: { home: string, away: string }, page?: CardPage | null): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    const query = new URLSearchParams({ state, variant });
    if (pregame) {
        query.set('proj_margin', String(pregame.margin));
        if (pregame.homeWinProb != null) query.set('proj_wp', String(pregame.homeWinProb));
    }
    // each side's art (shareTags cardLogoUrl), in the cache key too: PROCESSOR_VERSION does not move with an
    // Astro-only deploy that changes a team's art
    const art = new URLSearchParams(logos ? { home_logo: logos.home, away_logo: logos.away } : {});
    const url = `${PYTHON_HTTP_URL}/${league}/${gameId}/card.png?${query}${logos ? `&${art}` : ''}`;
    const auth = { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", ...apiHeaders(GOP_ORIGIN_KEY) };
    try {
        let req: Response;
        if (state === 'pre') {
            req = await wrappedFetch(url, {
                headers: auth,
                cf: {
                    cacheEverything: true,
                    cacheTtlByStatus: { "200-299": CARD_MAX_AGE[state], 404: 1, "500-599": 0 },
                    cacheKey: `${PYTHON_HTTP_URL}/${league}/${gameId}/card.png?${query}${logos ? `&${art}` : ''}&v=${PROCESSOR_VERSION}`,
                }
            });
        } else {
            req = await wrappedFetch(url, {
                method: 'POST',
                headers: { ...auth, "Content-Type": "application/json" },
                body: JSON.stringify(page ? { plays: page.plays, paperIndex: page.paperIndex } : {}),
            });
        }
        if (!req.ok) {
            console.error(`ERROR share card ${league} ${gameId} ${query}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} ${gameId}: ${e}`);
        return null;
    }
}

/**
 * 'bball-share-card' (preview): a basketball game's card from the API (python/share_card.py render_basketball) as PNG
 * bytes, or null when the API cannot draw one. Always a POST of `body`, built from the game the page renders
 * (basketball/shareCard.ts), so a card costs drawing and never a play-by-play run; the route keeps it (routes/basketball/shareCard.ts).
 */
const BASKETBALL_CARD_TIMEOUT_MS = 15000;
export async function retrieveBasketballShareCard(gameId: string | number, league: League, state: 'live' | 'final', body: unknown, variant: 'full' | 'spoilerfree' = 'full'): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/${gameId}/card.png?state=${state}&variant=${variant}`, {
            method: 'POST',
            headers: { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", "Content-Type": "application/json", ...apiHeaders(GOP_ORIGIN_KEY) },
            body: JSON.stringify(body),
            // drawing takes about a second: a stalled API becomes the route's handled 502, not a hung crawler fetch
            signal: AbortSignal.timeout(BASKETBALL_CARD_TIMEOUT_MS),
        });
        if (!req.ok) {
            console.error(`ERROR share card ${league} ${gameId} ${state}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} ${gameId}: ${e}`);
        return null;
    }
}

/**
 * 'bball-series' + 'bball-share-card' (preview): a playoff series' card (python/share_card.py render_basketball_series)
 * as PNG bytes, from the strings the Worker formats (basketball/seriesCard.ts); null when the API is unreachable.
 */
export async function retrieveBasketballSeriesCard(league: League, seriesId: string, variant: 'full' | 'spoilerfree', body: unknown): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/series/${seriesId}/card.png?variant=${variant}`, {
            method: 'POST',
            headers: { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", "Content-Type": "application/json", ...apiHeaders(GOP_ORIGIN_KEY) },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(BASKETBALL_CARD_TIMEOUT_MS),
        });
        if (!req.ok) {
            console.error(`ERROR share card ${league} series ${seriesId}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} series ${seriesId}: ${e}`);
        return null;
    }
}

/**
 * 'bball-share-card' (preview), G-R5: a basketball player's or team's card (python/share_card.py render_basketball_stats) as PNG
 * bytes, or null when the API cannot draw one. A POST of the strings the card draws (basketball/statCard.ts), so the API reads nothing.
 */
export async function retrieveBasketballStatCard(league: League, kind: 'players' | 'team', id: number, body: unknown): Promise<ArrayBuffer | null> {
    if (!PYTHON_HTTP_TOKEN) return null;
    try {
        const req = await wrappedFetch(`${PYTHON_HTTP_URL}/${league}/${kind}/${id}/card.png`, {
            method: 'POST',
            headers: { "Authorization": `Bearer ${btoa(PYTHON_HTTP_TOKEN)}`, "Referer": "gameonpaper.com", "Content-Type": "application/json", ...apiHeaders(GOP_ORIGIN_KEY) },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(BASKETBALL_CARD_TIMEOUT_MS),
        });
        if (!req.ok) {
            console.error(`ERROR share card ${league} ${kind} ${id}: HTTP ${req.status}`);
            return null;
        }
        return await req.arrayBuffer();
    } catch (e) {
        console.error(`ERROR while fetching share card for ${league} ${kind} ${id}: ${e}`);
        return null;
    }
}

/**
 * GET `${PYTHON_HTTP_URL}/${path}[?query]` with the processor's auth and the Workers cache block;
 * returns the body text. `query` is a bare query string (no `?`); the cache key carries it after
 * the deploy version (`?v=...&query`), never a second `?`. A non-2xx answer throws `ProcessorError`;
 * `timeoutMs` (the NBA path only) aborts a slow fetch as `ProcessorError(504)`.
 */
// The processor answers 503 `busy` when the worker that took the request is already running one
// /process (python/app.py one_heavy_at_a_time). Another worker is usually idle, so try again; when
// every worker is busy, the backoff (0.5, 1, 2, 4 s: 7.5 s in all) waits here, in the Worker, where
// waiting costs the processor nothing, instead of answering a peak with an error page at once.
// The same retry covers nginx's queue-full 503 (the #734 pool bound). An ESPN fetch failure is a 503 too (football and
// basketball AssetFetchError), but sdv-py has already retried ESPN, so it carries X-GOP-No-Retry and is not asked again:
// each retry would hold a heavy worker for up to a minute of ESPN retries during an outage.
const BUSY_RETRIES = 4;
const BUSY_DELAY_MS = 500;

/** With 'recent-final-copy' on, whose edge entry a football read is: a recent final's shared copy, or the read at settlement
 * whose payload is kept for good. '' is the ordinary entry. */
type EdgeKey = '' | 'recent' | 'settled';
const settledEdgeKey = (settled: boolean): EdgeKey => (settled && recentFinalCopyOn() ? 'settled' : '');

/** `live`: a live game's read for the shared copy, which the processor counts against its live cap (X-GOP-Live) */
export async function requestProcessor(path: string, cacheTTL: number, query = '', timeoutMs?: number, notFoundTtl = 1, live = false, edgeKey: EdgeKey = ''): Promise<string> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await requestProcessorOnce(path, cacheTTL, query, timeoutMs, notFoundTtl, live, edgeKey);
        } catch (e) {
            if (!(e instanceof ProcessorError) || e.status !== 503 || e.noRetry || attempt >= BUSY_RETRIES) throw e;
            await new Promise((r) => setTimeout(r, BUSY_DELAY_MS * 2 ** attempt));
        }
    }
}

/** how long an NFL final without the NFL's air yards yet is held, by the edge, the shared copy and the page (routes/game.ts) */
export const AIR_YARDS_WAIT = 60 * 60;

/** A kept copy, unless it is still waiting for the NFL's air yards. None is written, except by an older Worker while a deploy has
 *  the new API answering it: read as unusable, it is processed again and replaced. */
function notWaiting(game: ProcessedGame): ProcessedGame {
    if (game.airYardsSource === 'waiting') throw new Error("kept while waiting for the NFL's air yards");
    return game;
}

async function requestProcessorOnce(path: string, cacheTTL: number, query: string, timeoutMs: number | undefined, notFoundTtl: number, live: boolean, edgeKey: EdgeKey): Promise<string> {
    if (!PYTHON_HTTP_TOKEN) {
        throw Error("PYTHON_HTTP_TOKEN not set, can not fire request")
    }
    const encodedToken = btoa(PYTHON_HTTP_TOKEN);
    let req: Response, text: string;
    try {
        req = await wrappedFetch(`${PYTHON_HTTP_URL}/${path}${query ? `?${query}` : ''}`, {
            ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
            headers: {
                "Authorization": `Bearer ${encodedToken}`,
                "Referer": "gameonpaper.com",
                // who the call is for, and the origin key; cacheKey below is explicit, so these never split the cache
                ...apiHeaders(GOP_ORIGIN_KEY),
                // python/app.py live_games_capped; only ever sent with 'live-shared-copy' on (resources/liveCopy.ts)
                ...(live ? { "X-GOP-Live": "1" } : {}),
            },
            cf: {
                cacheEverything: true,
                // a 404 can be transient (an ESPN outage, a partial payload at the final whistle:
                // python/app.py), so it is held a second unless the caller knows better: the game page
                // holds one ten minutes for a final days old, against a crawl of dead old games
                // (routes/game.ts). No purge reaches this entry, only a deploy (processorVersion).
                // An NFL final still waiting for the NFL's air yards answers 203 (python/app.py): held an hour at most, not a final's year
                cacheTtlByStatus: path.startsWith('nfl/')
                    ? { "200-202": cacheTTL, 203: Math.min(cacheTTL, AIR_YARDS_WAIT), "204-299": cacheTTL, 404: notFoundTtl, "500-599": 0 }
                    : { "200-299": cacheTTL, 404: notFoundTtl, "500-599": 0 },
                // A completed game's API response is cached for a year. Keying it on the
                // sport's processor version means a deploy that changes what processes it
                // invalidates it without any zone purge, and any other deploy keeps it; the page-side tag purge then re-renders
                // from a fresh API response.
                // the shared live copy's refresh (TTL 0: resources/liveCopy.ts) keys apart, so it never reads an entry another
                // read of the game stored. So do a recent final's reads ('recent-final-copy'), its refresh and its read with
                // R2 down each under their own, and the read whose payload is kept for good: the ordinary entry can hold, for a
                // year, what a colo read just after the whistle before the flag went on. Every other key is as it was
                cacheKey: `${PYTHON_HTTP_URL}/${path}?v=${processorVersion(path.split('/', 1)[0])}${query ? `&${query}` : ''}${edgeKey === 'settled' ? '&settled=1' : edgeKey === 'recent' ? cacheTTL === 0 ? '&recent=1' : '&recent=edge' : live && cacheTTL === 0 ? '&live=1' : ''}`,
            }
        })
        text = await req.text();
    } catch (e: unknown) {
        if (timeoutMs && e && typeof e === 'object' && 'name' in e && (e.name === 'TimeoutError' || e.name === 'AbortError')) throw new ProcessorError(504, `processor timed out after ${timeoutMs}ms: ${path}`);
        throw e;
    }
    if (!req.ok) throw new ProcessorError(req.status, text.slice(0, 500), req.headers.get('X-GOP-No-Retry') === '1');
    return text;
}

/**
 * `/process` for one game and source. The page and its card both come through here, so they
 * build the same query and share a cache entry. With `fallbackOnRetired` -- the source is a PIN
 * (utils/sourceOverride.ts), not an admin's `?source=` -- a source this deploy no longer serves
 * (the contract pin dropped the adapter: 400 unknown source) falls back to ESPN rather than
 * losing the game for every viewer. An admin's explicit `?source=` never falls back: ESPN's game
 * rendered under that source's label (and compared with ESPN as if it were that source) would
 * be a wrong answer, where the error is a true one.
 */
async function requestProcess(gameId: string | number, cacheTTL: number, league: League, source?: string, fallbackOnRetired = false, notFoundTtl = 1, live = false, edgeKey: EdgeKey = ''): Promise<string> {
    const path = `${league}/${gameId}/process`;
    try {
        return await requestProcessor(path, cacheTTL, source ? `source=${encodeURIComponent(source)}` : '', undefined, notFoundTtl, live, edgeKey);
    } catch (e) {
        if (!source || !fallbackOnRetired || !(e instanceof ProcessorError) || e.status !== 400) throw e;
        console.warn(`source ${source} rejected for ${league} ${gameId}; processing from ESPN: ${e.message}`);
        return requestProcessor(path, cacheTTL, '', undefined, notFoundTtl, live);
    }
}

/** a bound on the shared copy's refresh, the length of gunicorn's `timeout` (python/gunicorn.conf.py), well past a live
 * compute: a hung one falls back to the last shared copy (a 504, passing) instead of holding the page. Aborting here does
 * not free the processor's thread. */
const LIVE_COMPUTE_TIMEOUT_MS = 120_000;

/**
 * requestProcess, through the shared live copy (resources/liveCopy.ts) when 'live-shared-copy' is on and this is a live
 * game's plain read. A `source` read (an admin's ?source= or a pin) keeps its own edge entry, never the shared copy, but
 * still counts against the box's live cap. The shared copy's refresh skips the edge cache (a TTL of 0 for a 2xx, under
 * its own key): a colo's entry up to a TTL old would otherwise be stamped as computed now. With the flag off, requestProcess as is.
 * `recentTtl` (retrieveProcessedGame): with 'recent-final-copy' on, a final in its first two days is read the same way
 * through its own copy, refreshed after that many seconds. It is no live game, so it carries no X-GOP-Live. Its payload is
 * kept only if it is itself final: ESPN's page can say so before what the processor reads does. With R2 down it is held at
 * the edge for `recentTtl`, under a key of its own. `settled`: the payload is about to be kept for good, so with the flag on
 * it keys apart too, and never finds an entry a colo stored before the game settled.
 */
async function requestProcessLive(gameId: string | number, cacheTTL: number, league: League, source: string | undefined, fallbackOnRetired: boolean,
    notFoundTtl: number, live: boolean, forCard = false, recentTtl = 0, settled = false): Promise<LiveRead & { game?: ProcessedGame }> {
    const capped = live && liveCopyOn();
    const recent = !live && recentTtl > 0 && recentFinalCopyOn();
    // Keep the parsed candidate for the caller. The fallback may be a different response.
    let candidate: { text: string; game: ProcessedGame } | undefined;
    const decode = (text: string, allowPartial: boolean) => {
        if (candidate?.text !== text) candidate = { text, game: decodeFootballGame(text, league, gameId, allowPartial) };
        return candidate.game;
    };
    if (!(capped || recent) || source) {
        const text = await requestProcess(gameId, cacheTTL, league, source, fallbackOnRetired, notFoundTtl, capped, settledEdgeKey(settled));
        return { text, stale: false, keep: async () => {} };
    }
    const read = await sharedLiveCopy(league, gameId, recent ? recentTtl : cacheTTL, processorVersion(league), async shared => {
        const text = await requestProcessor(`${league}/${gameId}/process`, shared ? 0 : recent ? recentTtl : cacheTTL, '', LIVE_COMPUTE_TIMEOUT_MS, notFoundTtl, capped, recent ? 'recent' : '');
        decode(text, forCard); // a malformed refresh can still fall back to a recent valid copy
        return text;
    }, text => (decode(text, false).airYardsSource === 'waiting' ? AIR_YARDS_WAIT : undefined), recent);
    const game = decode(read.text, forCard);
    const keep = recent && game.header.competitions[0].status.type.completed !== true ? async () => {} : read.keep;
    return { ...read, keep, game };
}

/**
 * A settled final (completed, kicked off two days ago or more: routes/game.ts `isSettledFinal`) never
 * changes, so its processed payload is kept in R2 for good, gzipped, keyed on python/CACHE_GENERATION
 * rather than processorVersion. The edge cache above is per data centre and evictable, and re-keys on
 * every change to football's processing; on 2026-11-16 a crawl from ~4,200 IPs re-processed old
 * games colo by colo. This copy is global and outlives deploys: bump CACHE_GENERATION to re-key it. A bump, or a
 * packs-backfill --stale pass, is followed by purge-game-cache tags=game-completed, run by deploy.yml and
 * packs-backfill.yml themselves: a cached lean page's spans.json is bound to the copy it read ('lean-game-html',
 * routes/gameSpans.ts; CLAUDE.md, Feature flags).
 * ponytail: lives in the PRO_BUCKET under `processed/`; a bucket of its own is a wrangler.jsonc entry.
 */
export const CACHE_GENERATION = cacheGenerationFile.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#')) ?? '0';
export const settledKey = (league: League, gameId: string | number) => `processed/g${CACHE_GENERATION}/${league}/${gameId}.json.gz`;
/**
 * the generations before this one, newest first, a fallback only (retrieveProcessedGame); none below 1. Every one,
 * not just the last: a fallback is never written forward, so a final that stopped processing after one bump has
 * only its older copy, and the next bump must not cost it that.
 */
const previousSettledKeys = (league: League, gameId: string | number): string[] => {
    const n = Number(CACHE_GENERATION);
    if (!Number.isInteger(n)) return [];
    return Array.from({ length: Math.max(0, n - 1) }, (_, i) => `processed/g${n - 1 - i}/${league}/${gameId}.json.gz`);
};

// R2 is a shortcut, never a dependency: a read or write slower than this is abandoned (a read
// falls through to the processor), so a stalled binding cannot hold a page render.
const R2_WAIT_MS = 2000;
export const within = <T,>(p: Promise<T>, what: string, waitMs = R2_WAIT_MS): Promise<T> => Promise.race([p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} took over ${waitMs} ms`)), waitMs))]);
// the read that comes before ESPN (retrieveSettledGame) runs on every uncached football game, live ones too, so a slow
// R2 costs them this at most; the read after ESPN has called the game settled keeps the full wait.
export const R2_FIRST_WAIT_MS = 750;

/** readSettled's answer when R2 failed or timed out, as distinct from null, no copy kept */
const READ_FAILED = Symbol('settled-final read failed');

async function readSettled(key: string, waitMs = R2_WAIT_MS): Promise<string | null | typeof READ_FAILED> {
    try {
        return await within((async () => {
            const obj = await env.PRO_BUCKET?.get(key);
            return obj ? await new Response(obj.body.pipeThrough(new DecompressionStream('gzip'))).text() : null;
        })(), 'read', waitMs);
    } catch (e) {
        console.warn(`settled-final read failed for ${key}: ${e}`);
        return READ_FAILED;
    }
}

/**
 * The kept copy of a settled final, read BEFORE anyone asks ESPN, or null: no copy at this generation, a slow or failed
 * R2, a copy that does not shape, one whose own header is not a settled game the page processes, or a league that keeps
 * none. A copy is only ever written for a game ESPN called settled (retrieveProcessedGame's `settled`, buildSettledPack's
 * own check), so its being there is the answer to "is this game final": ESPN has nothing to add, and an ESPN outage costs
 * these pages nothing. The copy is ESPN's plays, so a caller with a pinned or chosen source does not use it. Only the
 * current generation counts: after a CACHE_GENERATION bump a game is asked for again as before, and older generations stay
 * a fallback for a failed processor.
 */
export async function retrieveSettledGame(league: League, gameId: string | number): Promise<ProcessedGame | null> {
    if (!(PACK_LEAGUES as readonly League[]).includes(league) || !/^\d{1,12}$/.test(String(gameId))) return null;
    const key = settledKey(league, gameId);
    const text = await readSettled(key, R2_FIRST_WAIT_MS);
    if (typeof text !== 'string') return null;
    try {
        const game = shapeProcessedGame(notWaiting(decodeFootballGame(text, league, gameId)), league);
        const comp = game.header?.competitions?.[0];
        return comp && isSettledFinal(comp) && processable(comp) ? game : null;
    } catch (e) {
        console.warn(`settled-final ${key} unusable, asking ESPN: ${e}`);
        return null;
    }
}

/** the gzipped size written, or null when the write failed (the page goes on without it; the builder reports it) */
async function writeSettled(league: League, key: string, content: string): Promise<number | null> {
    try {
        return await within((async () => {
            const gz = await new Response(new Blob([content]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
            const bucket = env.PRO_BUCKET;
            if (!bucket) throw new Error('no PRO_BUCKET binding');
            await bucket.put(key, gz, { customMetadata: { processor: processorVersion(league) } });
            return gz.byteLength;
        })(), 'write');
    } catch (e) {
        console.warn(`settled-final write failed for ${key}: ${e}`);
        return null;
    }
}

/** The leagues whose settled finals keep a processed payload in R2 (the football /process payload; basketball finals render from the Data API). */
export const PACK_LEAGUES = ['cfb', 'nfl'] as const satisfies readonly League[];
export type PackLeague = typeof PACK_LEAGUES[number];

export interface PackResult {
    /**
     * fresh: this processor already wrote the copy; built: processed now and kept; failed: see error (status: the
     * processor's). A dry run answers stale (another processor's copy) or missing instead of building.
     */
    state: 'fresh' | 'built' | 'failed' | 'stale' | 'missing';
    /** the processor version of the copy now in R2, when there is one */
    processor?: string;
    gzipBytes?: number;
    ms: number;
    status?: number;
    error?: string;
}

/**
 * Precompute (pages/admin/api/packs.ts): one settled final's R2 copy, built before a crawler's first visit makes the
 * processor do it on the page's clock. A copy this processor wrote (customMetadata.processor === processorVersion) is
 * kept unless `force`, which only rewrites R2 from the processor's answer at this version: the edge may still hold that
 * answer (requestProcessor's cacheKey; no purge reaches it), so `force` repairs a bad copy, not an ESPN correction. Any other copy is processed again and replaced in place, so a processor change marks every copy
 * stale and the builder rewrites them, newest season first, while pages keep serving the copy that is there
 * (retrieveProcessedGame reads whatever this generation holds). A CACHE_GENERATION bump stays the hard reset.
 * The caller must only ask for settled finals (the builder's manifest: completed, kicked off two days ago or more,
 * isSettledFinal's rule): a page that finds a copy renders it without asking ESPN (retrieveSettledGame), so the check
 * below, ESPN's own word, is what keeps a live game's payload out.
 */
// ponytail: a CFB /process is 9 s at p50 and 18 s at p95 in prod; past a minute the game is failed and retried next run
const PACK_PROCESS_TIMEOUT_MS = 60_000;
export async function buildSettledPack(league: PackLeague, gameId: string, force = false, dryRun = false): Promise<PackResult> {
    const t0 = Date.now();
    const key = settledKey(league, gameId);
    let processor: string | undefined;
    const bucket = env.PRO_BUCKET;
    // without the binding every copy would read as missing and the processor would run for a write that cannot land
    if (!bucket) return { state: 'failed', error: 'no PRO_BUCKET binding', ms: 0 };
    try {
        const head = await within(Promise.resolve(bucket.head(key)), 'head');
        processor = head?.customMetadata?.processor;
        if (head && !force && processor === processorVersion(league)) return { state: 'fresh', processor, gzipBytes: head.size, ms: Date.now() - t0 };
        // a status read (the builder's coverage check, the launch gate): what is there, and nothing processed
        if (dryRun) return { state: head ? 'stale' : 'missing', processor, gzipBytes: head?.size, ms: Date.now() - t0 };
    } catch (e) {
        // an unknown copy is not a missing one: building over it would be safe, but a stalled R2 would also fail the write
        return { state: 'failed', processor, error: `r2 head: ${e}`, ms: Date.now() - t0 };
    }
    try {
        // the page's own cache entry (same path, same key), keyed on processorVersion, so no stale answer. Held a year, as a
        // final's page holds it, but not at all with 'recent-final-copy' on: whether the game has settled is known only from
        // the answer, and an early one left there would be kept for good later. A bound per id: one stalled game fails alone.
        const content = await requestProcessor(`${league}/${gameId}/process`, recentFinalCopyOn() ? 0 : 60 * 60 * 24 * 365, '', PACK_PROCESS_TIMEOUT_MS, 1, false, settledEdgeKey(true));
        const game = decodeFootballGame(content, league, gameId);
        shapeProcessedGame(game, league); // kept only if it renders, as retrieveProcessedGame does
        // ESPN's word, by the page's own rule: a game still live, or final under two days, is never kept as settled
        if (!isSettledFinal(game.header?.competitions?.[0] ?? {})) {
            return { state: 'failed', processor, error: 'not a settled final (ESPN: not completed, or under two days)', ms: Date.now() - t0 };
        }
        if (game.airYardsSource === 'waiting') return { state: 'failed', processor, error: "waiting for the NFL's air yards", ms: Date.now() - t0 };
        const gzipBytes = await writeSettled(league, key, content);
        if (gzipBytes === null) return { state: 'failed', processor, error: 'r2 write failed', ms: Date.now() - t0 };
        return { state: 'built', processor: processorVersion(league), gzipBytes, ms: Date.now() - t0 };
    } catch (e: unknown) {
        return { state: 'failed', processor, status: e instanceof ProcessorError ? e.status : undefined, error: String(e && typeof e === "object" && "message" in e ? e.message ?? e : e).slice(0, 200), ms: Date.now() - t0 };
    }
}
