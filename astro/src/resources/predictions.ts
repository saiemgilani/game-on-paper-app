// The model prediction tracker ('prediction-tracker'): storage and the snapshot job. One SESSION KV key per game,
// the record in its metadata, so one list() call returns a season:
//
//   pred:v1:<league>:<season>:<game id>   metadata = utils/predictions.ts PredictionRecord
//
// The cron (worker.ts, every 30 minutes) reads the league's current scoreboard: a scheduled game whose start is still
// ahead gets the pregame page's projection and the line ESPN lists (written again only when either changes), and a
// recorded game that is final gets its score. A game that has started and has no record is skipped for good: no backfill.

import { basketballSeasonCheck } from './basketballSeasonCheck';
import { env } from 'cloudflare:workers';
import { getCurrentScoreboard, getScoreboardForDay, type ESPNScheduleEvent } from './espn';
import { RATED_PRIOR_TTL } from './pregameProjection';
import { retrieveBodyFrom, retrieveRowsFrom, retrieveTeamSummaries } from './sdv';
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, leagueSource, type BasketballLeague } from '../utils/league';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveConferenceRows } from './nbaShots';
import { isFeatureEnabled } from '../utils/features';
import {
    buildPrediction, canSettlePrediction, collegeFinalQuery, reviewCollegeFinals, type CollegeReview, epaProjector, finalScore, FIRST_TRACKED_SEASON, isFootballTracker, predictionKey, predictionPrefix, mergePrediction, priorProjector,
    hasCurrentPredictionLine, summaryYearFor, trackedSeasons, type FootballTracker, type PredictionLeague, type PredictionRecord, type PriorRow, type Projector,
} from '../utils/predictions';

const kv = (): KVNamespace => (env as any).SESSION;
/** retrieveTeamSummaries' page size (`limit`) for a whole season. */
const TEAM_SUMMARIES_PAGE = 150;
/** One season's rated_priors rows: MBB 6,318 in 2025-26, the most of the four leagues (resources/bballScheduleContext.ts). */
const PRIORS_LIMIT = '8000';

/** Every record of a league-season, read from key metadata (paged). */
export async function listPredictions(league: PredictionLeague, season: number): Promise<PredictionRecord[]> {
    const out: PredictionRecord[] = [];
    let cursor: string | undefined;
    do {
        const page: any = await kv().list({ prefix: predictionPrefix(league, season), cursor });
        for (const k of page.keys ?? []) if (k.metadata && (k.metadata as PredictionRecord).v === 1) out.push(k.metadata as PredictionRecord);
        cursor = page.list_complete === false ? page.cursor : undefined;
    } while (cursor);
    return out;
}

// At most one writer per game in this isolate. A contending poll can retry on
// its next run. KV has no conditional write across Worker isolates.
const writing = new Set<string>();
async function updatePrediction(candidate: PredictionRecord, expected: PredictionRecord | undefined,
    decide: (latest: PredictionRecord | null) => PredictionRecord | null): Promise<boolean> {
    const { league, season, gameId } = candidate;
    const key = predictionKey(league, season, gameId);
    if (writing.has(key)) return false;
    writing.add(key);
    try {
        const { value, metadata } = await kv().getWithMetadata(key);
        const latest = metadata as PredictionRecord | null;
        // An entry appeared or disappeared since listing, or its value lacks
        // metadata. Do not recreate or overwrite it from a stale snapshot.
        if (!!latest !== !!expected || (latest === null) !== (value === null)) return false;
        if (latest && (latest.v !== 1 || latest.final || latest.league !== league
            || latest.season !== season || latest.gameId !== gameId
            || !expected || latest.at < expected.at || !hasCurrentPredictionLine(expected, latest))) return false;
        const next = decide(latest);
        if (!next) return false;
        await kv().put(key, JSON.stringify(next), { metadata: next });
        return true;
    } finally {
        writing.delete(key);
    }
}

/** team id -> net_adj_epa for one summary season, the column the pregame page's projection reads (routes/scoreboard.ts's
 * slate sort reads it too). A null or empty value is no number (the page shows no projection then), never a 0. */
export async function netAdjEpaBySeason(league: FootballTracker, season: number): Promise<Map<string, number>> {
    const m = new Map<string, number>();
    for (const r of await summaryRows(league, season)) m.set(r.id, r.net);
    return m;
}

/** The NFL's: also the games behind each rating (`valid_games`), and only the season's own rows, as PreGamePage.astro. */
export async function nflRatingsBySeason(season: number): Promise<Map<string, { net: number; games: number | null }>> {
    const m = new Map<string, { net: number; games: number | null }>();
    for (const r of await summaryRows('nfl', season)) if (r.season === season) m.set(r.id, { net: r.net, games: r.games });
    return m;
}

async function summaryRows(league: FootballTracker, season: number): Promise<{ id: string; net: number; season: number; games: number | null }[]> {
    const nfl = league === 'nfl';
    const rows = await retrieveTeamSummaries({ season, league, maxLookback: season, columns: ['net_adj_epa'], ...(nfl ? { withGames: true } : {}) });
    // the bulk read is one 150-row page (resources/sdv.ts retrieveTeamSummaries); a full page may be cut short, and a
    // team past it would get no projection without a word
    if ((rows?.length ?? 0) >= TEAM_SUMMARIES_PAGE) {
        console.warn(`prediction snapshot ${league} ${season}: team_summaries returned ${rows.length} rows, the page limit; teams past it get no projection`);
    }
    const num = (raw: unknown) => (raw === null || raw === undefined || raw === '' ? NaN : Number(raw));
    return (rows ?? []).flatMap((r) => {
        const v = num((r as any).net_adj_epa), g = num((r as any).valid_games);
        return r.team_id == null || !Number.isFinite(v) ? []
            : [{ id: String(r.team_id), net: v, season: Number((r as any).season), games: Number.isFinite(g) ? g : null }];
    });
}

// Preserve source ordering, but never use response order to resolve two
// priors or scoreboard events claiming the same game. Retry on the next poll.
function uniqueGames<T>(rows: T[], key: (row: T) => string): Map<string, T> {
    const games = new Map<string, T>();
    const duplicates = new Set<string>();
    for (const row of rows) {
        const id = key(row);
        if (games.has(id)) duplicates.add(id);
        games.set(id, row);
    }
    for (const id of duplicates) games.delete(id);
    return games;
}

/** game id -> its rated_priors row as the pregame card reads it: the pros' rated prior, college's own columns
 * (resources/pregameProjection.ts servedPrior). One season-wide read, held as long as the card's; the card reads the
 * game's row under its own key, so the two can sit a nightly rebuild apart for up to that hold. */
async function priorsBySeason(league: BasketballLeague, season: number): Promise<Map<string, PriorRow>> {
    const pro = PRO_LEAGUES.includes(league);
    const [margin, prob] = pro ? ['wp_prior_exp_home_margin', 'wp_prior_home_prob'] : ['exp_home_margin', 'rated_home_prob'];
    // College opponents can switch on a neutral court. Verify both participants,
    // even when the home side still matches the pregame card.
    const teams = pro ? 'home_team_id' : 'home_team_id,away_team_id';
    const rows = await retrieveRowsFrom<Record<string, number | string | null>>(BASKETBALL[league].gamesSource, 'rated_priors',
        { season: String(season), select: `game_id,${teams},${margin},${prob}`, limit: PRIORS_LIMIT }, RATED_PRIOR_TTL, true);
    if (rows.length >= Number(PRIORS_LIMIT)) console.warn(`prediction snapshot ${league} ${season}: rated_priors returned ${rows.length} rows, the limit; games past it get no projection`);
    const num = (raw: unknown) => typeof raw === 'number' ? raw
        : typeof raw === 'string' && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()) ? Number(raw) : null;
    const priors = new Map<string, PriorRow>();
    for (const [id, r] of uniqueGames(rows, r => String(r.game_id))) {
        priors.set(id, { home: String(r.home_team_id), away: pro ? null : String(r.away_team_id),
            margin: num(r[margin]), pHome: num(r[prob]) });
    }
    return priors;
}

/** ISO day -> the ESPN date of the day before it (YYYYMMDD) */
const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');

/** Basketball's board options: college with every D-I team (the scoreboard's `all` group), the pros' one board a day. */
const dayOpts = (league: Exclude<PredictionLeague, FootballTracker>) => {
    const group = BASKETBALL[league].scoreboardGroups?.all;
    return group ? { group } : {};
};

/**
 * One pass over the league's scoreboard; returns how many projections it recorded and how many games it settled.
 * `clock` is the wall clock (worker.ts passes nothing), read when each projection is built (its `at`) and again just
 * before it is written: a kickoff that passed while the run was reading is no projection. The scoreboard may be a
 * cached or last-good copy, so a game's ESPN state alone is never trusted: its scheduled start must be ahead too.
 */
export async function runPredictionSnapshot(league: PredictionLeague, clock: () => number = Date.now): Promise<{ recorded: number; settled: number }> {
    // Football: the current scoreboard (the week). Basketball: ESPN's current day.
    const football = isFootballTracker(league);
    const today = football ? null : await getScoreboardForDay(league, null, dayOpts(league));
    if (today?.degraded) throw new Error(`the ${league} scoreboard is unavailable`);
    const events = today ? today.events : await getCurrentScoreboard(true, false, league);
    const seasons = new Set(events.map((e) => Number(e.season?.year)).filter(Number.isInteger));
    // basketball: the current season too, so a day with no games still finds yesterday's late ones to settle
    if (!football) seasons.add(trackedSeasons(league, clock())[0]);
    const existing = new Map<string, PredictionRecord>();
    for (const s of seasons) for (const r of await listPredictions(league, s)) existing.set(r.gameId, r);
    // Basketball settles from the day before as well, so a late game that ends after ESPN's day turns over still gets
    // its final; read only while a recorded game off today's board is waiting for one (most runs need no extra read).
    // Not `pastDay`: that holds the board a day, and a copy read while a late game was still on would never show its
    // final. shortcut: a scoreboard page that asks for this day with pastDay first holds it a day all the same; such a
    // game stays pending (the page says "No result" after two days). Settle from the game's own page if that shows up.
    let settleOnly: ESPNScheduleEvent[] = [];
    if (today) {
        const onToday = new Set(events.map((e) => String(e.id)));
        const now = clock();
        const waiting = [...existing.values()].some((r) => !r.final && !onToday.has(r.gameId) && now - Date.parse(r.kickoff) < 2 * 86_400_000);
        if (waiting) settleOnly = (await getScoreboardForDay(league, dayBefore(today.day), dayOpts(league as Exclude<PredictionLeague, FootballTracker>))).events
            .filter((e) => !onToday.has(String(e.id)));
    }
    const all = [...events, ...settleOnly];

    let recorded = 0, settled = 0;
    const projectors = new Map<number, Projector>();
    const projectorFor = async (season: number): Promise<Projector> => {
        if (isFootballTracker(league)) {
            const basis = summaryYearFor(season);
            // the NFL page projects only from the game's own season (PreGamePage.astro nflGamesPlayed)
            if (league === 'nfl' && basis !== season) return () => null;
            const ratings = league === 'nfl' ? await nflRatingsBySeason(basis) : await netAdjEpaBySeason(league, basis);
            // retrieveTeamSummaries answers a failed read with no rows: say so in the cron's log rather than record nothing quietly
            if (ratings.size === 0) console.warn(`prediction snapshot: no ${league} team summaries for ${basis}`);
            return epaProjector(league, ratings);
        }
        const rows = await priorsBySeason(league, season);
        // no rows for a season with games ahead is an outage or an unbuilt season, not "no number": say so in the cron's log
        if (rows.size === 0) console.warn(`prediction snapshot: no ${league} rated_priors for ${season}`);
        return priorProjector(rows, league);
    };
    const settleOnlyIds = new Set(settleOnly.map((e) => String(e.id)));
    for (const [id, e] of uniqueGames(all, e => String(e.id))) {
        const prior = existing.get(id);
        const final = finalScore(e, league);
        if (final) {
            // A game with no record stays unrecorded. A recorded one is settled against the FINAL event's start, not
            // the one stored with the projection: a stale scoreboard can have shown a later kickoff, and a projection
            // made after the real start must read as leaked (isLeakFree false: counted as excluded, never scored).
            // A changed home designation can invert the winner. Keep the original forecast
            // pending until the final identifies its original sides, including on neutral courts.
            if (prior && !prior.final && prior.league === league && canSettlePrediction(prior, e)) {
                const k = Date.parse(e.date ?? e.competitions?.[0]?.date ?? '');
                const saved = await updatePrediction(prior, prior, latest => {
                    if (!latest || !canSettlePrediction(latest, e)) return null;
                    const kickoff = Number.isFinite(k) ? new Date(k).toISOString() : latest.kickoff;
                    return { ...latest, kickoff, ...(kickoff !== latest.kickoff ? { recordedKickoff: latest.kickoff } : {}),
                        final: { ...final, at: clock() } };
                });
                if (saved) settled++;
            }
            continue;
        }
        if (settleOnlyIds.has(String(e.id))) continue;
        const season = Number(e.season?.year);
        const status: any = e.competitions?.[0]?.status ?? e.status;
        if (!Number.isInteger(season) || status?.type?.state !== 'pre') continue;
        // basketball: a season before the league's first tracked one (a WNBA preseason board, say) is never recorded
        if (!football && season < FIRST_TRACKED_SEASON[league]) continue;
        if (!projectors.has(season)) projectors.set(season, await projectorFor(season));
        const built = buildPrediction(e, league, projectors.get(season)!, clock());
        if (!built || prior?.final) continue;
        // An unchanged listing needs no extra KV read. Recompute the update
        // from current metadata so a newer quote cannot be lost.
        if (prior && !mergePrediction(prior, built)) continue;
        const saved = await updatePrediction(built, prior, latest => {
            if (clock() >= Date.parse(built.kickoff)) return null;
            if (!latest) return built;
            if (Math.max(latest.at, latest.line?.at ?? 0) > built.at) return null;
            return mergePrediction(latest, built);
        });
        if (saved) recorded++;
    }
    return { recorded, settled };
}

/** A league's page read: the season asked for, its records, or the canonical URL to redirect a non-canonical one to. */
export async function readTrackerPage(url: URL, league: PredictionLeague, path: string): Promise<{ redirect: string } | { season: number; records: PredictionRecord[]; review?: CollegeReview }> {
    // One spelling per page: the cache key keeps the raw query, so any season but a listed one written canonically (one
    // value, no padding, decimals, spaces or hex: String(Number(s)) === s) redirects, rather than costing a cache miss
    // and a KV list() per spelling.
    const seasons = url.searchParams.getAll('season');
    const offered = trackedSeasons(league);
    const canonical = seasons.length === 1 && String(Number(seasons[0])) === seasons[0] && offered.includes(Number(seasons[0]));
    if (seasons.length > 0 && !canonical) return { redirect: path };
    const season = canonical ? Number(seasons[0]) : offered[0];
    // a failed KV list throws here, before the page sets its cache: the error page is never cached
    const records = await listPredictions(league, season);
    if ((league !== 'mbb' && league !== 'wbb') || !records.some(r => r.final)) return { season, records };
    // Never regrade a stored forecast or publish a disputed score. The page
    // can still show the projections if the independent season read fails.
    const schedule = await retrieveBodyFrom<{ data: Record<string, unknown>[] }>(BASKETBALL[league].gamesSource,
        'schedule', collegeFinalQuery(season), 600, NBA_READ_TIMEOUT_MS).catch(() => null);
    return { season, ...reviewCollegeFinals(records, league, season, schedule) };
}

/** Each college team's conference that season, ESPN id -> name, for the tracker's Games filter; null when the read failed (the page then has no such filter). */
export async function readTrackerConferences(league: 'cfb' | 'mbb' | 'wbb', season: number, records: readonly PredictionRecord[]): Promise<ReadonlyMap<string, string> | null> {
    if (!records.length) return new Map();
    try {
        if (league === 'cfb') {
            const rows = await retrieveRowsFrom<{ team_id: number | string; conference: string | null }>(leagueSource('cfb'), 'team_summaries',
                { season: String(season), select: 'team_id,conference', limit: '500' }, 24 * 60 * 60, true, NBA_READ_TIMEOUT_MS);
            return new Map(rows.flatMap((r) => (r.conference ? [[String(r.team_id), r.conference] as const] : [])));
        }
        const { teams, groups } = await retrieveConferenceRows(season, league, NBA_READ_TIMEOUT_MS);
        const names = new Map(groups.map((g) => [String(g.group_id), g.short_name]));
        return new Map(teams.flatMap((t) => { const name = names.get(String(t.conference_id)); return name ? [[String(t.team_id), name] as const] : []; }));
    } catch (e) {
        console.error(`ERROR while reading the ${season} ${league} conferences for the prediction tracker: ${e}`);
        return null;
    }
}

/** One season's game_lines rows, at most one a game. */
const SEASON_LINES_LIMIT = '8000';

/**
 * The market spreads behind the tracker's log by date ('bball-prediction-log'): game id -> the home spread, the close or else
 * the open. Undefined with the flag off (no read) or no scored game; null when the read failed.
 */
export async function readTrackerSpreads(locals: App.Locals, league: BasketballLeague, season: number, records: readonly PredictionRecord[]): Promise<ReadonlyMap<string, number> | null | undefined> {
    if (!isFeatureEnabled('bball-prediction-log', locals) || !records.some((r) => r.final)) return undefined;
    try {
        const rows = await retrieveRowsFrom<{ game_id: number | string; spread_home_open: number | null; spread_home_close: number | null }>(BASKETBALL[league].gamesSource, 'game_lines',
            { season: String(season), select: 'game_id,season,spread_home_open,spread_home_close', limit: SEASON_LINES_LIMIT }, 6 * 60 * 60, true, NBA_READ_TIMEOUT_MS,
            basketballSeasonCheck(season, Number(SEASON_LINES_LIMIT), 'game_lines'));
        return new Map(rows.flatMap((r) => {
            const spread = r.spread_home_close ?? r.spread_home_open;
            return spread == null ? [] : [[String(r.game_id), Number(spread)] as const];
        }));
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} lines for the prediction log: ${e}`);
        return null;
    }
}
