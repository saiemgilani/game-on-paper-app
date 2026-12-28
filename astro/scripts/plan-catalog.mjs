// Local policy review only. Redirect stdout outside the app, never to public/.
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--json')) {
    throw new Error('Usage: node scripts/plan-catalog.mjs [--json]');
}
const vite = await createServer({
    root, configFile: false, envFile: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    resolve: { alias: { 'cloudflare:workers': fileURLToPath(new URL('../test/stubs/cloudflare-workers.ts', import.meta.url)) } },
});
try {
    const { planCatalog, markdown } = await vite.ssrLoadModule('/scripts/lib/plan-catalog.ts');
    const catalog = planCatalog();
    console.log(args.length ? JSON.stringify(catalog, null, 2) : markdown(catalog));
} finally {
    await vite.close();
}
