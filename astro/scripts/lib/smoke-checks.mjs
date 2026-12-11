// The post-deploy smoke check's routes and grading (scripts/smoke-check.mjs, run by .github/workflows/deploy.yml).
// Pure, so test/smokeChecks.test.ts covers it without a network.
import { isChallenge } from './flag-evidence-checks.mjs';

/** A page slower than this fails, unless its route sets its own `maxMs`. */
export const SMOKE_MAX_MS = 15_000;

// Real public routes, one per kind of page, each with a string only the working page carries. The 404 and error
// pages answer with the title "Not Found" (no site suffix), so the suffix alone tells a real page from them.
// ponytail: a page Workers Caching already holds proves the edge serves, not that the new build renders it; the
// uncached ones (/health, the scoreboards) and the API checks on the host cover the new code. A cache-busting
// preview load per route if a broken render ever ships behind a cached copy.
export const SMOKE_ROUTES = [
    { path: '/health', expect: '"status":"ok"' },
    { path: '/', expect: '<title>College Football | Game on Paper</title>' },
    { path: '/nfl', expect: '<title>NFL | Game on Paper</title>' },
    // a final with full play-by-play, the heaviest page (the PR evidence default): uncached it waits on the API
    { path: '/game/401856682', expect: '| Game on Paper</title>', maxMs: 60_000 },
    { path: '/team/333', expect: 'Alabama | EPA per play' },
    { path: '/nfl/team/12', expect: 'Kansas City | EPA per play' },
    { path: '/players/4837248?season=2025', expect: '| Game on Paper</title>' },
    { path: '/year/2025/teams/differential', expect: 'Net EPA per Play Team Rankings' },
    { path: '/year/2025/players/passing', expect: 'Passing EPA per Play Leaders' },
    { path: '/rankings', expect: 'College Football Rankings' },
];

/**
 * One answer graded: null when it passes, else what is wrong with it. `headers` has lower-cased names.
 * A Cloudflare challenge is named as one, since it says nothing about the deploy.
 */
export function gradeResponse(route, { status, ms, body = '', headers = {} }) {
    if (isChallenge({ status, headers, body })) return `Cloudflare challenged it (HTTP ${status}): is the CF_EVIDENCE_BYPASS secret still the skip rule's key?`;
    const want = route.status ?? 200;
    if (status !== want) return `HTTP ${status}, expected ${want}`;
    if (!body.includes(route.expect)) return `the page lacks ${JSON.stringify(route.expect)}`;
    const max = route.maxMs ?? SMOKE_MAX_MS;
    if (ms > max) return `slow: ${ms} ms, over the ${max} ms limit`;
    return null;
}

/** The run's summary as a markdown table (the job summary). `results`: [{ path, status, ms, problem, attempts }]. */
export function smokeSummary(base, results) {
    const failed = results.filter((r) => r.problem);
    const rows = results.map((r) => `| \`${r.path}\` | ${r.status ?? 'no answer'} | ${r.ms ?? ''} | ${r.attempts} | ${r.problem ? `FAIL: ${r.problem.replace(/\|/g, '\\|')}` : 'ok'} |`);
    return [
        `### Smoke check of ${base}: ${failed.length ? `${failed.length} of ${results.length} routes failed` : `all ${results.length} routes ok`}`,
        '', '| route | status | ms | attempts | result |', '|---|---|---|---|---|', ...rows, '',
    ].join('\n');
}
