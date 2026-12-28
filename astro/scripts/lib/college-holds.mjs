import { collegeWindow } from './settlement-review.mjs';

// Project a private qualification report to a count-only owner checklist.
// Require every held game to have one corroborated action. Unknown fields
// from the report (especially operator input) must never become output keys.
const tasks = {
    'review-reversed-score': 'Compare each gamebook by team ID in original forecast order',
    'review-designation': 'Confirm neutral-site designations without swapping scores',
    'review-settlement': 'Verify both team scores and the correction history',
    'review-schedule': 'Check schedule coverage and disputed schedule scores',
    'await-schedule': 'Repeat after the next completed schedule load',
};

const validCount = n => Number.isSafeInteger(n) && n >= 0 && n <= 10_000;

function plan(row) {
    const h = row.heldReview;
    if (!h || row.state !== 'observed' || !Number.isInteger(row.season) || row.season < 2000 || row.season > 2100
        || typeof h.from !== 'string' || typeof h.to !== 'string'
        || !collegeWindow(row.league + '/' + h.from + '/' + h.to)
        || h.failedDays !== 0 || h.outside !== 0 || h.preseason !== 0 || h.unverified !== 0
        || !validCount(h.held) || h.held !== row.collegePage?.held || row.clockAnomalies !== 0
        || !validCount(row.tracker?.scored) || !validCount(row.collegePage.scored)
        || row.collegePage.scored + h.held !== row.tracker.scored
        || h.state !== (h.held ? 'mismatch' : 'checked')
        || !['checked', 'mismatch'].includes(row.inventory?.state)
        || !h.actions || typeof h.actions !== 'object' || Array.isArray(h.actions)) return null;
    let total = 0;
    const steps = [];
    for (const [action, count] of Object.entries(h.actions)) {
        if (!Object.hasOwn(tasks, action) || !Number.isSafeInteger(count) || count <= 0) return null;
        total += count;
        steps.push({ action, count, check: tasks[action] });
    }
    if (total !== h.held || (total && row.inventory.state !== 'mismatch')) return null;
    // Each action consumes a distinct inventory slot. A stale schedule is
    // only defensible for a final missing before tipoff, never a listed row.
    let slots = 0, reversed = 0, disputed = 0, absent = 0, lag = 0;
    for (const p of [row.inventory.regular, row.inventory.postseason]) {
        if (!['mismatch', 'checked'].includes(p?.state)
            || ![p.reversedScoreSlots, p.reversedTeams, p.scoreConflict, p.absentFinal].every(validCount)
            || p.reversedScoreSlots > p.reversedTeams) return null;
        const early = p.absentFinal ? p.scheduleFreshness?.beforeStart : 0;
        if (!validCount(early) || early > p.absentFinal) return null;
        slots += p.reversedScoreSlots;
        reversed += p.reversedTeams;
        disputed += p.scoreConflict;
        absent += p.absentFinal;
        lag += early;
    }
    const swaps = h.actions['review-reversed-score'] ?? 0;
    const settlements = h.actions['review-settlement'] ?? 0;
    const waiting = h.actions['await-schedule'] ?? 0;
    // For a complete window the scoreboard must account for all scored
    // disagreements. Reversed teams can also include pending projections.
    if (swaps !== slots || swaps + (h.actions['review-designation'] ?? 0) > reversed
        || settlements > disputed || waiting !== lag
        || (h.actions['review-schedule'] ?? 0) !== absent - waiting + disputed - settlements) return null;
    // Older reports have neither breakdown. Reject partial or contradictory
    // newer evidence instead of assigning a reviewer the wrong repair.
    const detail = {};
    if ('scheduleReview' in h || 'settlements' in h) {
        const { beforeTip, absent: missing, conflicting } = h.scheduleReview ?? {};
        const { changedWinner, sameWinner, storedTie } = h.settlements ?? {};
        if (![beforeTip, missing, conflicting, changedWinner, sameWinner, storedTie].every(validCount)
            || beforeTip !== waiting || missing !== absent - waiting || conflicting !== disputed - settlements
            || changedWinner + sameWinner + storedTie !== settlements) return null;
        detail.schedule = { beforeTip, missing, conflicting };
        detail.settlements = { changedWinner, sameWinner, storedTie };
    }
    if ('gamebooks' in h || 'booksByAction' in h) {
        if (!h.gamebooks || !h.booksByAction || typeof h.booksByAction !== 'object' || Array.isArray(h.booksByAction)) return null;
        const expected = Object.keys(h.actions).filter(k => k !== 'review-schedule' && k !== 'await-schedule');
        if (expected.length !== Object.keys(h.booksByAction).length) return null;
        let agreed = 0, conflicting = 0, missing = 0;
        for (const action of expected) {
            const book = h.booksByAction[action];
            if (!book || ![book.agreed, book.conflicting, book.missing].every(validCount)
                || book.agreed + book.conflicting + book.missing !== h.actions[action]) return null;
            agreed += book.agreed;
            conflicting += book.conflicting;
            missing += book.missing;
        }
        const unresolved = waiting + (h.actions['review-schedule'] ?? 0);
        if (agreed !== h.gamebooks.agreed || conflicting !== h.gamebooks.conflicting
            || missing !== h.gamebooks.missing || unresolved !== h.gamebooks.unresolved) return null;
        const confirmed = h.gamebooks.confirmed;
        if (confirmed !== undefined && (!validCount(confirmed) || confirmed > agreed)) return null;
        detail.gamebooks = { agreed, conflicting, missing, unresolved,
            ...(confirmed === undefined ? {} : { confirmed, awaitingConfirmation: agreed - confirmed }) };
    }
    steps.sort((a, b) => b.count - a.count || a.action.localeCompare(b.action));
    return { season: row.season, from: h.from, to: h.to, held: total, steps, ...detail };
}

export function collegeHolds(report) {
    return ['mbb', 'wbb'].map(league => {
        const rows = Array.isArray(report?.predictions) ? report.predictions.filter(r => r?.league === league) : [];
        const summary = rows.length === 1 ? plan(rows[0]) : null;
        return summary ? { league, state: summary.held ? 'held' : 'checked', ...summary }
            : { league, state: 'unavailable', check: 'Recheck complete windows, stable schedules and tracker counts' };
    });
}
