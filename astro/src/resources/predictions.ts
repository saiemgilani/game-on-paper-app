// The model prediction tracker ('prediction-tracker'): storage and the snapshot job. One SESSION KV key per game,
// the record in its metadata, so one list() call returns a season:
//
//   pred:v1:<league>:<season>:<game id>   metadata = utils/predictions.ts PredictionRecord
//
// The cron (worker.ts, every 30 minutes) reads the league's current scoreboard: a scheduled game whose start is still
// ahead gets the pregame page's projection (written again only when it changes), and a recorded game that is final
// gets its score. A game that has started and has no record is skipped for good: no backfill.

import { env } from 'cloudflare:workers';
import { getCurrentScoreboard } from './espn';
import { retrieveTeamSummaries } from './sdv';
import {
    buildPrediction, finalScore, isLeakFree, predictionKey, predictionPrefix, sameProjection, summaryYearFor,
    type PredictionLeague, type PredictionRecord,
} from '../utils/predictions';

const kv = (): KVNamespace => (env as any).SESSION;
/** retrieveTeamSummaries' page size (`limit`) for a whole season. */
const TEAM_SUMMARIES_PAGE = 150;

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

async function put(r: PredictionRecord): Promise<void> {
    await kv().put(predictionKey(r.league, r.season, r.gameId), JSON.stringify(r), { metadata: r });
}

/** team id -> net_adj_epa for one summary season, the column the pregame page's projection reads. A null or empty
 * value is no number (the page shows no projection then), never a 0. */
export async function netAdjEpaBySeason(league: PredictionLeague, season: number): Promise<Map<string, number>> {
    const rows = await retrieveTeamSummaries({ season, league, maxLookback: season, columns: ['net_adj_epa'] });
    // the bulk read is one 150-row page (resources/sdv.ts retrieveTeamSummaries); a full page may be cut short, and a
    // team past it would get no projection without a word
    if ((rows?.length ?? 0) >= TEAM_SUMMARIES_PAGE) {
        console.warn(`prediction snapshot ${league} ${season}: team_summaries returned ${rows.length} rows, the page limit; teams past it get no projection`);
    }
    const m = new Map<string, number>();
    for (const r of rows ?? []) {
        const raw = (r as any).net_adj_epa;
        const v = raw === null || raw === undefined || raw === '' ? NaN : Number(raw);
        if (r.team_id != null && Number.isFinite(v)) m.set(String(r.team_id), v);
    }
    return m;
}

/**
 * One pass over the league's scoreboard; returns how many projections it recorded and how many games it settled.
 * `clock` is the wall clock (worker.ts passes nothing), read when each projection is built (its `at`) and again just
 * before it is written: a kickoff that passed while the run was reading is no projection. The scoreboard may be a
 * cached or last-good copy, so a game's ESPN state alone is never trusted: its scheduled start must be ahead too.
 */
export async function runPredictionSnapshot(league: PredictionLeague, clock: () => number = Date.now): Promise<{ recorded: number; settled: number }> {
    const events = await getCurrentScoreboard(true, false, league);
    const seasons = [...new Set(events.map((e) => Number(e.season?.year)).filter(Number.isInteger))];
    const existing = new Map<string, PredictionRecord>();
    for (const s of seasons) for (const r of await listPredictions(league, s)) existing.set(r.gameId, r);

    let recorded = 0, settled = 0;
    const numbers = new Map<number, Map<string, number>>();
    for (const e of events) {
        const prior = existing.get(String(e.id));
        const final = finalScore(e);
        if (final) {
            // A game with no record stays unrecorded. A recorded one is settled against the FINAL event's start, not
            // the one stored with the projection: a stale scoreboard can have shown a later kickoff, and a projection
            // made after the real start must read as leaked (isLeakFree false: counted as excluded, never scored).
            if (prior && !prior.final) {
                const k = Date.parse(e.date ?? e.competitions?.[0]?.date ?? '');
                const kickoff = Number.isFinite(k) ? new Date(k).toISOString() : prior.kickoff;
                await put({ ...prior, kickoff, ...(kickoff !== prior.kickoff ? { recordedKickoff: prior.kickoff } : {}), final: { ...final, at: clock() } });
                settled++;
            }
            continue;
        }
        const season = Number(e.season?.year);
        const status: any = e.competitions?.[0]?.status ?? e.status;
        if (!Number.isInteger(season) || status?.type?.state !== 'pre') continue;
        const basis = summaryYearFor(season);
        if (!numbers.has(basis)) numbers.set(basis, await netAdjEpaBySeason(league, basis));
        const next = buildPrediction(e, league, numbers.get(basis)!, clock());
        if (!next || (prior && (prior.final || sameProjection(prior, next)))) continue;
        if (clock() >= Date.parse(next.kickoff)) continue;
        // a run that overlapped this one may have settled the game since the list was read: never replace a final
        const fresh = (await kv().getWithMetadata(predictionKey(league, next.season, next.gameId))).metadata as PredictionRecord | null;
        if (fresh?.final) continue;
        await put(next);
        recorded++;
    }
    return { recorded, settled };
}
