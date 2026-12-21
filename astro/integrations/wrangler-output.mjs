import { convertToWranglerConfig } from '@cloudflare/config';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerOutput } from '../scripts/lib/worker-output.mjs';

// Adapter 15 emits Cloudflare Build Output. Keep wrangler-action on the
// compiled Worker (including Astro's IMAGES binding), never the TS source.
export default function wranglerOutput() {
    return {
        name: 'gop-wrangler-output',
        hooks: {
            'astro:build:done': () => {
                const root = fileURLToPath(new URL('../', import.meta.url));
                const dir = join(root, workerOutput);
                const { manifest, ...worker } = JSON.parse(readFileSync(join(dir, 'worker.config.json'), 'utf8'));
                const config = convertToWranglerConfig({ worker });
                const file = join(dir, 'bundle', 'wrangler.json');
                writeFileSync(file, JSON.stringify({
                    ...config,
                    main: manifest.mainModule,
                    assets: { ...config.assets, directory: '../assets' },
                    no_bundle: true,
                    rules: [{ type: 'ESModule', globs: ['**/*.js', '**/*.mjs'] }],
                    upload_source_maps: true,
                }, null, 2));

                const deploy = join(root, '.wrangler/deploy');
                mkdirSync(deploy, { recursive: true });
                writeFileSync(join(deploy, 'config.json'), JSON.stringify({ configPath: relative(deploy, file) }));
            },
        },
    };
}
