// Evidence and vote writers use UTC timestamps. Date.parse alone accepts
// numeric dates and rolls some impossible calendar days into the next month.
export function evidenceTime(iso) {
    if (typeof iso !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(iso)) return NaN;
    const timestamp = Date.parse(iso);
    return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === iso.replace(/(:\d\d)Z$/, '$1.000Z')
        ? timestamp : NaN;
}

export const voteLifetime = 14 * 24 * 60 * 60 * 1000;

// Numeric milliseconds occur in the notification reader's older records.
export function currentVoteTime(ts, now) {
    const at = typeof ts === 'number' ? ts : evidenceTime(ts);
    const age = now - at;
    return age >= 0 && age <= voteLifetime;
}

// Shape written by flag-evidence.mjs writeCards. Missing measurements
// have explicit null grades. Screenshot coverage can independently make
// a card incomplete, so never infer a passing state from the grades alone.
const blocking = ['E1', 'E2', 'E3', 'E4'];
const keys = [...blocking, 'E5', 'E6', 'E10'];
const grades = new Set(['pass', 'warn', 'fail', 'n/a', null]);

/** @param {{ verdict_digest?: string, automated_state?: string, statuses?: Record<string, string | null> }} entry */
export function validIndexedVerdict(entry) {
    const { verdict_digest: digest, automated_state: state, statuses } = entry;
    if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)
        || !statuses || statuses.E10 !== 'pass' || Object.keys(statuses).length !== keys.length
        || !keys.every(key => grades.has(statuses[key]))) return false;
    if (state === 'incomplete') return true;
    if (blocking.some(key => statuses[key] === null)) return false;
    return state === (blocking.some(key => statuses[key] === 'fail') ? 'failing' : 'passing');
}
