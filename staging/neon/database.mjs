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

async function invoke(env, binding, args) {
    if (env.STAGE !== 'synthetic' || env.HOST || env.WORKER || env.BILLING || !binding) {
        throw new Error('Isolated binding required');
    }
    const response = await binding.fetch('https://store.invalid/execute', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ run: env.RUN, args }),
    });
    if (response.status !== 200) throw new Error('Private store unavailable');
    return response.json();
}

export async function account(env, actor, operation, args = {}) {
    if (env.STORE === 'private-pg') return invoke(env, env.ACCOUNTS, [actor, operation, args]);
    const sql = client(env.HOST, 'gop_worker11', env.WORKER);
    const [row] = await sql`select gop_stage.request(
        ${env.RUN}, ${actor}, ${operation}, ${JSON.stringify(args)}::jsonb) as result`;
    return row.result;
}

export async function sessionAccount(env, session, operation, payload = {}) {
    if (env.STORE !== 'private-session') throw new Error('Private session required');
    const result = await invoke(env, env.ACCOUNTS, [session.email.split('@')[0], operation, payload, session.issuedS]);
    if (![200, 400, 403, 404, 409, 429, 503].includes(result?.status)) throw new Error('Missing session decision');
    return result;
}

export async function sync(env, actor, args) {
    return submit(env, actor, false, args);
}

export async function observe(env, actor, grant) {
    return (await submit(env, actor, true, grant)).status;
}

async function submit(env, actor, independent, payload) {
    const queued = ['private-pg', 'private-session'].includes(env.STORE)
        ? await invoke(env, env.PURCHASES, ['enqueue', actor, independent, payload])
        : (await client(env.HOST, 'gop_billing11', env.BILLING)`select gop_stage.enqueue(
            ${env.RUN}, ${actor}, ${independent}, ${JSON.stringify(payload)}::jsonb) as result`)[0].result;
    if (!queued.job) return queued;
    // The admission transaction is committed even if the next call never starts.
    for (const delay of [0, 50, 150]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        const delivery = await dispatch(env, queued.job);
        // Only explicit contention is retried. A transport failure escapes to
        // the caller and leaves recovery to the durable job and its receipt.
        if (delivery.status !== 503) return delivery;
    }
    return { status: 503 };
}

async function dispatch(env, job) {
    if (['private-pg', 'private-session'].includes(env.STORE)) return invoke(env, env.PURCHASES, ['dispatch', job]);
    const sql = client(env.HOST, 'gop_billing11', env.BILLING);
    const [row] = job === null ? await sql`select gop_stage.dispatch(${env.RUN}) as result`
        : await sql`select gop_stage.dispatch(${env.RUN}, ${job}) as result`;
    return row.result;
}

// Trusted staging runner only. A new process needs no in-memory delivery state.
export async function drainBilling(env, limit = 32) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('Invalid batch');
    const results = [];
    while (results.length < limit) {
        const result = await dispatch(env, null);
        if (!result || result.status === 503) break;
        results.push(result.status);
    }
    return results;
}
