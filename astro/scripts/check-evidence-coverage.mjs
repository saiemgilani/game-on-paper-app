import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { coverage } from './lib/evidence-coverage.mjs';

const [published, source, revision, selection] = process.argv.slice(2);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const run = read(source);
const { missing, mismatched } = coverage(read(published), run, revision, !!selection?.trim());
for (const [name, entry] of Object.entries(run.flags)) {
    const card = read(join(dirname(published), name, 'evidence.json'));
    if (card.flag !== name || card.commit !== revision || card.generated_at !== entry.generated_at
        || card.verdict_digest !== entry.verdict_digest) mismatched.push(name);
}
if (missing.length) console.log('Missing preview cards', missing.join(', '));
if (mismatched.length) console.log('Mismatched cards', mismatched.join(', '));
// A manual partial refresh owns only the selected cards.
if (mismatched.length || (missing.length && !selection?.trim())) process.exitCode = 1;
