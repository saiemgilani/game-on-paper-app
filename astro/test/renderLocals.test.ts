import { expect, test } from 'vitest';
import { drainRenderTasks, renderLocals } from './helpers/renderLocals';

test('draining waits for work added while the first task settles', async () => {
    const { cfContext } = renderLocals();
    const settled: number[] = [];
    cfContext.waitUntil(Promise.resolve().then(() => {
        settled.push(1);
        cfContext.waitUntil(Promise.resolve().then(() => settled.push(2)));
    }));
    await drainRenderTasks();
    expect(settled).toEqual([1, 2]);
});

test('a background rejection fails the drain even if the page rendered', async () => {
    renderLocals().cfContext.waitUntil(Promise.reject(new Error('cache write failed')));
    await expect(drainRenderTasks()).rejects.toThrow('cache write failed');
});
