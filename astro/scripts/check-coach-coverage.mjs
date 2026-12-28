import { readFile } from 'node:fs/promises';
import { coachCoverage } from './lib/coach-coverage.mjs';

try {
    const [report, log] = process.argv.slice(2);
    if (!report || !log || process.argv.length !== 4) throw new Error();
    const results = coachCoverage(JSON.parse(await readFile(report, 'utf8')), await readFile(log, 'utf8'));
    console.log(JSON.stringify(results, null, 2));
    process.exitCode = results.some(r => r.state === 'unavailable') ? 2
        : results.every(r => r.state === 'counts-agree') ? 0 : 1;
} catch {
    console.error('Supply a valid qualification JSON file and the producer summary log.');
    process.exitCode = 2;
}
