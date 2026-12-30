// Offline audit of GitHub's four downloaded Lighthouse artifacts. Use
// independently observed run identifiers, never ones inferred from a shard.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceRegistry } from './lib/evidence-registry.mjs';
import { identity, shardPlan, shardSummary } from './lib/evidence-shards.mjs';

const [dir, commit, deploy, attempt, run, retry, ...extra] = process.argv.slice(2);
if (!dir || !retry || extra.length) {
    throw new Error('Usage: node scripts/check-evidence-shards.mjs <directory> <sha> <deploy-id> <deploy-attempt> <run-id> <run-attempt>');
}
const expected = identity(commit, {
    FLAG_EVIDENCE_DEPLOY_ID: deploy, FLAG_EVIDENCE_DEPLOY_ATTEMPT: attempt,
    GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: retry,
});
const { FLAGS, FLAG_EVIDENCE } = await evidenceRegistry(fileURLToPath(new URL('..', import.meta.url)));
const entries = Object.fromEntries(Object.keys(FLAGS).filter(f => FLAGS[f] === 'preview').map(f => [f, FLAG_EVIDENCE[f]]));
const plan = shardPlan(entries);
const reports = plan.map((_, i) => {
    const file = join(dir, 'lighthouse-' + retry + '-' + i, 'shard-' + i + '.json');
    return JSON.parse(readFileSync(file, 'utf8'));
});
console.log(JSON.stringify({ ...expected, ...shardSummary(plan, expected, reports, Date.now()) }));
