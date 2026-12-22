// Reuse the app's schedule and player-credit contract. Only the operator job
// looks up missing game IDs; the published flag evidence stays aggregate-only.
import { gunzipSync } from 'node:zlib';
import { checkUsage } from './lib/usage-parity.mjs';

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

async function raw(game) {
    const root = 'https://raw.githubusercontent.com/sportsdataverse/nfl-raw/main/nfl/espn/raw';
    try {
        const response = await fetch(`${root}/${season}/${game}.json.gz`, {
            redirect: 'error', signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) return 'HTTP ' + response.status;
        const bytes = await response.arrayBuffer();
        const data = JSON.parse(gunzipSync(Buffer.from(bytes), { maxOutputLength: 16 * 1024 * 1024 }).toString());
        if (String(data.header?.id) !== game) return 'wrong game';
        const complete = data.header?.competitions?.[0]?.status?.type?.completed;
        if (complete !== true) return 'not final';
        return Array.isArray(data.plays) && data.plays.length ? 'final with plays' : 'no plays';
    } catch { return 'unavailable'; }
}

const gaps = [];
const result = await checkUsage(api, season, get, game => gaps.push(game));
console.log(JSON.stringify(result));
if (result.status !== 'pass') process.exitCode = 1;
// Bound diagnostic traffic if a whole week or season is absent.
for (const game of gaps.slice(0, 16)) console.log(JSON.stringify({ season, game, raw: await raw(game) }));
if (gaps.length > 16) console.log(JSON.stringify({ remaining: gaps.length - 16 }));
