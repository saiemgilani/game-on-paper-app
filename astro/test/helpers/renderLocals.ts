import { afterEach } from 'vitest';

const pending = new Set<Promise<unknown>>();

export async function drainRenderTasks() {
    // A task may schedule another task while settling.
    const failures: unknown[] = [];
    while (pending.size) {
        const batch = Array.from(pending);
        pending.clear();
        const results = await Promise.allSettled(batch);
        for (const result of results) if (result.status === 'rejected') failures.push(result.reason);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Render tasks failed');
}

afterEach(drainRenderTasks);

/** Supply the Worker binding that Astro's test container does not install. */
export function renderLocals(overrides: Partial<App.Locals> = {}): App.Locals {
    return {
        cfContext: {
            props: {},
            get exports(): never { throw new Error('Worker exports unavailable in a component render'); },
            get tracing(): never { throw new Error('Worker tracing unavailable in a component render'); },
            passThroughOnException() {},
            abort(reason?: unknown) { throw reason ?? new Error('Worker aborted'); },
            waitUntil(task: Promise<unknown>) {
                pending.add(task);
                // Attach a handler immediately. drainRenderTasks surfaces failures to Vitest.
                void task.catch(() => {});
            },
        },
        ...overrides,
    };
}
