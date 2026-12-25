// The post-deploy smoke check's routes, grading and per-route run (scripts/smoke-check.mjs, run by
// .github/workflows/deploy.yml). The network comes in as functions, so test/smokeChecks.test.ts drives it without one.
import { isChallenge } from './flag-evidence-checks.mjs';

/** A page slower than this fails, unless its route sets its own `maxMs`. */
export const SMOKE_MAX_MS = 15_000;

/** The ESPN play-by-play a game page reads first on a cache miss (resources/espn.ts retrieveGamePage), the same URL. */
const espnPbp = (espnPath, id) => `https://cdn.espn.com/core/${espnPath}/playbyplay?gameId=${id}&xhr=1&render=false&userab=18`;

// Real public routes, one per kind of page, each with strings only the working page carries. The 404 and error
// pages answer with the title "Not Found" (no site suffix), so a full title tells a real page from them.
// ponytail: a page Workers Caching already holds proves the edge serves, not that the new build renders it; the
// uncached ones (/health, the scoreboards) and the API checks on the host cover the new code. A cache-busting
// preview load per route if a broken render ever ships behind a cached copy.
// `was`: the string a route's page carried before its title changed (ACC-2026-0243). A page cached before that deploy
// keeps it until it expires or is purged (purge-game-cache, tags=league-flip), so it passes, with a warning on the run;
// a page this deploy rendered fresh must carry the new one. Drop it on the next change to the route.
export const SMOKE_ROUTES = [
    { path: '/health', expect: '"status":"ok"' },
    // Both use the same canonical URL. A league title swapped by a bad cached copy must still fail.
    { path: '/glossary/', expect: '<title>College Football Advanced Stats Glossary:' },
    { path: '/nfl/glossary', expect: '<title>NFL Advanced Stats Glossary:' },
    { path: '/', expect: '<title>College Football Scores, Win Probability &amp; EPA per Play | Game on Paper</title>', was: '<title>College Football | Game on Paper</title>' },
    { path: '/nfl', expect: '<title>NFL Scores, Win Probability &amp; EPA per Play | Game on Paper</title>', was: '<title>NFL | Game on Paper</title>' },
    // A settled final per football league (the flag-evidence finals), never a live game: its processed payload is the
    // kept R2 copy, so the page needs nothing from ESPN but the play-by-play it reads first on a miss (`espn`, which
    // the run asks when the page fails). The scored title is GamePage's alone (routes/game.ts: the processed game
    // rendered), not the pregame or error page's; test/smokeChecks.test.ts rebuilds it with seo.ts gameTitle, so a
    // title change fails CI, not the deploy. Uncached it can wait on the API, hence the long limit.
    // ponytail: the score is ESPN's; if ESPN ever corrects one of these finals, update the title here.
    {
        path: '/game/401856682', maxMs: 60_000, espn: espnPbp('college-football', 401856682),
        expect: '<title>Ohio State 23, Texas 24 | Week 2 2026 EPA &amp; advanced box score | Game on Paper</title>',
    },
    {
        path: '/nfl/game/401772944', maxMs: 60_000, espn: espnPbp('nfl', 401772944),
        expect: '<title>Las Vegas 7, Denver 10 | Week 10 2025 EPA &amp; advanced box score | Game on Paper</title>',
    },
    { path: '/team/333', expect: '<title>Alabama Football Advanced Stats by Season', was: '<title>Alabama | EPA per play' },
    // Penn State 2019 has a "TEAM" row in its passing and rushing tables, which once emptied both. This cell is drawn by those two tables only.
    { path: '/year/2019/team/213', maxMs: 30_000, expect: '<td style="text-align: left;">Will Levis</td>' },
    { path: '/nfl/team/12', expect: '<title>Kansas City Chiefs Advanced Stats by Season', was: '<title>Kansas City | EPA per play' },
    { path: '/players/4837248?season=2025', expect: '<title>Quarterback Fernando Mendoza 2025 Stats', was: '<title>Quarterback Fernando Mendoza 2025 advanced stats' },
    { path: '/year/2025/teams/differential', expect: 'Net EPA per Play Team Rankings | Game on Paper</title>' },
    { path: '/year/2025/players/passing', expect: 'Passing EPA per Play Leaders | Game on Paper</title>' },
    { path: '/rankings', expect: 'College Football Rankings | Game on Paper</title>', was: 'College Football Rankings</title>' },
];

/** Cloudflare's answers for a page it rendered now, not one it held. */
const FRESH = new Set(['MISS', 'BYPASS', 'DYNAMIC', 'EXPIRED']);
/** A page that carries only its old title and may be a copy cached before the deploy. */
const heldOldTitle = (route, { body = '', headers = {} }) =>
    !!route.was && !body.includes(route.expect) && body.includes(route.was) && !FRESH.has(headers['cf-cache-status']);

/**
 * One answer graded: null when it passes, else what is wrong with it. `headers` has lower-cased names.
 * A Cloudflare challenge is named as one, since it says nothing about the deploy.
 */
export function gradeResponse(route, { status, ms, body = '', headers = {} }) {
    if (isChallenge({ status, headers, body })) return `Cloudflare challenged it (HTTP ${status}): is the CF_EVIDENCE_BYPASS secret still the skip rule's key?`;
    const want = route.status ?? 200;
    if (status !== want) return `HTTP ${status}, expected ${want}`;
    if (!body.includes(route.expect) && !heldOldTitle(route, { body, headers })) return `the page lacks ${JSON.stringify(route.expect)}`;
    const max = route.maxMs ?? SMOKE_MAX_MS;
    if (ms > max) return `slow: ${ms} ms, over the ${max} ms limit`;
    return null;
}

/**
 * What an ESPN outage makes of a game page: its 503 (a processor that could not fetch, routes/game.ts) or the
 * "Game Not Found" error page (no ESPN page at all, GameRoute.astro). A 200 "Game Unprocessable" (a payload that does
 * not render), a 500, a redirect, a Cloudflare challenge (whatever its status), a slow or missing answer is never ESPN's.
 */
function espnCanExplain(r) {
    if (r.problem?.startsWith('Cloudflare challenged')) return false;
    return r.status === 503 || (r.status === 200 && r.title === 'Game Not Found');
}

/**
 * null when ESPN answers `url` with the game (the header the page reads), else why not: the outage that excuses a
 * game page. ponytail: asked from the runner, not the Worker; ESPN's edge can block Worker egress alone (resources/
 * espn.ts relays a 403 through the API host), and then this sees ESPN up and the page's failure stands (a red smoke
 * that names a 503). Ask through the site if that ever turns a deploy red.
 */
export async function espnDown(url, fetchImpl = fetch) {
    try {
        const res = await fetchImpl(url, { headers: { 'user-agent': 'gop-smoke-check' }, signal: AbortSignal.timeout(15_000) });
        // a 403 or 429 refuses the asker (a runner's datacenter IP), it is not an outage: the page's failure stands
        if (res.status === 403 || res.status === 429) return null;
        if (!res.ok) return `HTTP ${res.status}`;
        // ESPN's HTML (a redirect to a scoreboard), an error object or another game in place of this one is no answer
        const header = JSON.parse(await res.text())?.gamepackageJSON?.header;
        const id = /[?&]gameId=(\d+)/.exec(url)?.[1];
        if (!header?.competitions?.[0] || (id && String(header.id) !== id)) return 'no game in the answer';
        return null;
    } catch (e) {
        return `${e?.name ?? 'error'} ${String(e?.message ?? e).slice(0, 80)}`;
    }
}

/** The pause before the one more try a game page gets once ESPN is seen answering. */
export const ESPN_RETRY_PAUSE_MS = 5_000;

/**
 * One route checked: up to `attempts` tries, `pauseMs` apart, passing on the first good answer (the first request
 * after a deploy can land on a cold isolate or before the new version reaches every colo). A route with `espn` that
 * still fails asks ESPN: down, and the failure is one ESPN explains, the route is skipped (named, not failed);
 * answering, the page gets one more try and its failure stands.
 * deps: `site(route)` -> { status, ms, body, headers } (throws on no answer), `espnDown(url)`, `wait(ms)`.
 * Returns { path, attempts, status, ms, problem, skipped, oldTitle, title, cache }.
 */
export async function checkRoute(route, { site, espnDown: down, wait, attempts = 3, pauseMs = 10_000 }) {
    /** @type {{path: string, attempts: number, status?: number | null, ms?: number | null,
     * problem?: string | null, oldTitle?: boolean, title?: string, cache?: string, skipped?: string}} */
    const r = { path: route.path, attempts: 0 };
    const attempt = async () => {
        r.attempts++;
        try {
            const got = await site(route);
            Object.assign(r, { status: got.status, ms: got.ms, problem: gradeResponse(route, got), oldTitle: heldOldTitle(route, got), title: /<title>([^<]{0,120})/.exec(got.body)?.[1], cache: got.headers?.['cf-cache-status'] });
        } catch (e) {
            Object.assign(r, { status: null, ms: null, oldTitle: false, title: undefined, cache: undefined, problem: `no answer: ${e?.name ?? 'error'} ${String(e?.message ?? e).slice(0, 120)}` });
        }
    };
    for (let i = 0; i < attempts; i++) {
        if (i) await wait(pauseMs);
        await attempt();
        if (!r.problem) return r;
    }
    if (!route.espn) return r;
    const why = await down(route.espn);
    if (why === null) {
        await wait(ESPN_RETRY_PAUSE_MS);
        await attempt();
    } else if (espnCanExplain(r)) {
        r.skipped = `ESPN is unavailable (${why}), so the page could not be checked: ${r.problem}`;
        r.problem = null;
    }
    return r;
}

/** The run's summary as a markdown table (the job summary). `results`: [{ path, status, ms, problem, skipped, attempts }]. */
export function smokeSummary(base, results) {
    const failed = results.filter((r) => r.problem);
    const skipped = results.filter((r) => r.skipped);
    const cell = (s) => s.replace(/\|/g, '\\|');
    const rows = results.map((r) => `| \`${r.path}\` | ${r.status ?? 'no answer'} | ${r.ms ?? ''} | ${r.attempts} | ${r.problem ? `FAIL: ${cell(r.problem)}` : r.skipped ? `SKIP: ${cell(r.skipped)}` : r.oldTitle ? 'ok, but a cached copy with its old title' : 'ok'} |`);
    const head = failed.length ? `${failed.length} of ${results.length} routes failed` : `all ${results.length - skipped.length} routes checked ok`;
    return [
        `### Smoke check of ${base}: ${head}${skipped.length ? `, ${skipped.length} skipped (ESPN unavailable)` : ''}`,
        '', '| route | status | ms | attempts | result |', '|---|---|---|---|---|', ...rows, '',
    ].join('\n');
}
