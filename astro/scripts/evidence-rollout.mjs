import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { githubRead, latestDeployment } from './lib/live-publication.mjs';
import { waitForRollout } from './lib/evidence-rollout.mjs';

const expected = { build: process.env.EXPECTED_BUILD, attempt: process.env.EXPECTED_ATTEMPT };
const summary = message => appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n');
const active = () => {
    const path = 'repos/saiemgilani/game-on-paper-app/actions/workflows/deploy.yml/runs?branch=main&per_page=10';
    const runs = JSON.parse(githubRead([path])).workflow_runs;
    return runs.some(run => ['pending', 'queued', 'in_progress'].includes(run.status));
};

try {
    const next = await waitForRollout(expected, {
        active, latest: latestDeployment,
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
