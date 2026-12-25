export function hasActiveRollout(runs) {
    return runs.some(run => ['requested', 'waiting', 'pending', 'queued', 'in_progress'].includes(run.status));
}

// A deploy often starts while the previous one's evidence is being queued.
// The recent run list is a scheduling hint only. Only a verified web job
// with complete smoke checks can displace the requested build and attempt.
export async function waitForRollout(expected, { active, latest, pause }, attempts = 20) {
    for (let minute = 0; minute < attempts && await active(); minute++) {
        await pause();
    }
    // A successor can finish while GitHub is assigning this job a runner.
    // Verify even an idle queue before taking a shared measurement slot.
    const deployed = await latest();
    return deployed.build === expected.build && String(deployed.attempt) === expected.attempt
        ? null : deployed;
}
