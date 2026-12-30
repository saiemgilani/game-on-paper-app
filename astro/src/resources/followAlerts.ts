/**
 * Alerts for followed teams and players ('follow-alerts', ACC-2026-0612): the account's record in the SESSION KV
 * (plus:alerts:<email>, listed in resources/plus.ts) and the hourly pass on the Worker's own bindings. The rules are
 * utils/followAlerts.ts; worker.ts runs the pass only while followSendingOn holds.
 */
import { retrieveRowsFrom, retrievePlayerGames } from './sdv';
import { retrieveCfbRatingsByWeek, retrieveNflRatingsByWeek } from './rankings';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { BASKETBALL } from '../basketball/config';
import { teamHrefFromEspn } from '../nba/links';
import { easternDate, latestSnapshot, shiftDate } from '../utils/gameInfo';
import {
    ALERT_LEAGUES, ALERT_STATE_KEY, ALERTS_PREFIX, alertsKey, eventKey, highEvent, highStats, MAX_REPORT_GAP_DAYS, parseAlerts, ratingEvents,
    injurySnapshot, runFollowAlerts, seasonHighs, statusEvents, withoutDevice,
    type AlertDoc, type AlertEvents, type AlertLeague, type AlertRun, type AlertState, type Follow, type InjuryRow, type RankRow,
} from '../utils/followAlerts';
import { getMany, inChunks, listKeys } from '../utils/kvList';
import { leagueSource, LEAGUES, type BasketballLeague } from '../utils/league';
import { activeStoredEntitlement, hasPlus } from '../utils/pro';
import { keysMatchCached, pushKeys, vapidAuthorization, vapidSubject } from '../utils/webPush';
import { env as workerEnv } from 'cloudflare:workers';

const session = (env: unknown = workerEnv): KVNamespace => (env as { SESSION: KVNamespace }).SESSION;

export const readAlerts = async (email: string, env?: unknown): Promise<AlertDoc> => parseAlerts(await session(env).get(alertsKey(email), 'json'));
/** Stores the record, or deletes the key once it holds nothing. */
export async function writeAlerts(email: string, doc: AlertDoc, env?: unknown): Promise<void> {
    if (doc.follows.length || doc.devices.length) await session(env).put(alertsKey(email), JSON.stringify(doc));
    else await session(env).delete(alertsKey(email));
}

// ---- the pass ----

const TTL = 60 * 60;
/** Accounts one pass reads, and players it looks at for a season high; the rest of the players wait their turn. */
const MAX_ACCOUNTS = 5000;
const HIGHS_A_PASS = 40;
/** Four NFL snapshots are under 12,000 rows; a read that fills its limit is a cut-off list, never compared. */
const INJURY_LIMIT = 20_000;
const PLAYER_LIMIT = 1500;
const GAME_LIMIT = 200;

const isBasketball = (lg: AlertLeague): lg is BasketballLeague => lg !== 'cfb' && lg !== 'nfl';
const gamesSource = (lg: AlertLeague) => (isBasketball(lg) ? BASKETBALL[lg].gamesSource : leagueSource(lg));
const currentSeason = (lg: AlertLeague) => LEAGUES[lg].seasons.at(-1)!;

async function readAll<T>(lg: AlertLeague, source: ReturnType<typeof gamesSource>, table: string, query: Record<string, string>, limit: number): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(source, table, { ...query, limit: String(limit) }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (rows.length >= limit) throw new Error(`${lg} ${table} filled its ${limit}-row limit`);
    return rows;
}

/** The newest injury report against the last one seen. The first look, or one after a long gap, only records the day. */
async function statusPass(lg: AlertLeague, state: AlertState, today: string): Promise<AlertEvents> {
    const seen = state.reports[lg];
    const rows = await readAll<InjuryRow>(lg, gamesSource(lg), 'espn_injuries', {
        as_of_date__gte: shiftDate(today, -MAX_REPORT_GAP_DAYS), as_of_date__lte: today,
        select: 'as_of_date,athlete_id,athlete_display_name,team_id,status,detail_type',
    }, INJURY_LIMIT);
    const latest = latestSnapshot(rows);
    if (!latest || latest > today || (seen && latest <= seen)) return {};
    const before = rows.filter((r) => r.as_of_date === seen);
    const after = rows.filter((r) => r.as_of_date === latest);
    if (!before.length) {
        if (injurySnapshot(after)) state.reports[lg] = latest;
        return {};
    }
    // ESPN's athlete id to the player page's: the same id in the NFL, the league's own in the pros' basketball
    let page = (id: string): string | null => id;
    if (lg === 'nba' || lg === 'wnba') {
        const col = `${lg}_player_id`;
        const ids = await readAll<Record<string, unknown>>(lg, gamesSource(lg), 'player_crosswalk', { season: String(currentSeason(lg)), select: `espn_athlete_id,${col}` }, PLAYER_LIMIT);
        // A traded player can have several rows. Repeated links are fine, disputed ones cannot target a player.
        const map = new Map<string, string | null>();
        for (const row of ids) {
            const espn = String(row.espn_athlete_id ?? '').trim(), player = String(row[col] ?? '').trim();
            if (!/^[1-9]\d*$/.test(espn) || !/^[1-9]\d*$/.test(player)) continue;
            map.set(espn, map.has(espn) && map.get(espn) !== player ? null : player);
        }
        page = (id) => map.get(id) ?? null;
    }
    const events = statusEvents(lg, before, after, page);
    if (events === null) return {};
    state.reports[lg] = latest;
    return events;
}

async function ratingPass(lg: 'cfb' | 'nfl', state: AlertState): Promise<AlertEvents> {
    const season = currentSeason(lg);
    const rows: RankRow[] = lg === 'cfb'
        ? (await retrieveCfbRatingsByWeek(season)).map((r) => ({ team_id: r.team_id, week: Number(r.through_week), net_rank: r.net_rank }))
        : (await retrieveNflRatingsByWeek(season)).map((r) => ({ team_id: r.team_id, week: Number(r.as_of_week), net_rank: r.net_rank }));
    if (!rows.length) return {};
    const at = season * 100 + Math.max(...rows.map((r) => r.week)), seen = state.weeks[lg];
    if (seen !== undefined && at <= seen) return {};
    state.weeks[lg] = at;
    return seen === undefined ? {} : ratingEvents(lg, rows);
}

/** One player's box rows this season, from the source the player page is keyed by. */
async function boxRows(lg: AlertLeague, id: string, season: number): Promise<Record<string, unknown>[]> {
    if (!isBasketball(lg)) return retrievePlayerGames(id, season, lg);
    const pro = lg === 'nba' || lg === 'wnba';
    return readAll(lg, pro ? leagueSource(lg) : gamesSource(lg), 'player_box', {
        season: String(season), [pro ? 'person_id' : 'athlete_id']: id,
        select: `game_id,${highStats(lg).map((s) => s.columns[pro ? 0 : s.columns.length - 1]).join(',')}`,
    }, GAME_LIMIT);
}

async function highPass(state: AlertState, follows: Follow[], report: (what: string, e: unknown) => void): Promise<AlertEvents> {
    const wanted = new Map(follows.filter((f) => f.kind === 'player' && f.on.includes('high')).map((f) => [`${f.league}:${f.id}`, f]));
    // no longer followed: the bests go
    for (const key of Object.keys(state.highs)) if (!wanted.has(key)) delete state.highs[key];
    const keys = [...wanted.keys()].toSorted(), from = keys.findIndex((k) => k > (state.highAt ?? ''));
    const turn = from < 0 ? keys : [...keys.slice(from), ...keys.slice(0, from)];
    const batch = turn.slice(0, HIGHS_A_PASS), out: AlertEvents = {};
    await inChunks(batch, async (key) => {
        const f = wanted.get(key)!, season = currentSeason(f.league);
        try {
            const now = seasonHighs(f.league, season, await boxRows(f.league, f.id, season)), was = state.highs[key];
            const said = highEvent(f.league, was, now);
            if (said) out[eventKey(f.league, 'player', f.id, 'high')] = said;
            // a read with fewer games than the last is a table being rebuilt: keep what was seen
            if (!was || was.season !== now.season || now.games >= was.games) state.highs[key] = now;
        } catch (e) { report(`${f.league} season high`, e); }
    }, 8);
    if (batch.length) state.highAt = batch.at(-1);
    return out;
}

/** Everything the follows ask about that changed. A failed read costs its own alerts for an hour, never the others'. */
export async function detectEvents(state: AlertState, follows: Follow[], now: number, report = (what: string, e: unknown) => console.error(`follow alerts, ${what}: ${e}`)): Promise<AlertEvents> {
    const today = easternDate(new Date(now).toISOString())!;
    const passes = ALERT_LEAGUES.flatMap((lg) => {
        const wants = (t: string) => follows.some((f) => f.league === lg && (f.on as string[]).includes(t));
        return [
            ...(wants('status') ? [[`${lg} injury report`, () => statusPass(lg, state, today)] as const] : []),
            ...((lg === 'cfb' || lg === 'nfl') && wants('rating') ? [[`${lg} ratings`, () => ratingPass(lg, state)] as const] : []),
        ];
    });
    const found = await Promise.all(passes.map(([what, run]) => run().catch((e): AlertEvents => { report(what, e); return {}; })));
    return Object.assign({}, ...found, await highPass(state, follows, report));
}

/** Every account with a record whose Plus is live now. */
async function subscribers(env: unknown): Promise<{ email: string; doc: AlertDoc }[]> {
    const kv = session(env);
    const emails = (await listKeys(kv, ALERTS_PREFIX, MAX_ACCOUNTS)).map((k) => k.name.slice(ALERTS_PREFIX.length));
    if (emails.length === MAX_ACCOUNTS) console.error(`follow alerts: only the first ${MAX_ACCOUNTS} accounts are read; raise the limit`);
    const [docs, ents] = await Promise.all([getMany(kv, emails.map(alertsKey)), getMany(kv, emails.map((e) => `pro:ent:${e}`))]);
    return emails.filter((e) => hasPlus(activeStoredEntitlement(ents.get(`pro:ent:${e}`) ?? null)))
        .map((email) => ({ email, doc: parseAlerts(docs.get(alertsKey(email))) }));
}

export async function runFollowCron(env: Env, now = Date.now()): Promise<AlertRun> {
    const e = env as unknown as { ESPN_API_CACHE: KVNamespace; VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string };
    const keys = pushKeys(e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY);
    // a mismatched pair is refused by every push service: say so instead of spending the changes on it
    if (!keys || !(await keysMatchCached(keys))) throw new Error('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not one key pair');
    const auth = new Map<string, Promise<string>>();
    return runFollowAlerts({
        state: {
            read: () => e.ESPN_API_CACHE.get(ALERT_STATE_KEY, 'json'),
            write: (state) => e.ESPN_API_CACHE.put(ALERT_STATE_KEY, JSON.stringify(state)),
        },
        now,
        subscribers: () => subscribers(env),
        detect: (state, follows) => detectEvents(state, follows, now),
        teamPath: (lg, id) => (isBasketball(lg) ? teamHrefFromEspn({ id }, lg) : null),
        auth: (endpoint) => {
            const origin = new URL(endpoint).origin;
            if (!auth.has(origin)) auth.set(origin, vapidAuthorization(endpoint, keys, vapidSubject(e.VAPID_SUBJECT), Math.floor(now / 1000)));
            return auth.get(origin)!;
        },
        post: (endpoint, init) => fetch(endpoint, { ...init, signal: AbortSignal.timeout(10_000) }),
        // read again: the reader may have changed the record since the pass began
        dropDevice: async (email, endpoint) => writeAlerts(email, withoutDevice(await readAlerts(email, env), endpoint), env),
    });
}
