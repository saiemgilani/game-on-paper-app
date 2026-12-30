// Read the published branch again, including when measurement stopped early.
import { appendFileSync } from 'node:fs';
import { latestDeployment, publishedIndex } from './lib/live-publication.mjs';
import { publicationHealth, publicationOutcome } from './lib/evidence-health.mjs';

const { GITHUB_STEP_SUMMARY, PUBLICATION_RESULT = 'unknown', JOB_RESULT = 'local check' } = process.env;
const { build: latest, attempt, completed } = latestDeployment();
const report = publicationHealth(publishedIndex(), latest, Date.now(), completed);
const outcome = publicationOutcome(PUBLICATION_RESULT, JOB_RESULT, report);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'publication=' + outcome + '\n');
const action = 'Check the replacement run and superseded.json. If no full run is pending, dispatch flag-evidence on main with flags blank. Verify the live index against app_version before promotion.';
const lines = [
    '### Flag evidence publication — ' + outcome,
    '',
    '- Measurement job — ' + JOB_RESULT,
    '- Publication — ' + PUBLICATION_RESULT,
    '- Published index — ' + report.status,
    '- Latest successful deployment — `' + latest + '` attempt ' + attempt,
    '- Last full production build — `' + report.build + '`',
    '- Measurement time (oldest card for legacy indexes) — ' + report.timestamp,
];
if (report.status !== 'matches latest deploy') {
    lines.push('- Reason — ' + report.reason);
    if (report.expiresAt) lines.push('- Full measurement age limit — ' + report.expiresAt);
    lines.push('', action);
    console.log('::' + (report.stale ? 'error' : 'warning') + '::Published index is ' + report.status + '. ' + action);
}
if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
console.log(lines.join('\n'));
if (report.stale) process.exitCode = 1;
