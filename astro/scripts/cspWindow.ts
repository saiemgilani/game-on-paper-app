/** Offline only. Supply the seven completed UTC days ending just before endExclusive.
 * Use only the logger's csp-report messages. Mark missing, sampled or partial days
 * incomplete. Counts describe logged requests, never total browser violations.
 * A quiet window still requires checkout, player and live-game checks and owner review.
 */
type Day = { date: string; complete: boolean; messages: string[] };
const prefix = 'csp-report ';
const directive = /^[a-z][a-z0-9-]{0,63}$/;

function category(message: unknown) {
    if (typeof message !== 'string' || !message.startsWith(prefix)) return 'invalid';
    try {
        const row = JSON.parse(message.slice(prefix.length));
        const name = row?.['effective-directive'] ?? row?.['violated-directive'];
        if (typeof name !== 'string' || !directive.test(name)) return 'invalid';
        if (row.policy === 'other') return 'other';
        if (row.policy === undefined) return 'unlabelled';
        if (row.policy !== 'current') return 'invalid';
        if (row.disposition === 'report') return 'currentReport';
        if (row.disposition === 'enforce') return 'currentEnforce';
        return 'currentUnknown';
    } catch {
        return 'invalid';
    }
}

export function summarizeCsp(days: Day[], endExclusive: string, now = Date.now()) {
    const end = Date.parse(endExclusive);
    if (!Number.isFinite(end) || !Number.isFinite(now) || end > now ||
        new Date(end).toISOString() !== endExclusive + 'T00:00:00.000Z') {
        throw new Error('Expected a completed UTC window');
    }
    const counts = { currentReport: 0, currentEnforce: 0, currentUnknown: 0, other: 0, unlabelled: 0, invalid: 0 };
    const expected = new Set(Array.from({ length: 7 }, (_, i) =>
        new Date(end - (i + 1) * 86400000).toISOString().slice(0, 10)));
    let complete = days.length === 7;
    for (const day of days) {
        if (!expected.delete(day.date)) throw new Error('Duplicate or out-of-window day');
        if (!Array.isArray(day.messages)) throw new Error('Missing message list');
        if (day.complete !== true) complete = false;
        for (const message of day.messages) counts[category(message)]++;
    }
    const status = !complete ? 'incomplete' : Object.values(counts).some(Boolean) ? 'investigate' : 'quiet';
    return { status, counts, missingDays: expected.size, enforcementAuthorized: false };
}
