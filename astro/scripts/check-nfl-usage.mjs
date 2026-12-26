// Reuse the app's schedule and player-credit contract. Only the operator job
// looks up missing game IDs; the published flag evidence stays aggregate-only.
import { gunzipSync } from 'node:zlib';
import { monitorUsage, rawGameState } from './lib/usage-parity.mjs';

const token = process.env.SDV_AUTH_TOKEN;
const season = Number(process.argv[2]);
if (!token?.trim() || !Number.isInteger(season) || season < 1999 || season > 9999) {
    console.error('Set SDV_AUTH_TOKEN and supply an NFL season.');
    process.exit(2);
}

const api = 'https://data.sportsdataverse.org/v1/';
async function get(url) {
    if (!url.startsWith(api)) throw new Error('unexpected API');
    try {
        const response = await fetch(url, {
            headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(30_000),
        });
        return { status: response.status, body: response.ok ? await response.json() : null };
    } catch { return { status: null, body: null }; }
}

// Pin one revision per run. The raw CDN can still serve a scheduled record
// from the branch URL for several minutes after the scraper commits a final.
async function rawRevision() {
    try {
        const headers = new Headers({ Accept: 'application/vnd.github.sha' });
        if (process.env.GH_TOKEN) headers.set('Authorization', 'Bearer ' + process.env.GH_TOKEN);
        const response = await fetch('https://api.github.com/repos/sportsdataverse/nfl-raw/commits/main', {
            headers, redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        const sha = (await response.text()).trim();
        return response.ok && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
    } catch { return null; }
}

async function raw(gap, revision) {
    const { game } = gap;
    const root = `https://raw.githubusercontent.com/sportsdataverse/nfl-raw/${revision}/nfl/espn/raw`;
    try {
        const response = await fetch(`${root}/${season}/${game}.json.gz`, {
            redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) return 'HTTP ' + response.status;
        const bytes = await response.arrayBuffer();
        const data = JSON.parse(gunzipSync(Buffer.from(bytes), { maxOutputLength: 16 * 1024 * 1024 }).toString());
        return rawGameState(gap, data);
    } catch { return 'unavailable'; }
}

const { result, gaps } = await monitorUsage(api, season, get);
console.log(JSON.stringify(result));
if (result.status !== 'pass') process.exitCode = 1;
// Bound diagnostic traffic if a whole week or season is absent.
const revision = gaps.length ? await rawRevision() : null;
for (const gap of gaps.slice(0, 16)) {
    const state = revision ? await raw(gap, revision) : 'revision unavailable';
    const check = state === 'final with plays' ? 'credits and ingestion'
        : ['not final', 'no plays', 'HTTP 404'].includes(state) ? 'raw scrape' : 'verify sources';
    console.log(JSON.stringify({ season, game: gap.game, missingSides: gap.missingSides, revision, raw: state, check }));
}
if (gaps.length > 16) console.log(JSON.stringify({ remaining: gaps.length - 16 }));
