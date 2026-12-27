import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { redundantChecks } from './lib/flag-nesting.mjs';
import { selectedFlags, snapshot, weeklySummary } from './lib/flag-governance.mjs';

// Read the registry at the cutoff. Counting recent first-seen dates is
// inaccurate for short-lived names and switches that were reintroduced.
function previousRegistry() {
    const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
    const base = git('rev-list', '--first-parent', '-1', '--before=7 days ago', 'HEAD');
    if (!base) throw new Error('No revision from a week ago');
    const sources = git('ls-tree', '-r', '--name-only', base, '--', 'src/features/flags/states').split('\n').filter(Boolean);
    if (!sources.length) sources.push('src/utils/features.ts');
    const names = new Set(sources.flatMap(path => [...git('show', base + ':./' + path)
        .matchAll(/^\s*['"]([\w-]+)['"]:\s*['"](?:on|preview|off)['"]/gm)].map(m => m[1])));
    if (!names.size) throw new Error('Unable to read the previous registry');
    return names;
}

const report = JSON.parse(readFileSync(0, 'utf8'));
switch (process.argv[2]) {
    case 'snapshot': {
        const directory = new URL('../src/data/', import.meta.url);
        const temporary = new URL('flag-lifecycle.json.tmp', directory);
        mkdirSync(directory, { recursive: true });
        writeFileSync(temporary, JSON.stringify(snapshot(report, new Date().toISOString().slice(0, 10))));
        renameSync(temporary, new URL('flag-lifecycle.json', directory));
        break;
    }
    case 'weekly':
        console.log(weeklySummary(report, previousRegistry()));
        const issues = redundantChecks();
        console.log('## Repeated nested checks (' + issues.length + ')\n');
        for (const issue of issues) console.log('- `' + issue + '`');
        break;
    case 'draft':
        console.log(selectedFlags(report, process.env.FLAGS ?? '').join(' '));
        break;
    default:
        throw new Error('Choose snapshot, weekly or draft');
}
