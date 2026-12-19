import { getSecret } from "astro:env/server";
import { env } from "cloudflare:workers"
import { safeCachePut } from "../utils/misc"
import { extractGameState, isRegression, mergeHighWater, pickFresher, type GameState } from "../utils/gameState"
import { apiHeaders, wrappedFetch } from "../utils/telemetry"
import { CACHE_TTL_MULTIPLIER, CURRENT_SEASON_CONFIG } from "../utils/config"
import { LEAGUES, isBasketball, type League } from "../utils/league"
import { BASKETBALL } from "../basketball/config"
import { trimScoreboardEvents } from "../nba/scoreboard"

export interface ESPNCoreScoreboardResponse {
    content: {
        sbData: ESPNScoreboardResponse & { day?: { date: string } }
        dateParams?: { date?: string }
    }
}

export interface ESPNScoreboardResponse {
    leagues: ESPNLeague[]
    groups: string[]
    events?: ESPNScheduleEvent[]
    week: { number: number }
}

export interface ESPNTeamScheduleResponse {
  timestamp: string
  status: string
  season: ESPNSeason
  team: ESPNTeam
  events: ESPNScheduleEvent[]
  requestedSeason: ESPNRequestedSeason
}

export interface ESPNRequestedSeason {
    year: number
    type: number
    name: string
    displayName: string
}

export interface ESPNScheduleResponse {
    content: ESPNScheduleContent
}

export interface ESPNScheduleContent {
    schedule: { [date: string]: { games: ESPNScheduleEvent[] } }
    league: string
    activeDate: string
    title: string
    description: string
    root: string
    edition: string
    pageTitle: string
    daysToShow: number
    canonical: string
    sport: string
    calendar: ESPNCalendar[]
    weekMap: { number: number }
    og_type: string
}

export interface ESPNLeague {
    id: string
    uid: string
    name: string
    abbreviation: string
    midsizeName: string
    slug: string
    season: ESPNSeason
    calendarType: string
    calendarIsWhitelist: boolean
    calendarStartDate: string
    calendarEndDate: string
    calendar: ESPNCalendar[]
}

export interface ESPNSeason {
    year: number
    startDate: string
    endDate: string
    displayName: string
    type: ESPNSeasonType
}

export interface ESPNSeasonType {
    id: string
    type: number
    name: string
    abbreviation: string
}

export interface ESPNCalendar {
    label: string
    value: string
    startDate: string
    endDate: string
    entries: ESPNScheduleEntry[]
}

export interface ESPNScheduleEntry {
    label: string
    alternateLabel: string
    detail: string
    value: string
    startDate: string
    endDate: string
}

export interface ESPNScheduleEvent {
    id: string
    uid: string
    date: string
    name: string
    shortName: string
    season: { year: number, type: number, slug: string }
    week: { number: number }
    competitions: ESPNCompetition[]
    status?: ESPNStatus
    timeValid?: boolean
}

export interface ESPNCompetition {
    id: string
    uid: string
    date: string
    attendance: number
    type: { id: string, abbreviation: string }
    timeValid: boolean
    dateValid: boolean
    neutralSite: boolean
    conferenceCompetition: boolean
    playByPlayAvailable: boolean
    recent: boolean
    competitors: ESPNCompetitor[]
    status: ESPNStatus
    broadcasts?: ESPNBroadcast[]
    format: { regulation: { periods: number } }
    startDate: string
    broadcast: string
    geoBroadcasts?: ESPNGeoBroadcast[]
    situation?: ESPNGameSituation
    notes: { type: string, headline: string }[]

    boxscoreAvailable?: boolean
    commentaryAvailable?: boolean
    liveAvailable?: boolean
    onWatchESPN?: boolean
    wallclockAvailable?: boolean
    boxscoreSource?: string
    playByPlaySource?: string
}

export interface ESPNGameSituation {
    downDistanceText?: string
    isRedZone?: boolean
    lastPlay?: {
        text?: string
        probability?: { awayWinPercentage: number, homeWinPercentage: number }
        end?: {
            team: { id: string }
        }
    }
}
export interface ESPNCompetitor {
    id: string
    uid: string
    type: string
    order: number
    homeAway: string
    winner: boolean
    team: ESPNTeam
    score: string
    statistics: any[]
    curatedRank?: { current?: number }
    records: ESPNRecord[]
    /** The summary header ships `record` (type/summary/displayValue); the scoreboard ships `records`. */
    record?: { type?: string, summary: string, displayValue?: string }[]

    possession?: boolean
    rank?: number
    leaders?: { name: string, abbreviation?: string, leaders: { displayValue: string, athlete?: { id?: string, displayName?: string, shortName?: string } }[] }[]
}

export interface ESPNTeam {
    id: string
    uid: string
    location: string
    name: string
    abbreviation: string
    displayName: string
    shortDisplayName: string
    color?: string
    alternateColor?: string
    isActive: boolean
    logo: string
    conferenceId: string
}

export interface ESPNRecord {
    name: string
    abbreviation?: string
    type: string
    summary: string
}

export interface ESPNStatus {
    clock: number
    displayClock: string
    period: number
    type: ESPNStatusType
}

export interface ESPNStatusType {
    id: string
    name: string
    state: string
    completed: boolean
    description: string
    detail: string
    shortDetail: string
}

export interface ESPNBroadcast {
    market: string
    media?: { shortName: string, logo?: string, darkLogo?: string}
    names: string[]
}

export interface ESPNGeoBroadcast {
    type: { id: string, shortName: string }
    market: { id: string, type: string }
    media: { shortName: string, logo?: string, darkLogo?: string }
    lang: string
    region: string
}

export interface ESPNPlayState {
    down: number
    distance: number
    yardLine: number
    yardsToEndzone: number
    team: { id: number }
    downDistanceText?: string
    shortDownDistanceText?: string
    possessionText?: string
}

export interface ESPNPlayTeamParticipant {
    team: { "$ref": string }
    id: string
    order: number
    type: string
    timeout?: boolean
}

export interface ESPNPlayScoringType {
  name: string
  displayName: string
  abbreviation: string
}

export interface ESPNPlayPointAfterAttempt {
  id: number
  text: string
  abbreviation: string
  value: number
}

export interface ESPNPlay {
    id: string
    type: ESPNPlayType
    clock: ESPNGameClock
    text?: string
    sequenceNumber: string
    awayScore: number
    homeScore: number
    period: { number: number }
    scoringPlay: boolean
    priority: boolean
    modified: string
    wallclock: string
    teamParticipants: ESPNPlayTeamParticipant[]
    isPenalty: boolean
    statYardage: number
    start: ESPNPlayState
    end?: ESPNPlayState
    isTurnover: boolean
    scoringType?: ESPNPlayScoringType
    pointAfterAttempt?: ESPNPlayPointAfterAttempt

    probability?: { awayWinPercentage: number, homeWinPercentage: number }
}

export interface ESPNPlayTeam {
    id: string
    name: string
    abbreviation: string
    displayName: string
    shortDisplayName: string
}

export interface ESPNWinProbability {
    homeWinPercentage: number
    tiePercentage: number
    playId: string
}

/** The summary header's season: the year and the numeric season type (1 pre, 2 regular, 3 post), not the scoreboard's ESPNSeason object. */
export interface ESPNGameHeaderSeason {
  year: number
  type: number
  current?: boolean
}

export interface ESPNGameHeader {
  id: string
  uid: string
  season: ESPNGameHeaderSeason
  timeValid: boolean
  competitions: ESPNCompetition[]
//   links: Link10[]
  week: number
  league: ESPNLeague
  gameNote: string
}

export interface ESPNGameClock {
    displayValue: string
    minutes?: number
    seconds?: number
}

export interface ESPNPlayType {
    id: number
    text: string
    abbreviation: string
}

export interface ESPNPlayByPlayResponse {
    gameId: number
    gamepackageJSON: {
        header: ESPNGameHeader
    }
}
export const ESPN_IN_PROGRESS_STATUS_NAMES = ["STATUS_IN_PROGRESS", "STATUS_END_PERIOD", "STATUS_HALFTIME", "STATUS_DELAYED"]
export const ESPN_INVALID_GAME_STATUS_NAMES = ["STATUS_ABANDONED", "STATUS_POSTPONED"]

//: ESPN throttles Cloudflare Worker egress, not us in general. Measured over the
//: same three hours on 2026-08-28: the Worker saw 29 failures in 280 pbp fetches
//: (10.4%, spiking to 46% in one 15-minute bucket) while python on the DO
//: droplet saw 0 in 230 -- same endpoint, same games. Every failure was a 403.
//: Fetching the identical URL from a non-Cloudflare IP succeeded 24/24
//: regardless of User-Agent, so this is not the UA and not the URL.
//:
//: Without a retry a single 403 throws, the caller nulls the game, and the page
//: renders "Game Not Found" for a game ESPN would happily serve on the next
//: attempt. Failures are probabilistic rather than a hard block -- most requests
//: in the same window succeed -- so a short retry recovers them.
const ESPN_RETRY_STATUSES = new Set([403, 429, 500, 502, 503, 504]);
const ESPN_RETRY_DELAYS_MS = [120, 400];
//: A stalled ESPN (or relay) connection used to hold the render open until the
//: Worker itself was killed. Each attempt now gives up after this long and
//: throws, as a dropped connection already did. A caller's own signal wins.
export const ESPN_TIMEOUT_MS = 10_000;
//: A timed-out ESPN fetch is a stalled connection, not a slow ESPN (Sentry GAMEONPAPER-4). In gop.upstream_log, all 620
//: ESPN timeouts in the 14 days to 2026-12-07 hit the 10 s cap, while from 11-29 each day's p99 of the fetches that
//: answered stayed under 3 s, and other fetches of the same kind kept answering around them (an outage would stop them
//: all). Whether a fresh connection to the same URL answers is unmeasured: the log has no URL. So a timed-out first
//: attempt gets one more, on a new connection and a shorter window: that attempt takes at most 15 s instead of failing at 10 s
//: (the status retries and the relay below keep their own 10 s windows, as before).
export const ESPN_STALL_RETRY_MS = 5_000;

async function requestESPN(url: string, init?: RequestInit): Promise<Response> {
    const options = (windowMs = ESPN_TIMEOUT_MS): RequestInit => ({
        ...init,
        signal: init?.signal ?? AbortSignal.timeout(windowMs), // fresh per attempt, so a retry gets its own window
        headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5.2 Safari/605.1.15"
        }
    });

    let resp: Response;
    try {
        resp = await wrappedFetch(url, options());
    } catch (e) {
        // a caller's own signal is its whole budget: never retried past it
        if (init?.signal || (e as Error)?.name !== 'TimeoutError') throw e;
        console.warn(`ESPN stalled ${ESPN_TIMEOUT_MS}ms for ${url}; retrying once`);
        resp = await wrappedFetch(url, options(ESPN_STALL_RETRY_MS), { retry: true });
    }
    for (const delay of ESPN_RETRY_DELAYS_MS) {
        if (!ESPN_RETRY_STATUSES.has(resp.status)) return resp;
        if (resp.status === 403) break; // an Akamai denial lasts minutes; retrying the same egress IP is pointless
        console.warn(`ESPN ${resp.status} for ${url}; retrying in ${delay}ms`);
        await new Promise((r) => setTimeout(r, delay));
        resp = await wrappedFetch(url, options());
    }
    if (resp.status === 403) {
        const relayed = await relayESPN(url, init?.signal);
        if (relayed) return relayed;
    }
    return resp;
}

//: Akamai denies Cloudflare Workers' shared egress IPs in 7-10 minute episodes
//: (2026-08-29: 24 scoreboard 403s in one hour, in runs of consecutive minutes)
//: while the same URL from the API host succeeds every time. On a 403 the fetch
//: is retried through the API host (python/espn_proxy.py). Null = relay
//: unavailable or refused (its own 400/401/503, which carry no X-Espn-Proxy); the caller keeps the original 403.
async function relayESPN(url: string, signal?: AbortSignal | null): Promise<Response | null> {
    const base = getSecret("PYTHON_HTTP_URL");
    const token = getSecret("PYTHON_HTTP_TOKEN");
    if (!base || !token) return null;
    // The relay carries a bearer token: never send it over cleartext to a
    // non-local host. http:// stays allowed for localhost so local dev works.
    try {
        const u = new URL(base);
        const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
        if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) {
            console.error(`ESPN relay refused: PYTHON_HTTP_URL must be https (got ${u.protocol}//${u.hostname})`);
            return null;
        }
    } catch {
        return null;
    }
    try {
        const resp = await wrappedFetch(`${base.replace(/\/$/, "")}/espn/proxy?url=${encodeURIComponent(url)}`, {
            headers: { "Authorization": `Bearer ${btoa(token)}`, ...apiHeaders(getSecret("GOP_ORIGIN_KEY")) },
            signal: signal ?? AbortSignal.timeout(ESPN_TIMEOUT_MS), // the caller's own budget covers the relay too
            // never follow a redirect carrying the bearer token to a host we
            // did not validate above. Workers fetch implements only "follow"
            // and "manual" ("error" throws a TypeError at the edge), so take
            // the manual response and refuse any 3xx explicitly.
            redirect: "manual",
        });
        if (resp.status >= 300 && resp.status < 400) {
            console.error(`ESPN relay refused: redirect (${resp.status}) from the API host`);
            return null;
        }
        if (resp.headers.get("X-Espn-Proxy") !== "1") {
            console.error(`ESPN relay failed for ${url}: HTTP ${resp.status} from the relay itself`);
            return null;
        }
        console.warn(`ESPN 403 for ${url}; relayed via API host -> ${resp.status}`);
        return resp;
    } catch (e: any) {
        console.error(`ESPN relay failed for ${url}: ${e}`);
        return null;
    }
}

export async function getRemoteGames(year: number, seasontype?: number, week?: number, group?: number, league: League = 'cfb'): Promise<ESPNScheduleEvent[]> {
    const cfg = LEAGUES[league];
    // a league with no conference grouping (nfl) never sends `group`
    let espnGroup = cfg.defaultGroup === null ? undefined : group;
    if (espnGroup && espnGroup < 0) {
        espnGroup = cfg.defaultGroup ?? undefined; // All FBS which we will filter
    }

    const baseParams: Record<string, any> = {
        xhr: 1,
        render: false,
        userab: 18
    };
    let query: URLSearchParams = new URLSearchParams(baseParams);
    if (year) {
        query.append("year", `${year}`);
    }
    if (week && week != 999) {
        query.append("week", `${week}`);
    }
    if (espnGroup) {
        query.append("group", `${espnGroup || 80}`);
    }
    if (seasontype) {
        query.append("seasontype", `${seasontype || 2}`);
    }
    const reqURL = `https://cdn.espn.com/core/${cfg.espnPath}/schedule?` + query.toString()
    console.info(`ESPN schedule query: ${reqURL}`)
    const resp = await requestESPN(reqURL);
    if (!resp.ok) {
        throw new Error(`Response status: ${resp.statusText}`);
    }

    const espnRaw = await resp.text();
    if (!espnRaw) {
        throw Error(`Data not available for ESPN's schedule endpoint.`)
    }

    if (typeof espnRaw == 'string' && espnRaw.toLocaleLowerCase().includes("<html>")) {
        throw Error("Data returned from ESPN was HTML file, not valid JSON.")
    }

    const espnContent: ESPNScheduleResponse = JSON.parse(espnRaw) as ESPNScheduleResponse;
    var result: any[] = [];
    const actualContent = espnContent?.content?.schedule || {};
    if (!actualContent) {
        throw Error(`Data not available for ESPN's schedule endpoint.`)
    }

    for (const [_, schedule] of Object.entries(actualContent)) {
        if (schedule && Object.keys(schedule).includes("games") && schedule.games) {
            result = result.concat(schedule.games)
        }
    }

    // the Top 25 (group -1) and CFP (week 999) sentinels are college-only shapes
    if (league === 'cfb' && group == -1) { // top 25
        result = result.filter((g: ESPNScheduleEvent) => {
            const home = g.competitions[0].competitors[0];
            const away = g.competitions[0].competitors[1];

            return ((home.curatedRank?.current ?? 99) < 26) || ((away.curatedRank?.current ?? 99) < 26)
        })
    } else if (league === 'cfb' && week === 999) { // CFP
        result = result.filter((g: ESPNScheduleEvent) => {
            const gameNote = g.competitions[0].notes.length > 0 ? g.competitions[0].notes[0].headline : ""
            return (
                gameNote.includes("CFP")
                || gameNote.includes("College Football Playoff")
            )
        })
    }
    return result;
}

export async function getCurrentScoreboard(cacheReadEnabled = true, cacheWriteEnabled = false, league: League = 'cfb'): Promise<ESPNScheduleEvent[]> {
    const cfg = LEAGUES[league];
    // for safety, this cache TTL should be longer than the refresh rate
    const cacheTTL = CURRENT_SEASON_CONFIG.scoreboardRefreshRate * CACHE_TTL_MULTIPLIER;
    try {
        if (cacheReadEnabled) { 
            const cachedContent = await env.ESPN_API_CACHE.get(cfg.scoreboardCacheKey, "json");
            if (cachedContent) {
                console.info(`ESPN API cache hit: scoreboard`)
                return (cachedContent as ESPNScheduleEvent[]);
            }
        }

        console.info(`ESPN API cache miss (cacheWriteEnabled: ${cacheWriteEnabled}): scoreboard`)
        // thanks to @pseudo-r on GitHub: https://github.com/pseudo-r/Public-ESPN-API#core-api-v3-enriched-schema
        const resp = await requestESPN(`https://cdn.espn.com/core/${cfg.espnPath}/scoreboard?${cfg.scoreboardQuery}xhr=1&${(new Date()).getTime()}`)

        if (!resp.ok) {
            // Serve the last scoreboard we know was good rather than an empty page.
            // The short-TTL "scoreboard" entry is gone within two refreshes; this
            // one lives a day, so a multi-minute ESPN denial shows a slightly old
            // scoreboard instead of none.
            const lastGood = await env.ESPN_API_CACHE.getWithMetadata(`${cfg.scoreboardCacheKey}:lastgood`, "json");
            if (lastGood?.value) {
                const ageS = Math.round((Date.now() - Number((lastGood.metadata as any)?.fetchedAt ?? 0)) / 1000);
                console.warn(`ESPN API: scoreboard ${resp.status}; serving last-good scoreboard from ${ageS}s ago`);
                return lastGood.value as ESPNScheduleEvent[];
            }
            throw new Error(`ESPN API: scoreboard request received ${resp.statusText}`)
        }
        let espnContent: ESPNCoreScoreboardResponse = await resp.json();
        const result = espnContent?.content.sbData.events || [];

        if (cacheWriteEnabled && result) {
            console.info(`ESPN API cache update: scoreboard`)
            await safeCachePut(env.ESPN_API_CACHE, cfg.scoreboardCacheKey, JSON.stringify(result), cacheTTL, { fetchedAt: Date.now() })
            if (result.length > 0) {
                await safeCachePut(env.ESPN_API_CACHE, `${cfg.scoreboardCacheKey}:lastgood`, JSON.stringify(result), 60 * 60 * 24, { fetchedAt: Date.now() })
            }
        }
        return result;
    } catch (e) {
        console.error(`ERROR while pulling latest scoreboard: ${e}`)
        throw e;
    }
}

/** `stale`: a live read served from the last-good copy after ESPN failed; `day` is that copy's day, not ESPN's current one. */
export interface ScoreboardDay { day: string; events: ESPNScheduleEvent[]; degraded: boolean; stale?: boolean }

const DATED_SCOREBOARD_TTL = 60 * 60 * 24;
const OLD_DAY_SCOREBOARD_TTL = 60 * 60 * 24 * 14;

/**
 * The cdn scoreboard for ESPN's current day (`espnDate === null`) or for one day (`YYYYMMDD`).
 * Caches under its OWN keys (`scoreboard-day:<league>`), never the `scoreboard:<league>` keys
 * getCurrentScoreboard stores an array under. Live: `{day, events}` for the refresh window plus a
 * day-long last-good copy. Dated: its own key, a day's TTL, never the live key, and an ESPN
 * failure is reported as `degraded` rather than cached. A dated day is held a day only when the
 * caller says it is `pastDay`; otherwise it gets the live TTL, and an empty day is never cached.
 * A KV read error is a cache miss. The live day comes from ESPN's body, never the server clock.
 */
export async function getScoreboardForDay(league: League, espnDate: string | null, opts: { pastDay?: boolean; oldDay?: boolean; group?: string } = {}): Promise<ScoreboardDay> {
    const cfg = LEAGUES[league];
    // a grouped board (college: ESPN cdn `group=`) caches under its own keys; the ungrouped key is unchanged
    const liveKey = `scoreboard-day:${league}${opts.group ? `:g${opts.group}` : ''}`;
    const key = espnDate ? `${liveKey}:${espnDate}` : liveKey;
    const isoDay = (d: string) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    const liveTTL = (isBasketball(league) ? BASKETBALL[league].scoreboardRefresh : CURRENT_SEASON_CONFIG.scoreboardRefreshRate) * CACHE_TTL_MULTIPLIER;
    const cached = await env.ESPN_API_CACHE.get(key, 'json').catch((e) => { console.warn(`ESPN API: KV read failed for ${key}: ${e}`); return null; }) as { day: string; events: ESPNScheduleEvent[] } | null;
    if (cached?.events) {
        console.info(`ESPN API cache hit: ${key}`);
        return { ...cached, degraded: false };
    }
    try {
        const url = `https://cdn.espn.com/core/${cfg.espnPath}/scoreboard?${cfg.scoreboardQuery}${opts.group ? `group=${opts.group}&` : ''}xhr=1&${espnDate ? `date=${espnDate}&` : ''}${Date.now()}`;
        const resp = await requestESPN(url);
        if (!resp.ok) throw new Error(`ESPN API: scoreboard request received ${resp.status}`);
        const body: ESPNCoreScoreboardResponse = await resp.json();
        const sb = body?.content?.sbData;
        // a grouped body carries no sbData.day, live or dated; its content.dateParams.date is ESPN's day (probe 2026-10-18)
        const espnDay = sb?.day?.date ?? (opts.group && /^\d{8}$/.test(body?.content?.dateParams?.date ?? '') ? isoDay(body!.content!.dateParams!.date!) : undefined);
        if (!espnDate && !espnDay) throw new Error('ESPN API: scoreboard response carried no day');
        // a real empty day is `events: []` (measured: 2025-07-15, 2025-02-14); anything else is a bad body
        if (!Array.isArray(sb?.events)) throw new Error('ESPN API: scoreboard response carried no events list');
        const day = espnDate ? isoDay(espnDate) : espnDay!;
        const events = opts.group ? trimScoreboardEvents(sb!.events!) : sb!.events!;
        const value = JSON.stringify({ day, events });
        if (espnDate) {
            if (events.length > 0) await safeCachePut(env.ESPN_API_CACHE, key, value, opts.pastDay ? (opts.oldDay ? OLD_DAY_SCOREBOARD_TTL : DATED_SCOREBOARD_TTL) : liveTTL, { fetchedAt: Date.now() });
        } else {
            await safeCachePut(env.ESPN_API_CACHE, key, value, liveTTL, { fetchedAt: Date.now() });
            if (events.length > 0) await safeCachePut(env.ESPN_API_CACHE, `${liveKey}:lastgood`, value, DATED_SCOREBOARD_TTL, { fetchedAt: Date.now() });
        }
        return { day, events, degraded: false };
    } catch (e) {
        console.error(`ERROR while pulling the ${league} scoreboard for ${espnDate ?? 'today'}: ${e}`);
        if (!espnDate) {
            const lastGood = await env.ESPN_API_CACHE.getWithMetadata(`${liveKey}:lastgood`, 'json').catch(() => null);
            const v = lastGood?.value as { day: string; events: ESPNScheduleEvent[] } | null;
            if (v?.events) {
                console.warn(`ESPN API: serving last-good ${league} scoreboard from ${v.day}`);
                return { ...v, degraded: false, stale: true };
            }
            return { day: new Date().toISOString().slice(0, 10), events: [], degraded: true };
        }
        return { day: isoDay(espnDate), events: [], degraded: true };
    }
}

export async function retrieveGamePage(gameId: string | number, league: League = 'cfb'): Promise<ESPNPlayByPlayResponse> {
    const req = await requestESPN(`https://cdn.espn.com/core/${LEAGUES[league].espnPath}/playbyplay?gameId=${gameId}&xhr=1&render=false&userab=18`);
    const contentRaw = await req.text();
    // ESPN answers an unknown game id with a 302 to an HTML scoreboard (or a 404): that is "no such game",
    // tagged so the guard does not report it as a failed fetch
    const notFound = req.status === 404 || (req.ok && (req.redirected || contentRaw.trimStart().startsWith('<')));
    if (notFound) throw Object.assign(new Error(`ESPN has no game_id ${gameId} (status ${req.status})`), { notFound: true });
    if (!req.ok) {
        throw new Error(`ESPN Fetch of game_id ${gameId} failed, received status: ${req.statusText} and content ${contentRaw}`)
    }
    const res: ESPNPlayByPlayResponse = JSON.parse(contentRaw);
    return res
}

export type GuardedGamePage = {
    page: ESPNPlayByPlayResponse | null
    /** true when even the retry was older than what we have already served */
    regressed: boolean;
    reason: string | null;
    /** true when the cdn fetch itself failed (any non-2xx or network error), whether or not KV had a copy */
    fetchFailed?: boolean;
};

const GAME_STATE_TTL = 60 * 60 * 24;   // a day covers any game plus overtime

/**
 * retrieveGamePage, but refusing to be walked backwards.
 *
 * ESPN intermittently serves an older payload than it served moments earlier
 * (docs/game-state-fixtures.md). Rendering one shows the score counting down,
 * drives vanishing, or a pregame page over a game already under way. We keep a
 * per-game high-water mark of the monotonic signals in KV; if a response comes
 * back behind it we fetch once more and keep whichever is further along.
 *
 * Fail-open throughout: any KV problem degrades to today's behaviour rather
 * than costing anyone a page.
 */
export async function retrieveGamePageGuarded(gameId: string | number, league: League = 'cfb'): Promise<GuardedGamePage> {
    // cfb keeps its historical bare keys; other leagues are namespaced so an id
    // can never read another league's high-water mark
    const ns = league === 'cfb' ? '' : `${league}:`;
    const key = `gamestate:${ns}${gameId}`;
    const gameContentKey = `gamecontent:${ns}${gameId}`;

    let page: ESPNPlayByPlayResponse | null = null;
    let fetchFailed = false;
    try {
        page = await retrieveGamePage(gameId, league);
    } catch (e: any) {
        fetchFailed = e?.notFound !== true;
        console.error(`game-content guard: fetch failed for ${gameId}: ${e}, ${e.stack}`);
    }

    // if we can't pull the page for any reason, check if we have a cached version in KV:
    if (!page) {
        try {
            console.error(`game-content guard: pulling cached content from KV for ${gameId}`);
            page = await env.ESPN_API_CACHE.get(gameContentKey, "json") as ESPNPlayByPlayResponse;
            return { page: page, regressed: false, reason: "pulled cached content due to ESPN fetch error", fetchFailed };
        } catch (e: any) {
            // if this cache request fails, just return a bad result.
            console.error(`game-content guard: KV read failed for ${gameId}: ${e}, ${e.stack}`);
            return { page: null, regressed: false, reason: null, fetchFailed };
        }
    }

    // if the page exists, then check its freshness
    let highWater: GameState | null = null;
    try {
        highWater = await env.ESPN_API_CACHE.get(key, "json") as GameState | null;
    } catch (e: any) {
        console.error(`game-state guard: KV read failed for ${gameId}: ${e}, ${e.stack}`);
        return { page, regressed: false, reason: null };
    }

    let best = { state: extractGameState(page), payload: page };
    let verdict = isRegression(best.state, highWater);

    if (verdict.regressed) {
        console.warn(`game-state guard: stale payload for ${gameId} (${verdict.reason}); refetching`);
        try {
            const retryPage = await retrieveGamePage(gameId, league);
            best = pickFresher(best, { state: extractGameState(retryPage), payload: retryPage });
            verdict = isRegression(best.state, highWater);
        } catch (e: any) {
            console.error(`game-state guard: refetch failed for ${gameId}: ${e}, ${e.stack}`);
        }
    }

    // Only write when the mark actually moves: KV allows one write per second
    // per key, and a live game is read far more often than it advances.
    const merged = mergeHighWater(highWater, best.state);
    if (merged && (!highWater || (merged.period ?? 0) > (highWater.period ?? 0)
                   || (merged.plays ?? 0) > (highWater.plays ?? 0) || merged.completed !== highWater.completed)) {
        await safeCachePut(env.ESPN_API_CACHE, key, JSON.stringify(merged), GAME_STATE_TTL);
        await safeCachePut(env.ESPN_API_CACHE, gameContentKey, JSON.stringify(page), GAME_STATE_TTL);
    }

    return { page: best.payload, regressed: verdict.regressed, reason: verdict.reason };
}

export interface ESPNTeamRequestPayload {
    endpoint?: string
    teamId: string | number
    season?: string | number
    seasonType?: string | number | null
    league?: League
}

async function retrieveTeamEndpoint(payload: ESPNTeamRequestPayload): Promise<any> {
    const endpoint = payload.endpoint ? payload.endpoint : ""
    const seasonType = payload.seasonType != null ? `/types/${payload.seasonType}` : ""
    const seasonStr = payload.season != null ? `/seasons/${payload.season}` : ""
    const url = `https://sports.core.api.espn.com/v2/sports/football/leagues/${LEAGUES[payload.league ?? 'cfb'].espnCoreLeague}${seasonStr}${seasonType}/teams/${payload.teamId}/${endpoint}?lang=en&region=us`
    const req =  await requestESPN(url);
    const res = await req.json()
    return res
}

export async function retrieveTeamInformation(teamId: string | number, league: League = 'cfb'): Promise<ESPNTeam> {
    return await retrieveTeamEndpoint({ teamId, league })
}

export interface ESPNTeamEndpointResponse<T> {
  count: number
  pageIndex: number
  pageSize: number
  pageCount: number
  items: T[]
}

export async function retrieveTeamSeasonRecord(season: string | number, teamId: string | number, league: League = 'cfb'): Promise<ESPNRecord[]> {
    const records: ESPNTeamEndpointResponse<ESPNRecord> = await retrieveTeamEndpoint({ endpoint: "records", season, teamId, league })
    return records.items
}


export interface ESPNRankEntry {
    current: number
    previous: number
    points?: number
    firstPlaceVotes?: number
    trend?: string
    recordSummary?: string
    team: {
        id: string
        abbreviation?: string
        location?: string
        nickname?: string
        logo?: string
        color?: string
    }
}

export interface ESPNRanking {
    id: string
    name: string
    shortName?: string
    /** 'ap', 'usa' (coaches), 'cfp' (the playoff committee), ... */
    type?: string
    season?: { year?: number }
    headline?: string
    date?: string
    occurrence?: { displayValue?: string }
    ranks: ESPNRankEntry[]
    others?: ESPNRankEntry[]
}

export interface ESPNRankingsResponse {
    latestSeason?: { year?: number }
    latestWeek?: number
    rankings: ESPNRanking[]
}

// Current poll rankings (AP / Coaches / CFP when in season). Same retry +
// API-host relay path as every ESPN call.
export async function retrieveRankings(): Promise<ESPNRankingsResponse | null> {
    const url = "https://site.api.espn.com/apis/site/v2/sports/football/college-football/rankings";
    try {
        const resp = await requestESPN(url);
        if (!resp.ok) {
            console.warn(`ESPN rankings ${resp.status}`);
            return null;
        }
        return await resp.json() as ESPNRankingsResponse;
    } catch (e: any) {
        console.error(`ESPN rankings fetch failed: ${e}`);
        return null;
    }
}

export interface ESPNStandingsEntry {
    team?: {
        id?: string
        location?: string
        displayName?: string
        shortDisplayName?: string
        abbreviation?: string
        logos?: { href: string }[]
    }
    stats?: { name?: string; displayValue?: string; type?: string }[]
}

export interface ESPNConferenceStandings {
    id?: string
    name?: string
    shortName?: string
    abbreviation?: string
    /** A conference with divisions (every NFL one; the CFB Sun Belt) nests them here and carries no entries itself. */
    children?: ESPNConferenceStandings[]
    standings?: { entries?: ESPNStandingsEntry[], season?: number }
}

// One group's standings by ESPN group id; null on any failure so a single
// conference outage never costs the standings page. A conference without
// divisions returns entries on the group itself; one with divisions (the NFL,
// the CFB Sun Belt) returns them as `children`.
export async function retrieveConferenceStandings(groupId: string | number, league: League = 'cfb'): Promise<ESPNConferenceStandings | null> {
    const url = `https://site.api.espn.com/apis/v2/sports/football/${LEAGUES[league].espnPath}/standings?group=${groupId}`;
    try {
        const resp = await requestESPN(url);
        if (!resp.ok) {
            console.warn(`ESPN standings ${resp.status} for group ${groupId}`);
            return null;
        }
        return await resp.json() as ESPNConferenceStandings;
    } catch (e: any) {
        console.error(`ESPN standings fetch failed for group ${groupId}: ${e}`);
        return null;
    }
}

export interface ESPNSummaryWeather {
    temperature?: number
    highTemperature?: number
    lowTemperature?: number
    conditionId?: string
    gust?: number
    precipitation?: number
}

export interface ESPNSummaryVenue {
    id?: string
    fullName?: string
    address?: { city?: string; state?: string; country?: string }
    grass?: boolean
}

export interface ESPNPickcenterLine {
    provider?: { name?: string }
    details?: string
    overUnder?: number
    spread?: number
}

export interface ESPNSummaryLeaderEntry {
    displayValue?: string
    athlete?: {
        id?: string
        displayName?: string
        shortName?: string
        jersey?: string
        position?: { abbreviation?: string }
        headshot?: { href?: string }
    }
}

export interface ESPNSummaryLeaderCategory {
    name?: string
    displayName?: string
    leaders?: ESPNSummaryLeaderEntry[]
}

export interface ESPNSummaryTeamLeaders {
    team?: { id?: string; abbreviation?: string; displayName?: string }
    leaders?: ESPNSummaryLeaderCategory[]
}

export interface ESPNLastFiveEvent {
    id?: string
    week?: number
    atVs?: string
    gameDate?: string
    score?: string
    gameResult?: string
    opponent?: { id?: string; abbreviation?: string; displayName?: string }
}

export interface ESPNSummaryLastFive {
    team?: { id?: string }
    events?: ESPNLastFiveEvent[]
}

export interface ESPNGameSummary {
    gameInfo?: {
        venue?: ESPNSummaryVenue
        weather?: ESPNSummaryWeather
        attendance?: number
        /** the crew, once ESPN has it (basketball; ids null on the summary) */
        officials?: { fullName?: string; displayName?: string; id?: string | number | null; order?: number; position?: { name?: string } }[]
    }
    /** each team's current injury report (not the game day's: a final's summary carries today's) */
    injuries?: { team?: { id?: string }; injuries?: { status?: string; athlete?: { id?: string; displayName?: string }; details?: { type?: string; side?: string; detail?: string; returnDate?: string } }[] }[]
    pickcenter?: ESPNPickcenterLine[]
    leaders?: ESPNSummaryTeamLeaders[]
    lastFiveGames?: ESPNSummaryLastFive[]
}

// The cdn playbyplay payload carries only `header`; game context (venue,
// weather, betting line, season leaders, recent form) lives on the site.api
// summary endpoint. Same retry + API-host relay path as every ESPN call.
export async function retrieveGameSummary(gameId: string | number, league: League = 'cfb', signal?: AbortSignal): Promise<ESPNGameSummary | null> {
    const url = `https://site.api.espn.com/apis/site/v2/sports/${LEAGUES[league].sport}/${LEAGUES[league].espnPath}/summary?event=${gameId}`;
    try {
        const resp = await requestESPN(url, signal ? { signal } : undefined);
        if (!resp.ok) {
            console.warn(`ESPN summary ${resp.status} for game ${gameId}`);
            return null;
        }
        return await resp.json() as ESPNGameSummary;
    } catch (e: any) {
        console.error(`ESPN summary fetch failed for game ${gameId}: ${e}`);
        return null;
    }
}

export const EMPTY_ESPN_COMPETITION: ESPNCompetition = {
    id: "0",
    uid: "",
    timeValid: false,
    dateValid: false,
    conferenceCompetition: false,
    playByPlayAvailable: false,
    neutralSite: false,
    recent: false,
    attendance: 0,
    geoBroadcasts: [],
    broadcasts: [],
    competitors: [
        { id: "0", team: {id: "0", location: "HOME", uid: "", displayName: "HOME", name: "HOME", abbreviation: "HOME", isActive: false, shortDisplayName: "HOME", logo: "", conferenceId: "80"}, score: "0", uid: "", order: 0, homeAway: "home", winner: false, type: "Unknown", statistics: [], records: []},
        { id: "1", team: {id: "1", location: "AWAY", uid: "", displayName: "AWAY", name: "AWAY", abbreviation: "AWAY", isActive: false, shortDisplayName: "AWAY", logo: "", conferenceId: "80"}, score: "0", uid: "", order: 1, homeAway: "home", winner: false, type: "Unknown", statistics: [], records: []},
    ],
    status: {
        type: {
            id: "0",
            name: "Unknown",
            state: "Unknown",
            shortDetail: "Unk",
            detail: "Unknown",
            description: "Unknown",
            completed: true
        },
        clock: 0,
        displayClock: "0:00",
        period: 0
    },
    type: {
        id: "0",
        abbreviation: "UNK"
    },
    date: new Date().toISOString(),
    startDate: new Date().toISOString(),
    format: {
        regulation: { periods: 4 }
    },
    broadcast: "Unknown",
    notes: []
}