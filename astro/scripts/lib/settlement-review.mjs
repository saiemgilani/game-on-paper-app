import { isFootballTracker, isLeakFree, matchesPredictionTeams, scorePredictions } from '../../src/utils/predictionScores.ts';
import { gamebookReview } from './gamebook-review.mjs';

const sports = {
    cfb: 'football/college-football', nfl: 'football/nfl', nba: 'basketball/nba', wnba: 'basketball/wnba',
    mbb: 'basketball/mens-college-basketball', wbb: 'basketball/womens-college-basketball',
};

// Contact ESPN only for public event IDs or dates supplied by the operator.
// Never derive a request URL from KV, or include game identifiers in the report.
export function finalRequests(args) {
    if (args.length > 20 || new Set(args).size !== args.length) return null;
    const requests = [];
    for (const arg of args) {
        const match = /^([a-z]+)\/([1-9]\d*)$/.exec(arg);
        if (!match || !Object.hasOwn(sports, match[1]) || !Number.isSafeInteger(Number(match[2]))) return null;
        const [, league, gameId] = match;
        const url = 'https://site.api.espn.com/apis/site/v2/sports/' + sports[league] + '/summary?event=' + gameId;
        requests.push({ league, gameId, url, input: requests.length + 1 });
    }
    return requests;
}

export async function readFinal(request) {
    const { gameId, url, input } = request;
    try {
        const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
        if (res.ok) {
            const { header, plays, drives } = await res.json();
            const list = isFootballTracker(request.league) ? drives?.previous?.at(-1)?.plays : plays;
            return { gameId, input, header, terminal: Array.isArray(list) ? list.at(-1) : null };
        }
    } catch { /* Do not echo URLs or failed bodies. */ }
    return { gameId, input, header: null, terminal: null };
}

// A daily public scoreboard can cover several held games. Fix the dates
// before reading the tracker, even on days with no forecasts or disputes.
export function collegeWindow(value) {
    const match = /^(mbb|wbb)\/(\d{4}-\d\d-\d\d)\/(\d{4}-\d\d-\d\d)$/.exec(value);
    if (!match) return null;
    const [, league, from, to] = match;
    for (const date of [from, to]) {
        if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) return null;
    }
    const days = 1 + (Date.parse(to) - Date.parse(from)) / 86_400_000;
    if (days < 1 || days > 20) return null;
    const dates = Array.from({ length: days }, (_, i) => new Date(Date.parse(from) + i * 86_400_000).toISOString().slice(0, 10));
    return { league, dates };
}

// A single qualification run can check both leagues without repeating the
// tracker, feed and asset reads. Keep the existing per-league and privacy limits.
export function collegeWindows(values) {
    const windows = new Map();
    for (const value of values) {
        const window = collegeWindow(value);
        if (!window || windows.has(window.league)) return null;
        windows.set(window.league, window);
    }
    return windows;
}

export async function readCollegeWindow({ league, dates }) {
    const events = new Map();
    let failedDays = 0;
    for (const date of dates) {
        const url = 'https://site.api.espn.com/apis/site/v2/sports/' + sports[league]
            + '/scoreboard?groups=50&limit=500&dates=' + date.replaceAll('-', '');
        try {
            const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12_000) });
            const rows = res.ok ? (await res.json())?.events : null;
            if (!Array.isArray(rows) || rows.length >= 500 || rows.some(r => typeof r?.id !== 'string' || !/^[1-9]\d*$/.test(r.id))) {
                failedDays++;
                continue;
            }
            for (const event of rows) {
                // A repeated event is ambiguous, even across adjacent days.
                events.set(event.id, events.has(event.id) ? null : { date, header: event });
            }
        } catch { failedDays++; }
    }
    return { league, dates, failedDays, events };
}

const easternDay = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

// Reuse the explicit final's checks after both schedule and tracker cuts
// agree. Keep partial windows visible and never expose per-event outcomes.
/** @param {ReturnType<typeof import('./gamebook-review.mjs').gamebookIndex>} [books] */
export function reviewHeld(window, held, records, schedule, stamp, priors, books) {
    const counts = { agreed: 0, conflicting: 0, missing: 0, unresolved: 0, confirmed: 0 };
    const { dates, events, failedDays } = window;
    const actions = {};
    const reversed = [], byTeam = [];
    const scheduled = new Set(schedule.map(row => String(row.id)));
    const scheduleReview = { beforeTip: 0, absent: 0, conflicting: 0 };
    const settlements = { changedWinner: 0, sameWinner: 0, storedTie: 0 };
    const booksByAction = {};
    let preseason = 0, outside = 0, unverified = 0;
    for (const record of records) {
        if (!held.has(record.gameId)) continue;
        // The qualification sample and reviewFinal both exclude exhibitions.
        if (record.seasonType === 1) { preseason++; continue; }
        const day = easternDay.format(Date.parse(record.kickoff));
        if (!dates.includes(day)) { outside++; continue; }
        const event = events.get(record.gameId);
        const result = reviewFinal({
            gameId: record.gameId, input: 0, header: event?.date === day ? event.header : null, terminal: null,
        }, record, schedule, stamp, priors?.get(Number(record.gameId)));
        if (result.state !== 'mismatch' || result.action === 'verify-sources') unverified++;
        else actions[result.action] = (actions[result.action] ?? 0) + 1;
        if (result.action === 'await-schedule') scheduleReview.beforeTip++;
        if (result.action === 'review-schedule') {
            // A page that was ingested after tip can still predate the final.
            // Keep that omission separate from a conflicting listed score.
            if (scheduled.has(record.gameId)) scheduleReview.conflicting++;
            else scheduleReview.absent++;
        }
        if (result.action === 'review-settlement') {
            // Same teams in the same positions. Reversed designations have
            // a separate replay and must never enter this comparison.
            const [a, b] = event.header.competitions[0].competitors;
            const winner = Number(a.score) > Number(b.score) ? a : b;
            const stored = record.final;
            if (stored.home === stored.away) settlements.storedTie++;
            else if ((stored.home > stored.away) === (winner.homeAway === 'home')) settlements.sameWinner++;
            else settlements.changedWinner++;
        }
        if (books) {
            // A schedule disagreement cannot be resolved by comparing the
            // book to just one of the conflicting sources.
            const outcome = ['review-reversed-score', 'review-designation', 'review-settlement'].includes(result.action)
                ? gamebookReview(books, window.league, record.gameId, event.header.competitions[0].competitors, day)
                : 'unresolved';
            counts[outcome]++;
            // Agreement with ESPN is distinct from a second school source.
            if (outcome === 'agreed' && books.get(window.league + '/' + record.gameId)?.confirmed) counts.confirmed++;
            if (outcome !== 'unresolved') {
                const tally = booksByAction[result.action] ??= { agreed: 0, conflicting: 0, missing: 0 };
                tally[outcome]++;
            }
        }
        // Only reviewFinal establishes a neutral reversal with a stable prior,
        // a matching schedule and two distinct team IDs on the public final.
        // Replay a copy in forecast order. Never change the held record or line.
        if (result.action === 'review-reversed-score') {
            const scores = new Map(event.header.competitions[0].competitors.map(c => [c.team.id, Number(c.score)]));
            reversed.push(record);
            byTeam.push({ ...record, final: { ...record.final,
                home: scores.get(record.home.id), away: scores.get(record.away.id) } });
        }
    }
    // A window that misses every eligible dispute cannot establish a pass.
    const corroborated = Object.keys(actions).length > 0;
    const state = failedDays || unverified || (held.size && !corroborated) ? 'unavailable'
        : corroborated ? 'mismatch' : 'checked';
    const report = {
        state, from: dates[0], to: dates.at(-1), failedDays, held: held.size, preseason, outside, unverified,
        actions, scheduleReview, settlements, ...(books ? { gamebooks: counts, booksByAction } : {}),
    };
    if (state === 'unavailable' || outside || preseason || !reversed.length) return report;
    const original = scorePredictions(reversed);
    const replay = scorePredictions(byTeam);
    return { ...report, neutralReplay: {
        games: reversed.length, decided: replay.decided, correctBySlot: original.correct, correctByTeam: replay.correct,
    } };
}

export function sameTeams(record, row) {
    return Number.isSafeInteger(row.home_id) && Number.isSafeInteger(row.away_id)
        && matchesPredictionTeams(record, row.home_id, row.away_id);
}

// Called only after metadata validation and two matching, complete schedule reads.
// A review action is never a patch. Do not expose probabilities or source records.
export function reviewFinal({ input, gameId, header, terminal }, record, schedule, stamp, prior = null) {
    const unknown = { input, state: 'unavailable', action: 'verify-sources' };
    const game = header?.competitions?.[0];
    if (!record?.final || record.gameId !== gameId || !isLeakFree(record) || ![2, 3].includes(record.seasonType)
        || header?.id !== gameId || header.season?.year !== record.season || header.season.type !== record.seasonType
        || !Array.isArray(header.competitions) || header.competitions.length !== 1 || game?.id !== gameId
        || game.status?.type?.completed !== true || game.status.type.name !== 'STATUS_FINAL'
        || typeof game.date !== 'string' || Date.parse(game.date) !== Date.parse(record.kickoff)
        || !Array.isArray(game.competitors) || game.competitors.length !== 2
        || !stamp || !Number.isFinite(Date.parse(stamp))) return unknown;

    const football = isFootballTracker(record.league);
    const row = schedule.find(r => String(football ? r.game_id : r.id) === gameId);
    // A neutral-site reassignment is actionable only with a stable prior in
    // forecast order and both independent finals in the opposite order.
    // Never transpose the record, its line or its score to force a match.
    const reversed = row && (record.league === 'mbb' || record.league === 'wbb')
        && record.neutral === true && game.neutralSite === true && prior?.neutral === true
        && sameTeams(record, prior) && sameTeams(record, { home_id: row.away_id, away_id: row.home_id });
    if (row && ((!reversed && !sameTeams(record, row)) || (football ? row.status : row.status_type_name) !== 'STATUS_FINAL'
        || (football ? row.season_type_id : row.season_type) !== record.seasonType)) return unknown;
    let storedAgrees = true, scheduleAgrees = true;
    for (const side of ['home', 'away']) {
        const club = game.competitors.find(c => c?.homeAway === side);
        const original = reversed ? (side === 'home' ? 'away' : 'home') : side;
        if (!club || (club.id != null && club.id !== club.team?.id) || !/^[1-9]\d*$/.test(club.team?.id) || club.team.id !== record[original]?.id
            || typeof club.score !== 'string' || !/^(0|[1-9]\d*)$/.test(club.score) || !Number.isSafeInteger(Number(club.score))) return unknown;
        if (Number(club.score) !== record.final[original]) storedAgrees = false;
        if (row) {
            const score = row[side + (football ? '_points' : '_score')];
            if (score === null) return unknown;
            if (score !== Number(club.score)) scheduleAgrees = false;
        }
    }
    if (record.home.id === record.away.id) return unknown;
    if (record.league === 'mbb' || record.league === 'wbb') {
        // A tied final or a winner contradicting the points cannot corroborate
        // a reassignment. Some public headers omit the winner field altogether.
        const [a, b] = game.competitors;
        const margin = Number(a.score) - Number(b.score);
        if (!margin || (a.winner !== undefined && a.winner !== (margin > 0))
            || (b.winner !== undefined && b.winner !== (margin < 0))) return unknown;
    }
    const beforeStart = Date.parse(stamp) < Date.parse(record.kickoff);
    if (row && beforeStart) return unknown;
    if (reversed) {
        if (!scheduleAgrees || row.home_score === row.away_score) return unknown;
        if (storedAgrees) return { input, state: 'mismatch', action: 'review-designation' };
        if (record.final.home === row.home_score && record.final.away === row.away_score)
            return { input, state: 'mismatch', action: 'review-reversed-score' };
        return unknown;
    }
    if (!row && storedAgrees && beforeStart) return { input, state: 'mismatch', action: 'await-schedule' };
    // A schedule ingested between kickoff and the provider's end marker
    // cannot yet include that final. A KV write time alone cannot prove this.
    if (!row && storedAgrees && terminal && beforeEnd(terminal, record, stamp))
        return { input, state: 'mismatch', action: 'await-schedule', timing: 'during-game' };
    if (storedAgrees && row && scheduleAgrees) return { input, state: 'checked', action: 'none' };
    if (storedAgrees) return { input, state: 'mismatch', action: 'review-schedule' };
    if (row && scheduleAgrees) return { input, state: 'mismatch', action: 'review-settlement' };
    return { input, state: 'mismatch', action: 'verify-sources' };
}

function beforeEnd(play, record, stamp) {
    const football = isFootballTracker(record.league);
    if (play.type?.id !== (football ? '66' : '402') || play.type.text !== (football ? 'End of Game' : 'End Game')
        || typeof play.id !== 'string' || !play.id.startsWith(record.gameId) || !/^\d+$/.test(play.id.slice(record.gameId.length))
        || play.homeScore !== record.final.home || play.awayScore !== record.final.away
        || typeof play.wallclock !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(play.wallclock)) return false;
    const end = Date.parse(play.wallclock);
    return Number.isFinite(end) && new Date(end).toISOString() === play.wallclock.replace('Z', '.000Z')
        && Date.parse(stamp) < end && end <= record.final.at && end <= Date.now();
}

// Historical side provenance only. No private ID is ever sent to the provider.
export function collegePriors(page, season, limit) {
    const { data, count, next } = page?.body ?? {};
    if (page?.status !== 200 || !Array.isArray(data) || !data.length || data.length >= limit
        || data.length !== count || next !== null) return null;
    const priors = new Map();
    // Accept canonical decimal IDs only. Validate after normalization so mixed
    // representations cannot evade the duplicate or identical-team checks.
    const id = value => typeof value === 'string' && /^(?:[1-9]\d*|-1|-2)$/.test(value) ? Number(value) : value;
    for (const row of data) {
        if (row?.season !== season || typeof row.neutral_site !== 'boolean') return null;
        const game = id(row.game_id), home = id(row.home_team_id), away = id(row.away_team_id);
        if (!Number.isSafeInteger(game) || game <= 0 || priors.has(game)) return null;
        // The full season includes scheduled games without identified teams.
        // Preserve their IDs for duplicate detection but never use them as evidence.
        if (home === -1 && away === -2) {
            priors.set(game, null);
            continue;
        }
        if (!Number.isSafeInteger(home) || home <= 0 || !Number.isSafeInteger(away) || away <= 0 || home === away) return null;
        priors.set(game, { home_id: home, away_id: away, neutral: row.neutral_site });
    }
    return priors;
}

// Publish only for unchanged college schedules and tracker records. A current
// prior can corroborate the saved order, never prove what was known at kickoff.
export function reversalSources(records, priors) {
    const counts = { forecastOrder: 0, scheduleOrder: 0, otherTeams: 0, missing: 0, neutralForecastOrder: 0 };
    // For corroborated neutral reversals only, distinguish a score stored
    // by scoreboard position from a score credited to the original team.
    // A tie cannot tell us which order was used. Never regrade either case.
    const scores = { byTeam: 0, bySlot: 0, tied: 0, conflict: 0, unverified: 0 };
    for (const { record: r, home, away } of records) {
        const prior = priors.get(Number(r.gameId));
        if (!prior) counts.missing++;
        else if (sameTeams(r, prior)) {
            counts.forecastOrder++;
            if (prior.neutral && r.neutral === true) {
                counts.neutralForecastOrder++;
                if (!r.final || !isLeakFree(r)) scores.unverified++;
                else if (r.final.home === home && r.final.away === away) {
                    if (home === away) scores.tied++;
                    else scores.bySlot++;
                } else if (r.final.home === away && r.final.away === home) scores.byTeam++;
                else scores.conflict++;
            }
        } else if (sameTeams(r, { home_id: prior.away_id, away_id: prior.home_id })) counts.scheduleOrder++;
        else counts.otherTeams++;
    }
    return { ...counts, neutralScores: scores };
}
