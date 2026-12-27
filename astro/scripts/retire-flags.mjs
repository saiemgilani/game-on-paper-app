// Run from astro/. Default to planning, and never accept a precomputed audit.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { retirementPlan } from './lib/flag-retirement.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(join(root, path), 'utf8');
const run = (command, args) => execFileSync(command, args, { cwd: root, encoding: 'utf8' });

function retire(args) {
    const apply = args.includes('--apply');
    const flags = args.filter(arg => arg !== '--dry-run' && arg !== '--apply');
    if ((apply && args.includes('--dry-run')) || !flags.length || flags.some(f => f.startsWith('-'))) {
        throw new Error('Usage: npm run flags:retire -- [--dry-run | --apply] <flag> ...');
    }
    if (apply && run('git', ['status', '--porcelain', '--', 'src']).trim()) {
        throw new Error('Commit or set aside source changes before applying a retirement');
    }
    const report = JSON.parse(run(process.execPath, ['scripts/flag-audit.mjs']));
    const edits = retirementPlan(report, flags, read, { dryRun: !apply });
    if (report.shallow) console.warn('Shallow history. Fetch complete history before applying.');
    for (const row of report.rows.filter(r => flags.includes(r.name))) {
        console.log(row.name, row.owner, row.stateSince, row.component, row.condition);
        if (row.ageDays < 30) console.warn(row.name, 'is inside the advisory 30-day observation period.');
    }
    // A test containing an override may need a new behavioural assertion. Never discard that coverage here.
    for (const path of readdirSync(join(root, 'test'), { recursive: true })) {
        if (!/\.[cm]?[jt]sx?$/.test(path)) continue;
        const text = read(join('test', path));
        if (flags.some(name => text.includes(name))) console.log('Review test:', path);
    }
    for (const [path, { before, after }] of edits) {
        console.log(apply ? 'Apply:' : 'Would change:', path, before.length - after.length, 'characters removed');
        if (read(path) !== before) throw new Error('File changed during planning: ' + path);
    }
    if (apply) {
        for (const [path, edit] of edits) writeFileSync(join(root, path), edit.after);
    }
    console.log('Review dynamic callers, access and cache policies, render parity and rollback before merging.');
}

try {
    retire(process.argv.slice(2));
} catch (error) {
    console.error(error.message);
    process.exitCode = 1;
}
