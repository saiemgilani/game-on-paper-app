import { expect, test } from 'vitest';
import { drainRenderTasks, renderLocals } from './helpers/renderLocals';

test('render tasks settle, including work scheduled by other tasks', async () => {
    const { cfContext } = renderLocals();
    const events: number[] = [];
    cfContext.waitUntil(Promise.resolve().then(() => {
        events.push(1);
        cfContext.waitUntil(Promise.resolve().then(() => events.push(2)));
    }));
    await drainRenderTasks();
    expect(events).toEqual([1, 2]);
});

test('render failures reach the test', async () => {
    renderLocals().cfContext.waitUntil(Promise.reject(new Error('failed')));
    await expect(drainRenderTasks()).rejects.toThrow('failed');
});
