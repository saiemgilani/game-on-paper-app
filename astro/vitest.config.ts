/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';
import { getViteConfig } from 'astro/config';
import svelte from '@astrojs/svelte';

// Dummy secrets so resource modules (which read them at import via astro:env)
// load; every network call they would make is mocked in the tests, and
// test/helpers/networkGuard.ts fails any test whose read reaches a real host.
for (const k of ['PYTHON_HTTP_TOKEN', 'SDV_AUTH_TOKEN', 'ADMIN_USER', 'ADMIN_PASS', 'GOP_INGEST_KEY']) process.env[k] ||= 'test';

// getViteConfig lets tests import .astro components (Container API). The real
// astro.config.mjs is skipped (configFile: false): its Cloudflare adapter needs
// workerd, which vitest neither has nor wants. Secrets read via astro:env are
// dummies; cloudflare:workers is aliased to a KV stub.
export default getViteConfig(
    {
        // the build's date (utils/constants.ts): the fixtures are 2026 data, so the tests see a December 2026 build
        define: { __GOP_BUILD_TIME__: JSON.stringify('2026-12-14T12:00:00.000Z') },
        resolve: { conditions: ['browser'], alias: { 'cloudflare:workers': fileURLToPath(new URL('./test/stubs/cloudflare-workers.ts', import.meta.url)) } },
        test: { include: ['test/**/*.test.ts'], setupFiles: ['test/helpers/networkGuard.ts', 'test/stubs/noLiveDataApi.ts'] },
    },
    { configFile: false, output: 'server', integrations: [svelte()], trailingSlash: 'ignore' },
);
