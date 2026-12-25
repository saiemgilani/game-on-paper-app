import { isDeepStrictEqual } from 'node:util';
import {
    isLeakFree, isFootballTracker, latestPredictionSeason, predictionKey, scorePredictions,
} from '../../src/utils/predictionScores.ts';
import { reviewFinal, sameTeams } from './settlement-review.mjs';
import { footballSeason } from '../../src/utils/season.ts';
import {
    LAST_KNOWN_SEASON, MBB_LAST_KNOWN_SEASON, WBB_LAST_KNOWN_SEASON, WNBA_LAST_KNOWN_SEASON,
} from '../../src/nba/seasonRange.ts';

const basketball = {
    nba: LAST_KNOWN_SEASON, wnba: WNBA_LAST_KNOWN_SEASON, mbb: MBB_LAST_KNOWN_SEASON, wbb: WBB_LAST_KNOWN_SEASON,
};

export function trackedSeason(league, now, builtAt) {
    const latest = isFootballTracker(league) ? footballSeason(builtAt) : basketball[league];
    return latestPredictionSeason(league, now.getTime(), latest);
}

// Only consume metadata from this exact prediction prefix. A malformed page is
// unknown, never a zero-sized sample. Don't include identifiers in errors or output.
function validate(keys, league, season) {
    if (!Array.isArray(keys)) throw new Error('Invalid list');
    const seen = new Set();
    const timestamp = value => Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime());
    const points = value => Number.isSafeInteger(value) && value >= 0;
    return keys.map(key => {
        const r = key?.metadata;
        if (r?.v !== 1 || r.league !== league || r.season !== season || ![1, 2, 3].includes(r.seasonType)
            || typeof r.gameId !== 'string' || !/^[1-9]\d*$/.test(r.gameId)
            || key.name !== predictionKey(league, season, r.gameId) || seen.has(r.gameId)
            || typeof r.kickoff !== 'string' || !Number.isFinite(Date.parse(r.kickoff)) || !timestamp(r.at)
            || !Number.isFinite(r.margin) || !Number.isFinite(r.pHome) || r.pHome < 0 || r.pHome > 1
            || (r.final !== undefined && (!points(r.final?.home) || !points(r.final?.away)
                || !timestamp(r.final.at)))) {
            throw new Error('Invalid or duplicate prediction');
        }
        seen.add(r.gameId);
        return r;
    });
}

// A margin pick can disagree with the probability favorite. Keep such picks
// distinct from ties and even projections, without changing tracker scoring.
export function calibrationSummary(score) {
    const bins = score.calibration.filter(bin => bin.n > 0);
    const n = bins.reduce((sum, bin) => sum + bin.n, 0);
    const gap = bins.reduce((sum, bin) => sum + bin.n * Math.abs(bin.observed - bin.predicted), 0);
    return {
        decisions: score.decided, noDecision: score.scored - score.decided,
        binned: n, unbinned: score.decided - n, weightedAbsoluteGap: n ? gap / n : null,
        bins: bins.map(({ label, n, predicted, observed }) => {
            // Wilson 95% interval for the observed win rate of favorites.
            const z = 1.959963984540054;
            const denom = 1 + z * z / n;
            const center = (observed + z * z / (2 * n)) / denom;
            const half = z * Math.sqrt(observed * (1 - observed) / n + z * z / (4 * n * n)) / denom;
            return { label, n, predicted, observed,
                interval: [Math.max(0, center - half), Math.min(1, center + half)] };
        }),
    };
}

// Advisory review sizes only. Neither a passed grade nor a launch decision.
// Use settled, leak-free games in the named phase, never the tracker total.
export function predictionReview(league, regular, postseason, anomalies) {
    const football = league === 'cfb' || league === 'nfl';
    function phase(score, minimum) {
        const shortfall = Math.max(0, minimum - score.scored);
        const bins = calibrationSummary(score);
        const state = anomalies || score.excluded || bins.unbinned ? 'investigate' : shortfall ? 'collect' : 'review';
        return { state, minimum, shortfall, ...bins };
    }
    return { regular: phase(regular, football ? 100 : 250), postseason: phase(postseason, 20) };
}

const scheduleLimit = 10_000;
// The metadata endpoint can lag behind a separately cached schedule.
// Accept only a canonical HTTP date on the actual schedule response.
export async function readSchedule(get, league, season) {
    const page = await get(finalSchedulePath(league, season));
    const stamp = page.lastModified;
    const time = typeof stamp === 'string' ? Date.parse(stamp) : NaN;
    const ingestedAt = time > 0 && time <= Date.now() && new Date(time).toUTCString() === stamp
        ? new Date(time).toISOString() : null;
    return { ...page, ingestedAt };
}

export function finalSchedulePath(league, season) {
    const football = isFootballTracker(league);
    const fields = football ? 'game_id,season_type_id,completed,status,home_points,away_points'
        : 'id,season_type,status_type_completed,status_type_name,home_score,away_score';
    const table = league === 'nfl' ? 'espn_schedule' : 'schedule';
    const done = football ? 'completed' : 'status_type_completed';
    return `${league}/${table}?season=${season}&select=season,${fields},home_id,away_id&limit=${scheduleLimit}&${done}=true`;
}

// The schedule includes games before tracking began and outside model coverage.
// Reconcile individual results without inferring an eligibility rate.
function reconcile(records, league, season, response) {
    const { status, body } = response ?? {};
    const rows = body?.data;
    if (status !== 200 || !Array.isArray(rows) || rows.length >= scheduleLimit || body.count !== rows.length
        || body.next !== null) return { state: 'unavailable' };
    const football = isFootballTracker(league);
    const finals = new Map();
    const seen = new Set();
    let withoutFinalStatus = 0;
    const points = value => value === null || (Number.isSafeInteger(value) && value >= 0);
    for (const row of rows) {
        if (!row || typeof row !== 'object') return { state: 'unavailable' };
        const state = football ? row.status : row.status_type_name;
        const [id, phase, completed, home, away] = football
            ? [row?.game_id, row?.season_type_id, row?.completed, row?.home_points, row?.away_points]
            : [row?.id, row?.season_type, row?.status_type_completed, row?.home_score, row?.away_score];
        if (!Number.isSafeInteger(id) || id < 1 || seen.has(id) || row.season !== season
            || (state !== null && typeof state !== 'string') || ![1, 2, 3].includes(phase) || completed !== true || !points(home) || !points(away)) {
            return { state: 'unavailable' };
        }
        seen.add(id);
        // Many completed CFB listings have no status. Do not infer a
        // played final from completion, or count cancellations as games.
        if (state !== 'STATUS_FINAL') {
            withoutFinalStatus++;
            continue;
        }
        finals.set(String(id), { phase, home, away, row });
    }
    const predictions = new Map(records.map(r => [r.gameId, r]));
    function compare(phase) {
        const counts = { finals: 0, incompleteScores: 0, untracked: 0, pending: 0, excluded: 0,
            matched: 0, scoreConflict: 0, teamConflict: 0, reversedTeams: 0, reversedNeutralForecasts: 0, reversedScoreSlots: 0,
            phaseConflict: 0, absentFinal: 0, earliestAbsentStart: null };
        // Re-score only the same settled, leak-free pairs. Never infer a
        // result for a missing final or expose individual predictions.
        const stored = [], scheduled = [], matched = [];
        for (const [id, game] of finals) {
            if (game.phase !== phase) continue;
            counts.finals++;
            if (game.home === null || game.away === null) {
                counts.incompleteScores++;
                continue;
            }
            const r = predictions.get(id);
            if (!r) counts.untracked++;
            else if (r.seasonType !== phase) counts.phaseConflict++;
            else if (!sameTeams(r, game.row)) {
                counts.teamConflict++;
                if (sameTeams(r, { home_id: game.row.away_id, away_id: game.row.home_id })) {
                    counts.reversedTeams++;
                    if (r.neutral === true) counts.reversedNeutralForecasts++;
                    // A numeric match by slot is not a match by team. Never transpose the forecast or score.
                    if (r.final && isLeakFree(r) && r.final.home === game.home && r.final.away === game.away) {
                        counts.reversedScoreSlots++;
                    }
                }
                if (!r.final) counts.pending++;
                else if (!isLeakFree(r)) counts.excluded++;
            } else if (!r.final) counts.pending++;
            else if (!isLeakFree(r)) counts.excluded++;
            else {
                stored.push(r);
                scheduled.push({ ...r, final: { ...r.final, home: game.home, away: game.away } });
                if (game.home !== r.final.home || game.away !== r.final.away) counts.scoreConflict++;
                else {
                    counts.matched++;
                    matched.push(r);
                }
            }
        }
        for (const r of records) {
            if (r.seasonType !== phase) continue;
            const game = finals.get(r.gameId);
            if (game && game.phase !== phase) counts.phaseConflict++;
            if (!game && r.final) {
                counts.absentFinal++;
                const date = new Date(r.kickoff).toISOString().slice(0, 10);
                if (!counts.earliestAbsentStart || date < counts.earliestAbsentStart) counts.earliestAbsentStart = date;
            }
        }
        const conflict = counts.incompleteScores || counts.pending || counts.teamConflict || counts.scoreConflict || counts.phaseConflict || counts.absentFinal;
        function metrics(sample) {
            const { scored, decided, correct, accuracy, marginMae, brier } = scorePredictions(sample);
            return { scored, decided, correct, accuracy, marginMae, brier };
        }
        const comparison = counts.scoreConflict ? { stored: metrics(stored), scheduled: metrics(scheduled) } : null;
        const score = scorePredictions(matched);
        const matchedSample = { scored: score.scored, accuracy: score.accuracy, brier: score.brier,
            marginMae: score.marginMae, ...calibrationSummary(score) };
        return { state: conflict ? 'mismatch' : 'checked', ...counts, comparison, matchedSample, scheduleFreshness: null };
    }
    const regular = compare(2), postseason = compare(3);
    const mismatch = regular.state === 'mismatch' || postseason.state === 'mismatch';
    return { state: mismatch ? 'mismatch' : 'checked', withoutFinalStatus, regular, postseason };
}

/**
 * @param {{status?: number | null, body?: unknown} | null} [schedule] Completed-game API response.
 */
export function predictionReport(keys, league, season, schedule = null) {
    const all = validate(keys, league, season);
    const records = all.filter(r => r.seasonType !== 1);
    const { byWeek: _weeks, ...scores } = scorePredictions(records);
    const regular = scorePredictions(records.filter(r => r.seasonType === 2));
    const postseason = scorePredictions(records.filter(r => r.seasonType === 3));
    // The page includes preseason. Report its totals separately without changing
    // the qualification sample or introducing a second definition of leakage.
    const { scored, pending, excluded, correct, decided, accuracy, brier, marginMae } =
        records.length === all.length ? scores : scorePredictions(all);
    // Settlement time is provenance, not the prediction time. Flag impossible
    // clocks for investigation without changing the shared scoring predicate.
    const clockAnomalies = all.filter(r => r.final && r.final.at < Math.max(Date.parse(r.kickoff), r.at)).length;
    const calibrationReview = predictionReview(league, regular, postseason, clockAnomalies);
    const inventory = reconcile(all, league, season, schedule);
    if (clockAnomalies && inventory.state !== 'unavailable') {
        inventory.regular.comparison = inventory.postseason.comparison = null;
        inventory.regular.matchedSample = inventory.postseason.matchedSample = null;
    }
    for (const phase of ['regular', 'postseason']) {
        const counts = inventory[phase];
        if (counts?.state !== 'checked') calibrationReview[phase].state = 'investigate';
        // Describe the whole schedule, including games outside model eligibility.
        // Counting a score conflict as matched would overstate verified coverage.
        calibrationReview[phase].schedule = counts && !clockAnomalies ? {
            verified: counts.matched, finals: counts.finals, untracked: counts.untracked,
            verifiedShare: counts.finals ? counts.matched / counts.finals : null,
        } : null;
    }
    return {
        league, season, records: all.length, preseason: all.length - records.length, clockAnomalies,
        state: clockAnomalies ? 'unavailable' : scores.scored ? 'observed' : 'missing',
        sample: 'regular and postseason', ...scores,
        tracker: { scored, pending, excluded, correct, decided, accuracy, brier, marginMae },
        regular: { scored: regular.scored, pending: regular.pending, excluded: regular.excluded, brier: regular.brier },
        calibrationReview, inventory,
        postseason: { scored: postseason.scored, pending: postseason.pending, excluded: postseason.excluded, brier: postseason.brier },
    };
}

// Schedule and tracker reads are not atomic. Bracket the tracker with two
// independent reads before offering a counterfactual. A changed cut leaves
// the mismatch in place but must not assign an effect to a score revision.
/**
 * @param {Array<{input: number, gameId: string, header: unknown}>} [requested]
 * @param {() => Promise<unknown>} [listAgain]
 */
export async function compareSettlements(keys, league, season, schedule, recheck, requested = [], listAgain) {
    const report = {
        ...predictionReport(keys, league, season, schedule),
        finalReview: requested.length
            ? requested.map(({ input }) => ({ input, state: 'unavailable', action: 'verify-sources' })) : undefined,
    };
    const { regular, postseason } = report.inventory;
    if (!regular || !postseason) return report;
    // Even if every score matched, a correction between reads could change the paired sample.
    if (!requested.length && !regular.finals && !postseason.finals && !regular.absentFinal && !postseason.absentFinal) return report;
    const again = await recheck();
    const inventory = predictionReport(keys, league, season, again).inventory;
    const ordered = rows => [...rows].sort((a, b) => (a.game_id ?? a.id) - (b.game_id ?? b.id));
    // A correction to any record can change the aggregate even if a requested
    // final is unchanged. Ignore list ordering and unrelated KV attributes.
    let changed = false;
    if (requested.length || listAgain) {
        try {
            const latest = new Map(validate(await listAgain(), league, season).map(r => [r.gameId, r]));
            changed = keys.length !== latest.size
                || keys.some(({ metadata }) => !isDeepStrictEqual(metadata, latest.get(metadata.gameId)));
        } catch { changed = true; } // Never log failed list responses.
    }
    if (changed || inventory.state === 'unavailable'
        || !isDeepStrictEqual(ordered(schedule.body.data), ordered(again.body.data))) {
        regular.comparison = postseason.comparison = null;
        regular.matchedSample = postseason.matchedSample = null;
        regular.state = postseason.state = 'unavailable';
        report.inventory.state = 'unavailable';
        report.calibrationReview.regular.state = report.calibrationReview.postseason.state = 'investigate';
        report.calibrationReview.regular.schedule = report.calibrationReview.postseason.schedule = null;
    } else if (!report.clockAnomalies) {
        const stamp = schedule.ingestedAt && schedule.ingestedAt === again.ingestedAt ? schedule.ingestedAt : null;
        if (requested.length) {
            report.finalReview = requested.map(item => {
                const record = keys.find(k => k.metadata.gameId === item.gameId)?.metadata;
                const result = reviewFinal(item, record, schedule.body.data, stamp);
                if (!record || record.seasonType === 1) {
                    report.calibrationReview.regular.state = report.calibrationReview.postseason.state = 'investigate';
                } else if (result.state !== 'checked') {
                    const phase = record.seasonType === 2 ? 'regular' : 'postseason';
                    report.calibrationReview[phase].state = 'investigate';
                }
                return result;
            });
        }
        // A completed listing with a non-final status may be canceled or
        // forfeited. Never attribute those omissions to ingestion lag.
        const listed = new Set(schedule.body.data.map(r => String(isFootballTracker(league) ? r.game_id : r.id)));
        for (const [phase, counts] of [[2, regular], [3, postseason]]) {
            if (!counts.absentFinal) continue;
            const beforeStart = stamp ? keys.filter(({ metadata: r }) => r.seasonType === phase && r.final
                && !listed.has(String(r.gameId)) && Date.parse(stamp) < Date.parse(r.kickoff)).length : null;
            counts.scheduleFreshness = { ingestedAt: stamp, beforeStart,
                otherAbsent: beforeStart === null ? null : counts.absentFinal - beforeStart };
        }
    }
    return report;
}

// A missing producer build is different from an unverifiable response. The
// presence of served rows alone cannot certify producer team coverage.
export function coachReport({ league, season, regular, control, sources, incomplete }) {
    const { coach_seasons, ncaa_rapm } = sources;
    const states = [regular.coach_seasons, regular.ncaa_rapm];
    const state = incomplete || states.includes('unavailable') ? 'unavailable'
        : states.includes('missing') ? 'missing' : states.includes('waiting') ? 'waiting' : 'present';
    return { league, season, control, state, regular, coaches: coach_seasons, rapm: ncaa_rapm };
}

// The prior season distinguishes a specific missing build from a broken
// source. A row count is never the producer's eligible-team denominator.
/** @param {unknown} [repeat] Independently observed report for the same season. */
export function coachAction(current, prior, repeat = null) {
    if (current.control !== false || current.state === 'unavailable' || prior?.control !== true
        || current.league !== prior.league || prior.season !== current.season - 1
        || prior.state !== 'present' || prior.regular.coach_seasons !== 'present') return 'verify-sources';
    if (!current.regular.firstCompleted) return 'await-first-final';
    if (current.regular.coach_seasons === 'present') return 'verify-producer-coverage';
    return current.regular.coach_seasons === 'missing' && current.regular.ncaa_rapm === 'present'
        && isDeepStrictEqual(current, repeat) ? 'verify-coach-build' : 'verify-sources';
}

export function assetState(http, expected, actual) {
    if (http === 404 || http === 410) return 'missing';
    if (http !== 200) return 'unavailable';
    return expected.replaceAll('\r\n', '\n') === actual.replaceAll('\r\n', '\n') ? 'match' : 'mismatch';
}
