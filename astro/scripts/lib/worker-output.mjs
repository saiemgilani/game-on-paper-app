import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const workerOutput = '.cloudflare/output/v1/workers/default';

// Lighthouse can compare an adapter 15 head to an adapter 14 base.
export function clientAssets(root) {
    const assets = join(root, workerOutput, 'assets');
    if (existsSync(assets)) return assets;
    return existsSync(join(root, 'dist/client')) ? join(root, 'dist/client') : join(root, 'dist');
}

// Only edit the local preview manifest, never the deployment configuration.
export function configurePreview(root, pythonUrl, capFixture = false, localOwner = undefined) {
    const output = join(root, workerOutput, 'worker.config.json');
    const modern = existsSync(output);
    const file = modern ? output : join(root, 'dist/server/wrangler.json');
    const config = JSON.parse(readFileSync(file, 'utf8'));
    const vars = { PYTHON_HTTP_URL: pythonUrl };
    if (localOwner) {
        if (!['127.0.0.1', 'localhost'].includes(new URL(pythonUrl).hostname)) throw new Error('Use a local backend for owner evidence');
        vars.ADMIN_SESSION_SECRET = localOwner.bindings.ADMIN_SESSION_SECRET;
        vars.ADMIN_ACCOUNTS = localOwner.bindings.ADMIN_ACCOUNTS;
    }
    if (capFixture) vars.NBA_CAP_EVIDENCE_FIXTURE = '1';
    if (modern) {
        for (const [key, value] of Object.entries(vars)) config.env[key] = { type: 'text', value };
    } else {
        config.vars = { ...config.vars, ...vars };
    }
    if (['127.0.0.1', 'localhost'].includes(new URL(pythonUrl).hostname)) {
        // This flag makes workerd refuse fetches to private addresses.
        const key = modern ? 'compatibilityFlags' : 'compatibility_flags';
        config[key] = (config[key] ?? []).filter((flag) => flag !== 'global_fetch_strictly_public');
    }
    writeFileSync(file, JSON.stringify(config, null, 2));
}
