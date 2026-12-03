// The verdict rules of the nightly flag evidence job (scripts/flag-evidence.mjs), kept free of I/O so
// test/flagEvidenceChecks.test.ts can pin them. Spec: ClaudeCowork specs/2026-12-03-gop-flag-approval-votes-design.md
// §2.3; thresholds are the owner's answers to Q3 (2026-12-03).
import { createHash } from 'node:crypto';

export const CLS = { pass: 0.05, warn: 0.1 };
export const LCP_MS = { pass: 2500, warn: 4000 };
const RANK = { 'n/a': -1, pass: 0, warn: 1, fail: 2 };

/** the worst of several statuses ('n/a' only when every one is 'n/a', or there are none) */
export const worst = (statuses) => statuses.reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'n/a');

/**
 * The season a Data API schema should hold rows for on `now`, in the producers' naming: football by the year the
 * season starts (cfb, nfl), basketball by the year it ends (2026-27 is 2027), the WNBA by its calendar year.
 * ponytail: a fixed calendar per sport; a season that starts late reads as a one-season lag (warn), never a fail.
 */
export function expectedSeason(schema, now = new Date()) {
    const y = now.getUTCFullYear();
    const m = now.getUTCMonth() + 1;
    if (schema === 'cfb' || schema === 'nfl') return m >= 8 ? y : y - 1;
    if (schema === 'wnba' || schema === 'wnba_stats') return m >= 5 ? y : y - 1;
    return m >= 10 ? y + 1 : y; // nba, nba_stats, mbb, wbb
}

/**
 * E1 for one read, from the newest row the Data API returned (`?order=-season&limit=1`, or `?limit=1` for a table
 * without a season column). `res` is { status, rows, newest } where newest is that row's season or undefined.
 */
export function gradeRead(schema, res, now = new Date()) {
    if (res.status !== 200) return { status: 'fail', reason: `HTTP ${res.status}` };
    if (!res.rows) return { status: 'fail', reason: 'no rows in any season' };
    if (res.newest === undefined) return { status: 'pass', reason: 'rows present (no season column)' };
    const want = expectedSeason(schema, now);
    if (res.newest >= want) return { status: 'pass', reason: `newest season ${res.newest}` };
    const behind = want - res.newest;
    return { status: 'warn', reason: `newest season ${res.newest}, ${behind} behind ${want} (a producer lag needs a caveat naming the producer and date)` };
}

/** E3 for one route: CLS and LCP (ms) graded on the spec's lines; a missing number is a fail, not a pass */
export function gradeVitals(cls, lcp) {
    const g = (v, t) => (v == null || !Number.isFinite(v) ? 'fail' : v <= t.pass ? 'pass' : v <= t.warn ? 'warn' : 'fail');
    return worst([g(cls, CLS), g(lcp, LCP_MS)]);
}

/** the median of the finite numbers, or null */
export function median(xs) {
    const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
    if (!v.length) return null;
    const mid = v.length >> 1;
    return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * E4: a test covers a flag when it names it and turns flags on (a preview or override switch); a test that only
 * names it is a warn. The manifest's own test names every flag through FLAGS, never as a literal, so it never counts.
 */
export function testCoverage(flag, files) {
    const named = new RegExp(`['"\`]${flag.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}['"\`]`);
    // how the suite turns flags on: render locals (preview / flagOverrides), a features mock, or withFlags
    const turnsOn = /flagOverrides|preview:\s*true|locals\.preview\s*=\s*true|withFlags\(|vi\.mock\([^)]*utils\/features/;
    const naming = files.filter((f) => named.test(f.text));
    return { covering: naming.filter((f) => turnsOn.test(f.text)).map((f) => f.path), naming: naming.map((f) => f.path) };
}

/** PR numbers from squash-merge subjects ("feat(x): thing (#613)") */
export const prsFromSubjects = (subjects) =>
    [...new Set(subjects.flatMap((s) => [...s.matchAll(/\(#(\d+)\)\s*$/g)].map((m) => Number(m[1]))))].sort((a, b) => a - b);

/**
 * What the automated checks say before any human input: 'incomplete' when a check never ran or a screenshot is
 * missing, 'failing' on any blocking fail (E1, E2, E3, E4), else 'passing'. Gates (E8) and notes (E9) live in the
 * admin store and are joined in by the Flags tab.
 */
export function automatedState(checks, shotsComplete) {
    const blocking = ['E1', 'E2', 'E3', 'E4'];
    if (!shotsComplete || blocking.some((k) => !checks[k]?.status)) return 'incomplete';
    return blocking.some((k) => checks[k].status === 'fail') ? 'failing' : 'passing';
}

/**
 * The verdict digest: SHA-256 over each check's status, the sorted PR list, the caveat-note revision and the gates'
 * state. Raw numbers stay out, so CLS 0.010 -> 0.012 keeps a vote; a pass becoming a warn does not.
 */
export function verdictDigest(checks, prs, noteRev = null, gates = {}) {
    const statuses = Object.fromEntries(Object.keys(checks).sort().map((k) => [k, checks[k].status]));
    const g = Object.fromEntries(Object.keys(gates).sort().map((k) => [k, gates[k]]));
    const body = JSON.stringify({ statuses, prs: [...new Set(prs)].sort((a, b) => a - b), noteRev, gates: g });
    return createHash('sha256').update(body).digest('hex');
}
