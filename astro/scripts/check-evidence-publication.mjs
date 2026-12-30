// Read-only. Use a checkout of the deployed revision to validate its registry.
// A partial refresh may legitimately fail this whole-publication check.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicationAudit } from './lib/evidence-deployment.mjs';
import { evidenceRegistry, manifestDigest } from './lib/evidence-registry.mjs';
import { releaseReview, routeCoverage, saveReleaseReview } from './lib/evidence-release.mjs';
import { publicationHealth } from './lib/evidence-health.mjs';
import { livePublication, requireServedBuild } from './lib/live-publication.mjs';

// Keep the verifier current on rollback, but use the serving checkout's
// registry, test stubs and git history.
const root = resolve(process.env.FLAG_EVIDENCE_ASTRO_ROOT || fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(2);
const [file, requestedBuild, completedAt, output] = args;
const report = file === '--live' && completedAt === '--review';
if (report ? !output || args.length !== 4 : args.length > (file === '--live' ? 2 : 3)) {
    console.error('Use --live <app_version> --review <new-file.json> to save release recommendations.');
    process.exit(2);
}
const live = file === '--live' ? livePublication(root) : null;
const build = live?.build ?? requestedBuild;
const completed = live?.completed ?? Number(completedAt);
if (!file || !Number.isSafeInteger(completed) || completed <= 0 || !/^[a-f0-9]{40}-\d+$/.test(build ?? '')) {
    console.error('Usage: node scripts/check-evidence-publication.mjs (--live <app_version> [--review <new-file.json>] | <index.json> <app_version> <deploy-web-completed-ms>)');
    process.exit(2);
}
const registry = await evidenceRegistry(root);
const { FLAGS, FLAG_EVIDENCE } = registry;
const expected = Object.fromEntries(Object.keys(FLAGS).filter(name => FLAGS[name] === 'preview').map(name => {
    const manifest = FLAG_EVIDENCE[name];
    return [name, { routes: manifest.routes, manifestDigest: manifestDigest(manifest) }];
}));
const index = live?.index ?? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const { problems: issues, groups, unexpected, failures } = publicationAudit(index, build, expected, completed);
if (failures.measured.length) console.log('Failures measured on this deployment attempt', failures.measured);
if (failures.unverified.length) console.log('Failing cards unverified for this attempt', failures.unverified);
if (issues.length) console.log('Affected cards by cause (can overlap)',
    Object.fromEntries(Object.entries(groups).map(([key, names]) => [key, names.length])));
const routes = routeCoverage(index, expected, build);
console.log('Expected preview routes by served build', routes.totals);
if (routes.totals.missing) console.log('Missing route evidence by cause', routes.missing);
console.log('Distinct affected documents', routes.distinctAffectedRoutes, 'shared by multiple flags', routes.shared.length);
if (live && !report) live.verify();
const checkedAt = Date.now();
const health = publicationHealth(index, build, checkedAt, completed);
if (health.status !== 'matches latest deploy') {
    issues.push(health.status);
    console.log(health.reason, '· last full build', health.build, '· age limit', health.expiresAt ?? 'unknown');
}
if (live) {
    const revision = typeof index.commit === 'string' && /^[a-f0-9]{40}$/.test(index.commit) ? index.commit : 'unknown';
    console.log(`Published index at ${revision} with ${Object.keys(index.flags ?? {}).length} cards`);
    if (report || !issues.length) requireServedBuild(build, requestedBuild);
    if (report) {
        const review = releaseReview(live, registry, checkedAt, issues);
        saveReleaseReview(output, live, { ...review, cardIssues: { groups, unexpected } });
        console.log('Release proposals for review only', review.totals);
    }
    if (!issues.length) {
        const cards = Object.values(index.flags);
        for (const key of ['automated_state', 'E1', 'E2', 'E3', 'E4']) {
            const groups = Object.groupBy(cards, c => (key === 'automated_state' ? c[key] : c.statuses?.[key]) ?? 'unknown');
            console.log(key, Object.fromEntries(Object.entries(groups).map(([k, values]) => [k, values.length])));
        }
    }
}
console.log(`Production evidence for ${build}: ${Object.keys(expected).length} expected cards, ${issues.length} mismatches.`);
if (issues.length) {
    for (const message of issues) console.error(message);
    process.exitCode = 1;
}
