// Read-only operator report. Keep verification and promotion in the existing release gates.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { publishedIndex } from './lib/live-publication.mjs';
import { rolloutReport } from './lib/rollout-report.mjs';

const [build, boards, schedule] = process.argv.slice(2);
if (!build || !boards || !schedule) {
    throw new Error('Usage: npm run rollout:report -- <app_version> <usage.jsonl> <credits.jsonl>');
}
function lines(path) {
    const file = readFileSync(path, 'utf8').trim();
    try { return file.split(/\r?\n/).map(line => JSON.parse(line)); }
    catch { throw new Error('Expected UTF-8 JSON Lines from the two NFL checks'); }
}
let index;
try {
    index = publishedIndex();
} catch {
    console.error('Published evidence unavailable. Verify the branch before rollout.');
}
const report = rolloutReport(build, index, lines(boards), lines(schedule)[0]);
const repo = '/repos/saiemgilani/game-on-paper-app';
function api(path) {
    return JSON.parse(execFileSync('gh', ['api', repo + path], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000,
    }));
}
function generation() {
    try {
        const file = api('/contents/python/CACHE_GENERATION?ref=' + build.split('-')[0]);
        const last = Buffer.from(file.content, 'base64').toString().trim().split(/\r?\n/).at(-1);
        if (/^\d+$/.test(last)) return Number(last);
    } catch { /* No guess from a local checkout. */ }
    return null;
}
function latest(name) {
    try {
        const run = api('/actions/workflows/' + name + '.yml/runs?branch=main&per_page=1').workflow_runs[0];
        return { result: run.conclusion ?? run.status, started: run.run_started_at, url: run.html_url };
    } catch { return null; }
}
const workflows = Object.fromEntries(['journey', 'flag-evidence', 'nfl-usage', 'deploy', 'audit']
    .map(name => [name, latest(name)]));
console.log(JSON.stringify({
    ...report, webCacheGeneration: generation(), workflows,
    privateChecks: ['rollout_fallbacks', 'web_vitals_by_page'],
}, null, 2));
