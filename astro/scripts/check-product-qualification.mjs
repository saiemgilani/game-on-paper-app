// Read-only operator report. Neither a promotion gate nor permission to publish.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { PREDICTION_LEAGUES, predictionPrefix } from '../src/utils/predictionScores.ts';
import { collegeRegularReport } from './lib/basketball-season-report.mjs';
import { expectedSeason } from './lib/flag-evidence-checks.mjs';
import { collegeWindows, finalRequests, readCollegeWindow, readFinal } from './lib/settlement-review.mjs';
import { assetText, inspect, paths } from './lib/install-shell.mjs';
import { coachAction, coachPublication, coachReport, compareSettlements, deploymentTimestamp, readCollegeMetadata, readSchedule, trackedSeason } from './lib/product-qualification.mjs';
import { basketballSources } from './lib/basketball-sources.mjs';
import { reviewNflProps, previewSources, projectionSources, sourceReview } from './lib/preview-sources.mjs';
import { footballSources } from './lib/football-sources.mjs';
import { gamebookIndex } from './lib/gamebook-review.mjs';

const run = promisify(execFile);
const cwd = fileURLToPath(new URL('../', import.meta.url));
const now = new Date();
// The deployed Worker's football season changes at build time, not request time.
const { values } = parseArgs({ options: {
    'gamebooks': { type: 'string' }, 'built-at': { type: 'string' }, 'verify-final': { type: 'string', multiple: true },
    'verify-college': { type: 'string', multiple: true },
} });
const requests = finalRequests(values['verify-final'] ?? []);
const windows = collegeWindows(values['verify-college'] ?? []);
if (!windows || (windows.size && requests?.length)) {
    console.error('Use --verify-college league/YYYY-MM-DD/YYYY-MM-DD once per league (mbb, wbb), up to 20 days each, without --verify-final.');
    process.exit(2);
}
if (!requests) {
    console.error('Use --verify-final league/ESPN_ID for up to 20 distinct public games.');
    process.exit(2);
}
const builtAt = deploymentTimestamp(values['built-at'], now);
if (!builtAt) {
    console.error('Pass --built-at with the deployed build timestamp in UTC.');
    process.exit(2);
}
let gamebooks;
if (values.gamebooks !== undefined) {
    try {
        gamebooks = gamebookIndex(JSON.parse(await readFile(values.gamebooks, 'utf8')), windows);
    } catch {
        console.error('Use --gamebooks with a valid local review file and matching --verify-college league windows.');
        process.exit(2);
    }
}
const token = process.env.SDV_AUTH_TOKEN;
const out = { asOf: now.toISOString(), builtAt: builtAt.toISOString(), predictions: [], college: [], timeline: [], assets: [] };
let code = 0;
function record(state) {
    if (state === 'unavailable') code = 2;
    if (state === 'missing' || state === 'mismatch') code = Math.max(1, code);
}

async function predictions() {
    const env = { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' };
    delete env.SDV_AUTH_TOKEN;
    for (const league of PREDICTION_LEAGUES) {
        const season = trackedSeason(league, now, builtAt);
        // Take the completed schedule first to minimize pending settlements
        // caused by reading an older KV snapshot. These reads are not atomic.
        const schedule = await readSchedule(get, league, season);
        let stage = 'wrangler';
        try {
            // Wrangler's listKVNamespaceKeys uses fetchListResultBase, following
            // result_info.cursor to exhaustion. A failed or oversized read throws.
            async function listKeys() {
                stage = 'wrangler';
                const { stdout } = await run(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'kv', 'key', 'list',
                    '--remote', '--binding', 'SESSION', '--prefix', predictionPrefix(league, season)],
                { cwd, env, timeout: 90_000, maxBuffer: 32 * 1024 * 1024 });
                stage = 'metadata';
                return JSON.parse(stdout);
            }
            const keys = await listKeys();
            const requested = await Promise.all(requests.filter(item => item.league === league).map(readFinal));
            const window = windows.get(league);
            const scoreboard = window ? await readCollegeWindow(window) : undefined;
            const scores = await compareSettlements(keys, league, season, schedule,
                () => readSchedule(get, league, season), requested, listKeys, scoreboard, gamebooks);
            if (scores.heldReview) record(scores.heldReview.state);
            for (const result of scores.finalReview ?? []) record(result.state);
            record(scores.inventory.state);
            out.predictions.push(scores);
            record(scores.state);
        } catch {
            // A subprocess error may contain raw KV metadata. Never print it.
            out.predictions.push({ league, season, state: 'unavailable', stage });
            record('unavailable');
        }
    }
}

async function get(path) {
    if (!token?.trim()) return { status: null, body: null };
    try {
        const res = await fetch('https://data.sportsdataverse.org/v1/' + path, {
            headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        return { status: res.status, lastModified: res.headers.get('last-modified'), body: res.ok || [400, 404].includes(res.status) ? await res.json() : null };
    } catch { return { status: null, body: null }; }
}

async function college() {
    const meta = await readCollegeMetadata(get);
    for (const league of ['mbb', 'wbb']) {
        const current = expectedSeason(league, now);
        const pair = [];
        for (const season of [current, current - 1]) {
            try {
                const report = coachReport(await collegeRegularReport(league, season, current, meta, get));
                pair.push(report);
                record(report.state);
            } catch {
                pair.push({ league, season, state: 'unavailable' });
                record('unavailable');
            }
        }
        const [latest, prior] = pair;
        let repeat = null, controlRepeat = null;
        if (latest.regular?.coach_seasons === 'missing' && latest.regular.ncaa_rapm === 'present') {
            try {
                const fresh = await readCollegeMetadata(get);
                repeat = coachReport(await collegeRegularReport(league, current, current, fresh, get));
                controlRepeat = coachReport(await collegeRegularReport(league, current - 1, current, fresh, get));
            } catch { /* An unavailable repeat must not identify a specific build gap. */ }
            if (coachAction(latest, prior, repeat, controlRepeat) === 'verify-sources') record('unavailable');
        }
        const action = coachAction(latest, prior, repeat, controlRepeat);
        out.college.push({ ...latest, action, publication: coachPublication(latest, prior, action), producerCoverage: 'unverified' }, prior);
    }
}

async function timeline() {
    try {
        const { stdout } = await run(process.execPath, ['scripts/check-team-epa.mjs'], { cwd, timeout: 150_000 });
        const rows = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
        for (const league of ['cfb', 'nfl']) {
            for (const window of ['season', 'postseason', 'crossover']) {
                if (!rows.some(row => row.league === league && row.window === window && row.games > 0)) throw new Error('Incomplete');
            }
        }
        out.timeline = rows;
    } catch {
        out.timeline = [{ state: 'unavailable', rerun: 'node scripts/check-team-epa.mjs' }];
        record('unavailable');
    }
}

// Compare the deployed install shell with this checkout, including the offline
// route to which Workers redirects /offline.html. Do not register a worker.
async function assets() {
    for (const [path, { file, types }] of Object.entries(paths)) {
        if (!file) continue;
        let state = 'unavailable', http = null, observation = null;
        try {
            const res = await fetch('https://gameonpaper.com' + path, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
            http = res.status;
            const source = assetText(await readFile(new URL('../public/' + file, import.meta.url)), types[0]);
            const text = assetText(await res.arrayBuffer(), res.headers.get('content-type'));
            const result = inspect(path, { status: http, headers: Object.fromEntries(res.headers), text }, source);
            observation = { result: result.state, csp: result.csp, ray: /^[a-f0-9]{16,32}-[A-Z]{3}$/i.test(result.ray) ? result.ray : null };
            if (['match', 'missing', 'mismatch'].includes(result.state)) state = result.state;
            if (result.state === 'wrong-type') state = 'mismatch';
        } catch { /* Keep blocked reads distinct from mismatched content. */ }
        out.assets.push({ path, state, http, observation });
        record(state);
    }
}

const [sources, projections, props, boards, football] = await Promise.all([previewSources(get), projectionSources(get), reviewNflProps(get), basketballSources(get),
    footballSources(get, trackedSeason('nfl', now, builtAt)), predictions(), college(), timeline(), assets()]);
out.previewSources = [...sources, ...projections, props, ...boards, ...football].map(sourceReview);
for (const source of out.previewSources) record(source.state);
out.manual = {
    install: out.assets.every(asset => asset.state === 'match') ? 'verify-on-devices'
        : out.assets.some(asset => asset.observation?.result === 'challenge') ? 'compare-edge-logs' : 'verify-assets',
    predictions: 'Review verified shortfalls by phase. Investigate team conflicts, reversals and excluded games before any claim. Minimums are advisory. No backfill or automatic launch.',
    settlements: 'Recheck beforeStart omissions and during-game await-schedule results after the next successful schedule load. Investigate other missing finals and score conflicts separately. Preserve the original forecasts.',
    college: 'After the season, prove at least 95% coach coverage at the producer and verify the explicitly built season.',
    timeline: 'Keep #147 in preview. Verify the series and totals on mobile and desktop before an owner decision.',
    devices: ['Android Chrome', 'iOS 16.4+ Home Screen'].map(platform => ({
        platform, state: 'unverified',
        checks: ['non-admin install and offline final', 'deny then grant with consent', 'follow and receive one final over repeated polls',
            'open correct game', 'unsubscribe and verify silence after revocation'],
    })),
};
console.log(JSON.stringify(out, null, 2));
process.exitCode = code;
