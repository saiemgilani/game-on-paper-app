// Offline only. Never echo the report, filename, error body or game IDs.
import { readFile } from 'node:fs/promises';
import { collegeHolds } from './lib/college-holds.mjs';

try {
    if (process.argv.length !== 3) throw new Error();
    const report = JSON.parse((await readFile(process.argv[2], 'utf8')).replace(/^\uFEFF/, ''));
    const leagues = collegeHolds(report);
    console.log(JSON.stringify(leagues, null, 2));
    process.exitCode = leagues.some(r => r.state === 'unavailable') ? 2 : leagues.some(r => r.state === 'held') ? 1 : 0;
} catch {
    console.error('Pass one local qualification JSON file with both college windows.');
    process.exitCode = 2;
}
