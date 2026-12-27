import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { redundantChecks } from './lib/flag-nesting.mjs';
import { selectedFlags, snapshot, weeklySummary } from './lib/flag-governance.mjs';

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
        console.log(weeklySummary(report));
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
