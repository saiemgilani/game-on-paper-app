import { Pool } from 'pg';

// Only the isolated test runner constructs pools. The Worker has no driver credentials.
export function privatePool(user, password, env = process.env) {
    const host = env.GOP_DO_STAGE_HOST ?? '', ca = env.GOP_DO_CA;
    if (env.NODE_ENV !== 'test' || env.GOP_STAGE_MODE || env.GOP_TRIAL_MODE !== 'private-do' ||
        !['gop_session11', 'gop_worker11', 'gop_billing11', 'gop_migrate11'].includes(user) || !password ||
        !/^private-pair-ha\d{2,4}-[a-f0-9]{10}-do-user-\d+-\d+\.[a-z]\.db\.ondigitalocean\.com$/.test(host) ||
        !ca?.startsWith('-----BEGIN CERTIFICATE-----')) throw new Error('Isolated private trial required');
    return new Pool({ host, port: 25060, database: 'gop_synthetic_ha', user, password,
        ssl: { ca, rejectUnauthorized: true }, max: user === 'gop_migrate11' ? 1 : 2,
        connectionTimeoutMillis: 5000, statement_timeout: 5000 });
}
