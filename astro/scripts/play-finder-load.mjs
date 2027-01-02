// Play Finder's load test (docs/play-finder-load-test.md): the page's one GraphQL document, for real team seasons, a few at a
// time, against the Data API. Read only. Run it from a machine that holds the key, outside a game window:
//
//   SDV_AUTH_TOKEN=... node scripts/play-finder-load.mjs --league cfb --season 2025
//
// It sends 30 requests at most (10 at each of 1, 5 and 10 at once, a different team each time) and stops at the first level that
// fails. A request costs 8 calls of the key's quota: 240 calls for a whole run. Exit 1 when a level fails.
//   --levels 1,5   other levels (10 at once is the most)     --base <url>   another API host
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/** The page's own document (src/features/playFinder/data.ts); test/playFinder.test.ts fails when the two differ. */
export const DOCUMENT = `query PlayFinder($league: League!, $season: Int!, $team: ID!) {
  games(league: $league, filter: { season: { eq: $season }, teamId: { eq: $team }, completed: { eq: true } }, orderBy: START_DATE_ASC, first: 25) {
    nodes {
      id week seasonType startDate neutralSite homeTeamId homeTeamName homeAbbreviation awayTeamId awayTeamName awayAbbreviation
      plays(first: 300) {
        nodes { number id period clock type text offenseTeamId down distance yardsToEndzone yardsGained homeScore awayScore scoringPlay isPass isRush isTurnover passerName rusherName receiverName epa wpBefore wpa }
        pageInfo { hasNextPage }
      }
    }
    pageInfo { hasNextPage }
  }
}`;

export const PER_LEVEL = 10;
const MAX_AT_ONCE = 10;
/** The page's own budget for a read. */
const TIMEOUT_MS = 20_000;
/** The slowest 95th percentile that passes, by how many run at once. */
export const limitMs = (atOnce) => (atOnce === 1 ? 2_000 : 5_000);

// ESPN team ids: 30 programs, 30 franchises
const TEAMS = {
    cfb: [61, 333, 130, 194, 2633, 228, 251, 99, 87, 213, 2, 57, 52, 30, 26, 264, 2483, 275, 356, 2294, 201, 245, 238, 145, 8, 127, 77, 254, 252, 2306],
    nfl: [9, 12, 2, 21, 25, 33, 8, 14, 26, 6, 1, 3, 4, 5, 7, 10, 11, 13, 15, 16, 17, 18, 19, 20, 22, 23, 24, 27, 28, 29],
};

/** What is wrong with one answer, or null. */
export function fault({ status, body }) {
    if (status !== 200) return `HTTP ${status}`;
    if (body?.errors) return `errors: ${body.errors[0]?.message ?? 'unknown'}`;
    const games = body?.data?.games;
    if (!Array.isArray(games?.nodes)) return 'no games list';
    if (games.nodes.length > 25 || games.pageInfo?.hasNextPage !== false) return 'more than 25 games';
    if (!games.nodes.length) return 'no games';
    const bad = games.nodes.findIndex((g) => !Array.isArray(g?.plays?.nodes) || g.plays.nodes.some((p) => p === null || typeof p !== 'object' || Array.isArray(p)));
    if (bad >= 0) return `game ${games.nodes[bad]?.id ?? bad + 1} has no list of plays`;
    const long = games.nodes.find((g) => g.plays.nodes.length > 300 || g.plays.pageInfo?.hasNextPage !== false);
    return long ? `game ${long.id} has more than 300 plays` : null;
}

export function percentile(values, p) {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

/** One level's line and whether it passed: every answer whole, and the 95th percentile under the limit. */
export function grade(atOnce, results) {
    const times = results.map((r) => r.ms);
    const faults = results.filter((r) => r.fault);
    const p95 = percentile(times, 0.95);
    return {
        atOnce, requests: results.length, faults: faults.map((r) => `team ${r.team}: ${r.fault}`), p50: percentile(times, 0.5), p95,
        maxPlays: Math.max(0, ...results.map((r) => r.plays)), maxKB: Math.round(Math.max(0, ...results.map((r) => r.bytes)) / 1024),
        pass: faults.length === 0 && p95 <= limitMs(atOnce),
    };
}

async function ask(base, token, league, season, team) {
    const started = performance.now();
    let status = 0, text = '', body = null, failure = null;
    try {
        const res = await fetch(`${base}/graphql`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'gop-play-finder-load' },
            body: JSON.stringify({ query: DOCUMENT, variables: { league: league.toUpperCase(), season, team: String(team) } }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        status = res.status;
        text = await res.text();
        body = JSON.parse(text);
    } catch (error) {
        // a refusal that is not JSON is still named by its status
        failure = status && status !== 200 ? null : error.name === 'TimeoutError' ? `no answer in ${TIMEOUT_MS / 1000} s` : error.message;
    }
    const games = body?.data?.games?.nodes;
    const plays = Array.isArray(games) ? games.reduce((n, g) => n + (Array.isArray(g?.plays?.nodes) ? g.plays.nodes.length : 0), 0) : 0;
    return { team, ms: Math.round(performance.now() - started), bytes: Buffer.byteLength(text), plays, fault: failure ?? fault({ status, body }) };
}

export async function runLevel(atOnce, teams, base, token, league, season) {
    const results = [], queue = [...teams];
    await Promise.all(Array.from({ length: atOnce }, async () => {
        for (let team = queue.shift(); team !== undefined; team = queue.shift()) results.push(await ask(base, token, league, season, team));
    }));
    return grade(atOnce, results);
}

async function main() {
    const { values } = parseArgs({ options: {
        league: { type: 'string', default: 'cfb' }, season: { type: 'string', default: '2025' }, levels: { type: 'string', default: '1,5,10' },
        base: { type: 'string', default: 'https://data.sportsdataverse.org/v1' },
    } });
    const token = process.env.SDV_AUTH_TOKEN?.trim();
    if (!token) throw new Error('SDV_AUTH_TOKEN required');
    if (!Object.hasOwn(TEAMS, values.league)) throw new Error('--league is cfb or nfl');
    const season = Number(values.season), levels = values.levels.split(',').map(Number);
    if (!Number.isInteger(season)) throw new Error('--season is a year');
    if (!levels.length || levels.length > 3 || levels.some((n) => !Number.isInteger(n) || n < 1 || n > MAX_AT_ONCE)) throw new Error(`--levels: up to three numbers from 1 to ${MAX_AT_ONCE}`);

    let next = 0;
    for (const atOnce of levels) {
        const teams = TEAMS[values.league].slice(next, next += PER_LEVEL);
        const g = await runLevel(atOnce, teams, values.base, token, values.league, season);
        console.log(`${values.league} ${season}, ${atOnce} at once: ${g.requests} requests, median ${g.p50} ms, p95 ${g.p95} ms (limit ${limitMs(atOnce)}), most plays ${g.maxPlays}, largest answer ${g.maxKB} KB: ${g.pass ? 'PASS' : 'FAIL'}`);
        for (const line of g.faults) console.log(`  ${line}`);
        if (!g.pass) { process.exitCode = 1; return; }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
