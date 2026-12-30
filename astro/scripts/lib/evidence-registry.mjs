import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createServer } from 'vite';

// Load the same typed registry for measurement and independent publication checks.
export async function evidenceRegistry(ASTRO) {
    const vite = await createServer({
        root: ASTRO, configFile: false, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false },
        resolve: { alias: { 'cloudflare:workers': join(ASTRO, 'test/stubs/cloudflare-workers.ts') } },
    });
    let FLAG_EVIDENCE, FLAGS, UNKNOWN, API, flagGroups, PLUS;
    try {
        ({ FLAG_EVIDENCE, UNKNOWN } = await vite.ssrLoadModule('/src/utils/flagEvidence.ts'));
        ({ FLAGS, flagGroups } = await vite.ssrLoadModule('/src/features/flags/registry.ts'));
        PLUS = [...(await vite.ssrLoadModule('/src/features/flags/resolve.ts')).BBALL_PLUS_FLAGS];
        API = new URL('.', (await vite.ssrLoadModule('/src/utils/league.ts')).LEAGUES.cfb.sdvApiBase).toString();
    } finally { await vite.close(); }
    return { FLAG_EVIDENCE, FLAGS, UNKNOWN, API, flagGroups, PLUS };
}

export function manifestDigest(manifest) {
    return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}
