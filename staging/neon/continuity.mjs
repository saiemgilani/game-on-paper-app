// Operator-only local workerd exercise. No operator credential or deployment.
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';
import { client } from './database.mjs';
import { bundle, cookies, runtime } from './runtime.mjs';

export function classify(status, data, expected) {
    if (status === 503 && data && !Array.isArray(data)
        && typeof data === 'object' && Object.keys(data).length === 0) return 'unavailable';
    if (status !== 200 || data?.profile?.name !== expected || data.used !== 1
        || data.access?.tier !== 'plus') throw new Error('Unexpected fixture response');
    return 'ok';
}

export async function exercise(env, actors, seconds, readers = 8) {
    if (env.GOP_STAGE_MODE !== 'synthetic' || !env.GOP_STAGE_PROJECT || !env.GOP_STAGE_BRANCH
        || ![4, 8].includes(readers) || !Number.isInteger(seconds) || seconds < 1 || seconds > 240
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(env.GOP_STAGE_RUN)
        || !Array.isArray(actors) || actors.length !== 2 || new Set(actors).size !== 2
        || !actors.every(a => /^fixture-[a-f0-9]{32}$/.test(a))) throw new Error('Invalid exercise');
    const { GOP_STAGE_HOST: host, GOP_STAGE_WORKER: password, GOP_STAGE_RUN: run } = env;
    const sql = client(host, 'gop_worker11', password);
    const [identity] = await sql`select current_setting('neon.project_id') as project,
        current_setting('neon.branch_id') as branch, current_user as role`;
    if (identity.project !== env.GOP_STAGE_PROJECT || identity.branch !== env.GOP_STAGE_BRANCH
        || identity.role !== 'gop_worker11') throw new Error('Wrong staging target');
    const key = randomBytes(32).toString('hex');
    const { mintProCookie } = await cookies();
    const headers = await Promise.all(actors.map(async a => ({
        Cookie: 'gop_pro=' + await mintProCookie(a + '@example.invalid', key),
    })));
    const worker = runtime(await bundle(), {
        STAGE: 'synthetic', STORE: 'neon', HOST: host, WORKER: password, RUN: run, COOKIE: key,
    });
    try {
        await worker.ready;
        const until = performance.now() + seconds * 1000;
        async function reader(index) {
            const expected = index ? 'Synthetic B' : 'Synthetic A';
            while (performance.now() < until) {
                const start = performance.now();
                const r = await worker.dispatchFetch('https://fixture.invalid/me', { headers: headers[index] });
                if (!r.headers.get('cache-control')?.includes('no-store')) throw new Error('Cacheable result');
                const result = classify(r.status, await r.json(), expected);
                console.log(JSON.stringify({ at: Date.now(), result, ms: Math.round(performance.now() - start) }));
                await pause(Math.max(0, readers * 100 - (performance.now() - start)));
            }
        }
        const outcomes = await Promise.allSettled(Array.from({ length: readers }, (_, i) => reader(i % 2)));
        if (outcomes.some(o => o.status === 'rejected')) throw new Error('Reader failed');
    } finally {
        await worker.dispose();
    }
}
