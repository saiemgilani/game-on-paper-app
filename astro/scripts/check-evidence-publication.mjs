// Read-only. Use a checkout of the deployed revision to validate its registry.
// A partial refresh may legitimately fail this whole-publication check.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { publicationProblems } from './lib/evidence-deployment.mjs';
import { evidenceRegistry, manifestDigest } from './lib/evidence-registry.mjs';

const [file, build] = process.argv.slice(2);
if (!file || !/^[a-f0-9]{40}-\d+$/.test(build ?? '')) {
    console.error('Usage: node scripts/check-evidence-publication.mjs <index.json> <deploy-sha>-<run-id>');
    process.exit(2);
}
const { FLAGS, FLAG_EVIDENCE } = await evidenceRegistry(fileURLToPath(new URL('../', import.meta.url)));
const expected = Object.fromEntries(Object.keys(FLAGS).filter(name => FLAGS[name] === 'preview').map(name => {
    const manifest = FLAG_EVIDENCE[name];
    return [name, { routes: manifest.routes, manifestDigest: manifestDigest(manifest) }];
}));
const index = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const issues = publicationProblems(index, build, expected);
console.log(`Production evidence for ${build}: ${Object.keys(expected).length} expected cards, ${issues.length} mismatches.`);
if (issues.length) {
    for (const message of issues) console.error(message);
    process.exitCode = 1;
}
