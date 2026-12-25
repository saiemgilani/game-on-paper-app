import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { deployments, githubReadUntil } from './lib/live-publication.mjs';
import { hasActiveRollout, waitForRollout } from './lib/evidence-rollout.mjs';

const expected = { build: process.env.EXPECTED_BUILD, attempt: process.env.EXPECTED_ATTEMPT };
const summary = message => appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
// Include queue polls, pauses and both history scans in one 25-minute window.
const read = githubReadUntil(performance.now() + 25 * 60_000);
const active = () => {
    const path = 'repos/saiemgilani/game-on-paper-app/actions/workflows/deploy.yml/runs?branch=main&per_page=10';
    const runs = JSON.parse(read([path])).workflow_runs;
    return hasActiveRollout(runs);
};

try {
    const next = await waitForRollout(expected, {
        active, latest: () => deployments(1, read)[0],
        pause: () => sleep(60_000),
    });
    if (next) {
        summary(`Superseded before measurement. ${expected.build} attempt ${expected.attempt} → ${next.build} attempt ${next.attempt}.`);
        appendFileSync(process.env.GITHUB_OUTPUT, 'replacement=' + JSON.stringify(next) + '\n');
    }
} catch {
    // An unavailable hint never bypasses the existing measurement and publication checks.
    summary('Rollout queue could not be verified. Continuing with normal deployment checks.');
}
