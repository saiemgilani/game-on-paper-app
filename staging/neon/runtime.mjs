import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const common = {
    absWorkingDir: root, bundle: true, write: false, format: 'esm',
    define: { 'import.meta.env': '{}' },
    external: ['cloudflare:*', 'node:*'],
    plugins: [{
        name: 'no-deployment-secrets',
        setup(b) {
            b.onLoad({ filter: /CACHE_GENERATION$/ }, async ({ path }) =>
                ({ contents: await readFile(path, 'utf8'), loader: 'text' }));
            b.onResolve({ filter: /^astro:env\/server$/ }, ({ importer }) => ({
                path: /[\\/]pages[\\/]account[\\/]profile\.ts$/.test(importer) ? 'profile' : 'none',
                namespace: 'stub',
            }));
            // The profile route can only see the synthetic signing key in the isolated Worker.
            b.onLoad({ filter: /^profile$/, namespace: 'stub' }, () => ({
                contents: `import { env } from 'cloudflare:workers';
                    export function getSecret(name) {
                        if (name === 'PRO_COOKIE_SECRET' && env.STAGE === 'synthetic'
                            && env.STORE === 'private-read') return env.COOKIE;
                    }`,
            }));
            b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
                contents: 'export function getSecret(){return undefined}',
            }));
        },
    }],
};

export async function bundle() {
    const output = await build({ ...common, entryPoints: ['worker.mjs'] });
    return output.outputFiles[0].text;
}

export async function scheduledBundle() {
    const output = await build({ ...common, entryPoints: ['private-schedule.mjs'] });
    return output.outputFiles[0].text;
}

export async function cookies() {
    const output = await build({ ...common, platform: 'node', stdin: {
        resolveDir: root,
        contents: `export { mintProCookie } from '../../astro/src/utils/pro';
            export { grantEntitlement, revokeEntitlement } from '../../astro/src/utils/entitlements';`,
    } });
    return import('data:text/javascript;base64,' + Buffer.from(output.outputFiles[0].text).toString('base64'));
}

export function runtime(script, bindings, offline = false) {
    return localRuntime(script, bindings, async request => {
        if ((typeof offline === 'function' ? offline() : offline) || request.url !== 'https://api.c-17.us-east-1.aws.neon.tech/sql'
            || request.method !== 'POST') return new Response(null, { status: 503 });
        const headers = Object.fromEntries([...request.headers].filter(([k]) =>
            k.toLowerCase().startsWith('neon-') || k.toLowerCase() === 'content-type'));
        const result = await fetch(request.url, { method: 'POST', headers,
            body: await request.arrayBuffer(), redirect: 'error', signal: AbortSignal.timeout(10000) });
        return new Response(await result.arrayBuffer(), { status: result.status,
            headers: { 'Content-Type': 'application/json' } });
    });
}

// Local tests supply a closed transport. There is no network fallback.
export function localRuntime(script, bindings, outboundService, privateAccess, withdrawal, database) {
    if (typeof outboundService !== 'function') throw new Error('Explicit outbound service required');
    return new Miniflare(convertV4MiniflareOptions({
        host: '127.0.0.1', modules: true, script, compatibilityDate: '2026-05-24',
        compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
        kvNamespaces: ['SESSION'], r2Buckets: ['PRO_BUCKET'], bindings, outboundService,
        serviceBindings: {
            ...(database && { ACCOUNTS: database.account, PURCHASES: database.billing }),
            ...(privateAccess && { PRIVATE_ACCESS: privateAccess }),
            ...(withdrawal && { PRIVATE_WITHDRAW: withdrawal }),
        },
    }));
}
