export function hasActiveRollout(runs) {
    return runs.some(run => ['requested', 'waiting', 'pending', 'queued', 'in_progress'].includes(run.status));
}

// An uncertain result falls back to the workflow's normal production verifier.
// Build IDs identify deployments, not their order (reruns retain the same ID).
function pin(record) {
    const match = typeof record?.build === 'string' && /^([a-f0-9]{40})-([1-9]\d*)$/.exec(record.build);
    const attempt = Number(record?.attempt);
    if (!match || !Number.isSafeInteger(Number(match[2])) || !Number.isSafeInteger(attempt) ||
        attempt < 1 || (record.attempt !== attempt && record.attempt !== String(attempt))) {
        throw new Error('Unverified rollout identity');
    }
    return { run: match[2], attempt };
}

// A deploy often starts while the previous one's evidence is being queued.
// The recent run list is a scheduling hint only. Only a verified web job
// with complete smoke checks can displace the requested build and attempt.
export async function waitForRollout(expected, { active, latest, pause }, attempts = 20) {
    const requested = pin(expected);
    let remaining = attempts;
    const settle = async (busy) => {
        while (busy && remaining > 0) {
            await pause();
            remaining--;
            busy = remaining > 0 && await active();
        }
        // A successor can finish while GitHub is assigning this job a runner.
        // Verify even an idle queue before taking a shared measurement slot.
        const deployed = await latest();
        const observed = pin(deployed);
        if (deployed.success !== true || !Number.isSafeInteger(deployed.completed) || deployed.completed <= 0) {
            throw new Error('Unverified deployment completion');
        }
        if (observed.run !== requested.run) return deployed;
        if (deployed.build !== expected.build || observed.attempt < requested.attempt) {
            throw new Error('Inconsistent deployment history');
        }
        return observed.attempt === requested.attempt ? null : deployed;
    };
    const replacement = await settle(remaining > 0 && await active());
    // Paging deployment history can take long enough for the next rollout to
    // start. Recheck once before launching four browsers. Share the original
    // wait budget and never suppress measurement on queue activity alone.
    if (replacement || remaining <= 0 || !await active()) return replacement;
    return settle(true);
}
