// Run from astro with SDV_AUTH_TOKEN. No browser, KV, writes, or response bodies in output.
import { checkUsage } from './lib/usage-parity.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { evidenceRegistry } from './lib/evidence-registry.mjs';
import { LUCK_SAMPLES, checkSample, compareLuckBoards } from './lib/evidence-samples.mjs';

const token = process.env.SDV_AUTH_TOKEN;
if (!token) throw new Error('SDV_AUTH_TOKEN required');
const { FLAG_EVIDENCE } = await evidenceRegistry(fileURLToPath(new URL('../', import.meta.url)));
const api = 'https://data.sportsdataverse.org/v1/';
const spec = 'https://data.sportsdataverse.org/openapi.json';
const fixtures = JSON.parse(readFileSync(new URL('../test/fixtures/cfb-luck.json', import.meta.url), 'utf8')).data;

async function get(url) {
    if (url !== spec && !url.startsWith(api)) throw new Error('unexpected API');
    try {
        const response = await fetch(url, {
            headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json().catch(() => null) };
    } catch { return { status: null, body: null }; }
}

const [meta, schema] = await Promise.all([get(api + 'meta'), get(spec)]);
const flags = ['cfb-luck', 'cfb-player-war', 'nfl-team-breakdowns', 'nfl-special-teams-phase', 'nfl-props'];
for (const flag of flags) {
    const samples = flag === 'cfb-luck' ? LUCK_SAMPLES : FLAG_EVIDENCE[flag]?.samples;
    if (!samples?.length) throw new Error('missing release samples for ' + flag);
    for (const sample of samples) {
        const stamp = meta.body?.datasets?.[sample.read.replace('/', '.')];
        const stamped = meta.status === 200 && typeof stamp === 'string' && Number.isFinite(Date.parse(stamp));
        const listed = schema.status === 200 && schema.body?.paths ? Object.hasOwn(schema.body.paths, '/v1/' + sample.read) : null;
        const result = await checkSample(api, sample, get);
        const parity = flag === 'cfb-luck' ? await compareLuckBoards(api, sample, fixtures[sample.season], get) : undefined;
        const passed = listed === true && stamped && result.status === 'pass' && (!parity || parity.matched);
        console.log(JSON.stringify({ flag, passed, listed, ingested: stamped ? stamp : null, ...result, parity }));
        if (!passed) process.exitCode = 1;
    }
}

// Keep the postseason control even after the regular-season rebuild.
for (const season of [2025, 2026]) {
    const result = await checkUsage(api, season, get);
    const passed = result.status === 'pass';
    console.log(JSON.stringify({ flags: ['usage-leaderboard', 'player-profile-tiles'], passed, ...result }));
    if (!passed) process.exitCode = 1;
}
