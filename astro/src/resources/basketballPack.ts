/**
 * 'bball-packs' (ACC-2026-0458): a settled basketball final's own copy in R2, the basketball half of football's kept finals
 * (python.ts settledKey). A page that finds one renders it with one read, asking neither the Data API's seven game tables,
 * ESPN nor the processor. scripts/build_packs.py builds them in bulk through /admin/api/packs, and a page that had to do
 * the reads keeps what it read.
 *
 * A copy holds what the page is built from, not the built game, so a change to the adapters shows on the next render:
 *  - 'data_api': the game tables' rows and the game_excitement row, for an ingested final that passes the sanity gate;
 *  - 'processor': the processor's payload, for a final the Data API does not have, or whose rows fail the gate.
 *
 * Its key carries no football CACHE_GENERATION: a bump there re-keys football's copies and must not drop these. What a
 * copy was built from is in its metadata instead:
 *  - `columns`: the columns the reads asked for. A copy read with other columns is not used: a page asking for a new one
 *    would draw it blank.
 *  - `stamp`: when each table it read last ingested. The nightly moves every table's stamp, and almost never an old game's
 *    rows, so a moved stamp alone does not retire a copy: a page drawn from it is held only until the copy is a week old,
 *    and then the next visit builds it again in the background. So a rebuilt season reaches every page within about a week
 *    with nobody doing anything; `packs-backfill` with `stale` over that season, then the purge, shows it at once.
 *  - `processor`: the processor version, for a processor copy. Another version builds it again, and so does an ingest once
 *    the copy is a day old, since the tables may have the game by then.
 */
import { env } from 'cloudflare:workers';
import { BASKETBALL } from '../basketball/config';
import type { BasketballLeague } from '../utils/league';
import { isSettledFinal } from '../utils/settledGame';
import { drawsGei, fromDataApi, fromProcessor, isTrue, sanityGate, type DataApiGameRows, type NbaGame, type NbaProcessorPayload } from './nbaGame';
import { gameColumns, retrieveGameExcitement, retrieveNbaGameRows, retrieveNbaProcessedGame } from './nbaGames';
import { ProcessorError, processorVersion, R2_FIRST_WAIT_MS, within, type PackResult } from './python';
import { ingestStamp } from './sdv';

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
const YEAR = 52 * 7 * DAY;
/** How old a copy whose tables have ingested since may get before a visit builds it again. */
const RECHECK = 7 * DAY;
const TABLES = ['schedule', 'pbp', 'team_box', 'player_box', 'play_wp', 'game_team_rates', 'game_player_rates', 'game_excitement'];

export type FinalCopy =
    | { kind: 'data_api'; rows: DataApiGameRows; excitement: Record<string, unknown>[] }
    | { kind: 'processor'; payload: NbaProcessorPayload };

export interface KeptFinal {
    game: NbaGame;
    /** seconds the page may be held */
    hold: number;
    /** the copy is due to be built again (buildBasketballPack) */
    due: boolean;
    /** when the copy was written, in ms */
    written: number;
}

export const basketballPackKey = (league: BasketballLeague, id: string): string => `processed/bball/${league}/${id}.json.gz`;

const columnIds = new Map<BasketballLeague, Promise<string>>();
/** A short name for the columns a copy was read with (R2 metadata is 2 KB at most, less than the column lists). */
function columnsId(league: BasketballLeague): Promise<string> {
    let id = columnIds.get(league);
    if (!id) {
        id = crypto.subtle.digest('SHA-256', new TextEncoder().encode(gameColumns(league)))
            .then((d) => [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join(''));
        columnIds.set(league, id);
    }
    return id;
}

/**
 * When the tables a copy is read from last ingested, or undefined when /v1/meta cannot say (or no bucket is bound, so nothing
 * is kept). Never rejects. Ask before the reads: an ingest that lands between them then marks the copy older than it is,
 * never newer.
 */
export async function basketballStamp(league: BasketballLeague): Promise<string | undefined> {
    if (!env.PRO_BUCKET) return undefined;
    const { schema } = BASKETBALL[league].gamesSource;
    const stamps = await Promise.all(TABLES.map((t) => ingestStamp(schema, t))).catch(() => []);
    return stamps.length && stamps.every(Boolean) ? stamps.join('|') : undefined;
}

/**
 * The kept copy of a settled final, read before anything else is asked, or null: no copy, a slow or failed R2, one read with
 * other columns, or one that no longer passes the gate or shapes. `withGei`: 'bball-gei' is on for this viewer.
 */
export async function retrieveKeptFinal(id: string, league: BasketballLeague, stamp: Promise<string | undefined>, withGei: boolean): Promise<KeptFinal | null> {
    const bucket = env.PRO_BUCKET;
    if (!bucket) return null;
    const key = basketballPackKey(league, id);
    try {
        const [found, columns] = await Promise.all([within((async () => {
            const obj = await bucket.get(key);
            return obj ? { obj, text: await new Response(obj.body.pipeThrough(new DecompressionStream('gzip'))).text() } : null;
        })(), 'kept basketball final', R2_FIRST_WAIT_MS), columnsId(league)]);
        const meta = found?.obj.customMetadata;
        if (!found || meta?.columns !== columns) return null;
        const copy = JSON.parse(found.text) as FinalCopy;
        const written = found.obj.uploaded.getTime();
        const age = (Date.now() - written) / 1000;
        // a Data API outage is when a copy is worth most: the page does not wait it out for the stamp
        const now = await within(stamp, 'ingest stamp').catch(() => undefined);
        if (copy.kind === 'processor') {
            const game = fromProcessor(copy.payload, league);
            // the Data API may have ingested the game since: asked again a day on, as few finals need this copy
            const due = meta.processor !== processorVersion(league) || (meta.stamp !== now && age >= DAY);
            return { game, written, due: due && now !== undefined, hold: due || now === undefined ? HOUR : DAY };
        }
        const bad = sanityGate(copy.rows, league);
        if (bad) throw new Error(bad);
        const game = fromDataApi(withGei ? { ...copy.rows, game_excitement: copy.excitement } : copy.rows, league);
        const noGei = withGei && !drawsGei(game.excitement); // no row it draws from yet: an hour, as the page's own read holds it
        const moved = meta.stamp !== now;
        const due = age >= RECHECK && (moved || noGei);
        return { game, written, due: due && now !== undefined, hold: due || noGei || now === undefined ? HOUR : moved ? Math.max(HOUR, Math.round(RECHECK - age)) : YEAR };
    } catch (e) {
        console.warn(`${key} unusable, reading the game as without it: ${e}`);
        return null;
    }
}

/**
 * Keep a copy read from `since` on; its gzipped size, or null when another write finished after that, whose copy stays. Never
 * puts a processor copy over a Data API one a page can draw from: a game whose rows stop passing the gate mid-rebuild keeps
 * it. Throws: the page's background work logs it, the builder reports it.
 */
export async function keepFinal(league: BasketballLeague, id: string, copy: FinalCopy, stamp: string, since: number): Promise<number | null> {
    const bucket = env.PRO_BUCKET;
    if (!bucket) throw new Error('no PRO_BUCKET binding');
    const key = basketballPackKey(league, id);
    const columns = await columnsId(league);
    const there = await within(bucket.head(key), 'r2 head');
    if (there && there.uploaded.getTime() > since) return null;
    if (there?.customMetadata?.columns === columns && there.customMetadata.kind === 'data_api' && copy.kind === 'processor') throw new Error("the Data API's rows no longer pass the gate; the kept copy stays");
    const gz = await new Response(new Blob([JSON.stringify(copy)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    // conditional on what the head saw: a write that landed since is as new as this one, and wins
    const put = await within(bucket.put(key, gz, {
        customMetadata: { kind: copy.kind, columns, stamp, processor: processorVersion(league) },
        onlyIf: there ? { etagMatches: there.etag } : { etagDoesNotMatch: '*' },
    }), 'r2 write');
    return put ? gz.byteLength : null;
}

/** The game as the page's steps 1 and 3 read it, for a copy: the Data API's rows, else the processor's payload. */
async function readFinal(league: BasketballLeague, id: string): Promise<FinalCopy> {
    const rows = await retrieveNbaGameRows(id, league, false); // a failed read fails the build: an outage is not "not ingested"
    const row = rows.schedule[0];
    const settled = (date: unknown, completed: boolean) => {
        if (!isSettledFinal({ date: String(date ?? ''), status: { type: { completed } } })) throw new Error('not a settled final (not completed, or under two days)');
    };
    if (row && isTrue(row.status_type_completed) && !sanityGate(rows, league)) {
        settled(row.date, true);
        fromDataApi(rows, league); // kept only if it shapes
        const excitement = await retrieveGameExcitement(id, league, false);
        if (!excitement) throw new Error('game_excitement read failed');
        return { kind: 'data_api', rows, excitement };
    }
    // the edge holds the answer a minute: whether the game has settled is known only from it
    const payload = await retrieveNbaProcessedGame(id, 60, league);
    const comp = payload.header?.competitions?.[0];
    settled(comp?.date, payload.status?.completed === true && comp?.status?.type?.completed === true);
    fromProcessor(payload, league);
    return { kind: 'processor', payload };
}

/**
 * One settled final's copy, for the bulk builder (football's buildSettledPack; the answer is the same shape). A copy read with
 * today's columns, whose tables have not ingested since, is fresh unless `force`; a dry run reads the state alone. One another
 * write replaced while this read is fresh too: that copy is the newer. `seen`: when the copy a page found due was written. A
 * fresh one written after it is what that page wanted built, by a visit it overlapped, so `force` does not build it again.
 */
export async function buildBasketballPack(league: BasketballLeague, id: string, force = false, dryRun = false, seen?: number): Promise<PackResult> {
    const t0 = Date.now();
    const done = (r: Omit<PackResult, 'ms'>): PackResult => ({ ...r, ms: Date.now() - t0 });
    const bucket = env.PRO_BUCKET;
    if (!bucket) return done({ state: 'failed', error: 'no PRO_BUCKET binding' });
    const stamp = await basketballStamp(league);
    if (!stamp) return done({ state: 'failed', error: 'no ingest stamp: /v1/meta did not answer for every table' });
    let kept: Record<string, string> | undefined;
    try {
        const head = await within(bucket.head(basketballPackKey(league, id)), 'r2 head');
        kept = head?.customMetadata;
        const fresh = kept?.columns === await columnsId(league) && kept?.stamp === stamp
            && (kept.kind !== 'processor' || kept.processor === processorVersion(league));
        const rebuilt = seen !== undefined && head !== null && head.uploaded.getTime() > seen;
        if (head && fresh && (!force || rebuilt)) return done({ state: 'fresh', processor: kept?.processor, gzipBytes: head.size });
        if (dryRun) return done({ state: head ? 'stale' : 'missing', processor: kept?.processor, gzipBytes: head?.size });
    } catch (e) {
        return done({ state: 'failed', error: `r2 head: ${e}` });
    }
    try {
        const copy = await readFinal(league, id);
        const gzipBytes = await keepFinal(league, id, copy, stamp, t0);
        return done({ state: gzipBytes === null ? 'fresh' : 'built', processor: processorVersion(league), gzipBytes: gzipBytes ?? undefined });
    } catch (e) {
        return done({ state: 'failed', processor: kept?.processor, status: e instanceof ProcessorError ? e.status : undefined, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) });
    }
}
