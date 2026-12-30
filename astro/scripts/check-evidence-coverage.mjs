import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { coverage, matchesDetails } from './lib/staged-coverage.mjs';

const [published, source, revision, selection] = process.argv.slice(2);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const run = read(source);
const { missing, mismatched } = coverage(read(published), run, revision, !!selection?.trim());
for (const [name, entry] of Object.entries(run.flags)) {
    const card = read(join(dirname(published), name, 'evidence.json'));
    const measured = read(join(dirname(source), name, 'evidence.json'));
    if (!matchesDetails(name, entry, card, measured)) mismatched.push(name);
}
if (missing.length) console.log('Missing preview cards', missing.join(', '));
if (mismatched.length) console.log('Mismatched cards', mismatched.join(', '));
// A manual partial refresh owns only the selected cards.
if (mismatched.length || (missing.length && !selection?.trim())) process.exitCode = 1;
