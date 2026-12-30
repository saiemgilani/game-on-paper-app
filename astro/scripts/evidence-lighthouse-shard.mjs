// Production deploys only. No Data API credentials, account session or publish token.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deploymentTracker } from './lib/evidence-deployment.mjs';
import { measurePaths } from './lib/evidence-lighthouse.mjs';
import { evidenceRegistry } from './lib/evidence-registry.mjs';
import { BASE, RUNS, identity, sample, shardDeadline, shardPlan } from './lib/evidence-shards.mjs';
import { loadChromium } from './lib/browser.mjs';
import { mintPreviewCookie } from './lib/journey.mjs';

const started = Date.now();
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const key = identity(commit);
const index = Number(process.argv[2]);
const bypass = process.env.FLAG_EVIDENCE_BYPASS?.trim();
if (!bypass || !process.env.ADMIN_PASS) throw new Error('Production preview is unavailable');
const { FLAGS, FLAG_EVIDENCE } = await evidenceRegistry(fileURLToPath(new URL('..', import.meta.url)));
const entries = Object.fromEntries(Object.keys(FLAGS).filter(f => FLAGS[f] === 'preview').map(f => [f, FLAG_EVIDENCE[f]]));
const paths = shardPlan(entries)[index];
if (!paths) throw new Error('Invalid shard index');

let conflict;
const deployment = deploymentTracker(commit, BASE, ({ route, reason }) => {
    conflict = { path: route, reason };
}, process.env.FLAG_EVIDENCE_DEPLOY_ID);
const timing = new Map();
const cookies = [['gop_preview', mintPreviewCookie(process.env.ADMIN_PASS)], ['gop_evidence', bypass]]
    .map(([name, value]) => ({ name, value, url: BASE, httpOnly: true, secure: true, sameSite: 'Lax' }));
const result = await measurePaths(paths, {
    chromium: await loadChromium(), cookies, deployment, base: BASE, runs: RUNS,
    timing: (_, path, start) => timing.set(path, Date.now() - start),
    retries: 2, backoff: attempt => new Promise(resolve => setTimeout(resolve, 5000 * 3 ** attempt)),
    shard: true, deadline: shardDeadline(started, process.env.SHARD_START_MS),
});
const samples = paths.map(path => sample(path, result[path], timing.get(path)));
deployment.forRoutes(samples.filter(row => !row.retry).map(row => row.path));
const report = { ...key, index, started, ...(conflict ? { conflict } : { samples }) };
writeFileSync(process.argv[3], JSON.stringify(report), { flag: 'wx' });
