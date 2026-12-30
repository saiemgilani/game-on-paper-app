import { expect, test, vi } from 'vitest';
import { deployments, githubReadUntil, resolveDeployments } from '../scripts/lib/live-publication.mjs';
import { hasActiveRollout, waitForRollout } from '../scripts/lib/evidence-rollout.mjs';
import captured from './fixtures/flag-evidence/deploy-completions-2026-12-22.json';

test('a requested run is already a deployment in flight', () => {
    expect(hasActiveRollout(captured.map(c => c.run))).toBe(false);
    for (const status of ['requested', 'waiting', 'pending', 'queued', 'in_progress']) {
        expect(hasActiveRollout([captured[0].run, { status }])).toBe(true);
    }
});

const [current, previous] = resolveDeployments(captured.map(c => c.run),
    (run: { id: number }) => captured.find(c => c.run.id === run.id)!.jobs, 2);
const expected = { build: previous.build, attempt: String(previous.attempt) };

test('an idle queue does not wait, but the requested deployment may already have been replaced', async () => {
    const pause = vi.fn(), active = () => false;
    expect(await waitForRollout(expected, { active, latest: () => previous, pause })).toBeNull();
    expect(await waitForRollout(expected, { active, latest: () => current, pause })).toEqual(current);
    expect(pause).not.toHaveBeenCalled();
});

test('only a verified replacement suppresses the earlier measurement', async () => {
    const active = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
    const pause = vi.fn();
    expect(await waitForRollout(expected, { active, latest: () => current, pause })).toEqual(current);
    expect(pause).toHaveBeenCalledTimes(2);
    const retry = { ...previous, attempt: previous.attempt + 1 };
    expect(await waitForRollout(expected, { active: () => true, latest: () => retry, pause }, 1)).toEqual(retry);
});

test('a rollout starting during history pagination is verified before the browsers launch', async () => {
    // Actions run 51768972333. Deploy 51769067516 started 2s into the 20s
    // settle step. GitHub reported it complete at 10:26:08 UTC.
    let time = Date.parse('2026-12-25T10:16:26Z');
    const start = Date.parse('2026-12-25T10:16:28Z');
    const end = Date.parse('2026-12-25T10:26:08Z');
    const active = () => time >= start && time < end;
    const latest = vi.fn(() => {
        time += 20_000;
        return time < end ? previous : current;
    });
    const pause = vi.fn(() => { time += 60_000; });
    expect(await waitForRollout(expected, { active, latest, pause })).toEqual(current);
    expect(latest).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledTimes(10);
});

test('a late queue entry shares the original budget and cannot displace a verified build', async () => {
    const active = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValue(true);
    const pause = vi.fn(), latest = vi.fn(() => previous);
    expect(await waitForRollout(expected, { active, latest, pause }, 3)).toBeNull();
    expect(pause).toHaveBeenCalledTimes(3);
    expect(latest).toHaveBeenCalledTimes(2);
});

test('the advisory deadline covers individual job lookups on a second history scan', async () => {
    let elapsed = 110_000; // First history scan.
    const exec = vi.fn(() => {
        elapsed += 110_000;
        return JSON.stringify(captured[0].run);
    });
    const read = githubReadUntil(25 * 60_000, () => elapsed, exec);
    const active = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const latest = vi.fn().mockReturnValueOnce(previous).mockImplementation(() => deployments(1, read)[0]);
    await expect(waitForRollout(expected, {
        active, latest, pause: () => { elapsed += 60_000; },
    })).rejects.toThrow('Rollout lookup budget exhausted');
    expect(exec).toHaveBeenCalledTimes(1);
    expect(elapsed).toBeLessThan(25 * 60_000);
});

test('a stalled or cancelled successor never causes the current rollout to be skipped', async () => {
    const pause = vi.fn();
    expect(await waitForRollout(expected, { active: () => true, latest: () => previous, pause })).toBeNull();
    expect(pause).toHaveBeenCalledTimes(20);
    expect(await waitForRollout(expected, {
        active: vi.fn().mockReturnValueOnce(true).mockReturnValue(false),
        latest: () => previous, pause,
    })).toBeNull();
});

const observe = (next: typeof previous) => ({ active: () => false, latest: () => next, pause: vi.fn() });

test('the same verified attempt is stable across environment strings and history numbers', async () => {
    expect(await waitForRollout(previous, observe(previous))).toBeNull();
    expect(await waitForRollout(expected, observe(previous))).toBeNull();
});

test.each(['', '0', '-1', '01', '1.0', '9007199254740992'])('a malformed attempt %j cannot suppress a measurement', async attempt => {
    await expect(waitForRollout({ ...expected, attempt }, observe(current))).rejects.toThrow('identity');
});

test('a rerun cannot be displaced by its previous attempt or a different SHA on its own run', async () => {
    const retry = { ...previous, attempt: previous.attempt + 1 };
    await expect(waitForRollout(retry, observe(previous))).rejects.toThrow('Inconsistent');
    const build = '0'.repeat(40) + previous.build.slice(40);
    await expect(waitForRollout(expected, observe({ ...previous, build }))).rejects.toThrow('Inconsistent');
});

test('reject partial or unsuccessful replacement records from a changed history response', async () => {
    for (const patch of [{ success: false }, { completed: NaN }, { completed: 0 }, { build: 'unknown' }]) {
        await expect(waitForRollout(expected, observe({ ...current, ...patch }))).rejects.toThrow('Unverified');
    }
});
