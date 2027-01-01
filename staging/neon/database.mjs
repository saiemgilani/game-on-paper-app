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
    const sql = client(env.HOST, 'gop_billing11', env.BILLING);
    const [row] = await sql`select gop_stage.sync(
        ${env.RUN}, ${actor}, ${JSON.stringify(args)}::jsonb) as result`;
    return row.result;
}

export async function observe(env, actor, grant) {
    const sql = client(env.HOST, 'gop_billing11', env.BILLING);
    const [row] = await sql`select gop_stage.observe(
        ${env.RUN}, ${actor}, ${JSON.stringify(grant)}::jsonb) as status`;
    return row.status;
}
