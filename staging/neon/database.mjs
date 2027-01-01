import { neon } from '@neondatabase/serverless';

// No generic URL, fallback database, shared bindings or automatic retry.
export function client(host, role, password) {
    if (!/^ep-[a-z0-9-]+\.c-\d+\.us-east-1\.aws\.neon\.tech$/.test(host)
        || !password || !['gop_worker11', 'gop_billing11', 'gop_migrate11'].includes(role)) {
        throw new Error('Dedicated staging credentials required');
    }
    // All HTTP calls are transaction-scoped. Schema installation stays on a separate direct connection.
    const endpoint = host.includes('-pooler.')
        ? host : host.replace('.c-', '-pooler.c-');
    const url = 'postgresql://' + role + ':' + encodeURIComponent(password) + '@' + endpoint + '/neondb';
    return neon(url, { fetchOptions: { redirect: 'manual', signal: AbortSignal.timeout(12000) } });
}

export async function account(env, actor, operation, args = {}) {
    const sql = client(env.HOST, 'gop_worker11', env.WORKER);
    const [row] = await sql`select gop_stage.request(
        ${env.RUN}, ${actor}, ${operation}, ${JSON.stringify(args)}::jsonb) as result`;
    return row.result;
}

export async function sync(env, actor, args) {
    return submit(env, actor, false, args);
}

export async function observe(env, actor, grant) {
    return (await submit(env, actor, true, grant)).status;
}

async function submit(env, actor, independent, payload) {
    const sql = client(env.HOST, 'gop_billing11', env.BILLING);
    const [row] = await sql`select gop_stage.enqueue(
        ${env.RUN}, ${actor}, ${independent}, ${JSON.stringify(payload)}::jsonb) as result`;
    if (!row.result.job) return row.result;
    // The admission transaction is committed even if the next call never starts.
    for (const delay of [0, 50, 150]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        const [delivery] = await sql`select gop_stage.dispatch(${env.RUN}, ${row.result.job}) as result`;
        // Only explicit contention is retried. A transport failure escapes to
        // the caller and leaves recovery to the durable job and its receipt.
        if (delivery.result.status !== 503) return delivery.result;
    }
    return { status: 503 };
}

// Trusted staging runner only. A new process needs no in-memory delivery state.
export async function drainBilling(env, limit = 32) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid batch');
    const results = [];
    while (results.length < limit) {
        const sql = client(env.HOST, 'gop_billing11', env.BILLING);
        const [row] = await sql`select gop_stage.dispatch(${env.RUN}) as result`;
        if (!row.result || row.result.status === 503) break;
        results.push(row.result.status);
    }
    return results;
}
