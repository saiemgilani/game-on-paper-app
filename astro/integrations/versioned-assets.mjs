// Content-hashed copies of public/assets/{css,js} for long browser caching.
//
// Workers Static Assets serve public/ files with `max-age=0, must-revalidate`, so every page view
// revalidates each stylesheet and script. These files keep their names (pages cached at the edge for up
// to a year still link them), so they can't be cached long as they are. Instead the build copies each one
// to /assets/<kind>-v/<name>.<hash><ext>, pages link that copy through `assetUrl()` (src/utils/assetUrl.ts),
// and public/_headers caches the -v directories immutably. A changed file gets a new hash, so a new deploy
// is picked up at once. A page cached before a deploy links a hash that no longer exists: that request
// falls through to the Worker, which redirects it to the current copy (src/pages/assets/{css,js}-v/).
// The -v directories sit beside css/ and js/, so a stylesheet's relative url('../fonts/...') still resolves.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSIONED_KINDS = ['css', 'js'];

/** `/assets/<kind>/<file>` -> `/assets/<kind>-v/<name>.<12 hex of sha256><ext>`, for every .css and .js file. */
export function versionedAssetMap(publicDir) {
    const map = {};
    for (const kind of VERSIONED_KINDS) {
        let entries;
        try {
            entries = readdirSync(join(publicDir, 'assets', kind), { withFileTypes: true });
        } catch {
            continue;
        }
        for (const e of entries) {
            const ext = extname(e.name);
            if (!e.isFile() || (ext !== '.css' && ext !== '.js')) continue;
            const hash = createHash('sha256').update(readFileSync(join(publicDir, 'assets', kind, e.name))).digest('hex').slice(0, 12);
            map[`/assets/${kind}/${e.name}`] = `/assets/${kind}-v/${e.name.slice(0, -ext.length)}.${hash}${ext}`;
        }
    }
    return map;
}

export default function versionedAssets() {
    let publicDir = '';
    let clientDir = '';
    let map = {};
    return {
        name: 'gop-versioned-assets',
        hooks: {
            'astro:config:setup': ({ config, command, updateConfig }) => {
                publicDir = fileURLToPath(config.publicDir);
                // only a build writes the copies, so dev and preview link the plain files
                map = command === 'build' ? versionedAssetMap(publicDir) : {};
                updateConfig({ vite: { define: { __GOP_ASSET_MAP__: JSON.stringify(map) } } });
            },
            'astro:config:done': ({ config }) => {
                clientDir = fileURLToPath(config.build.client);
            },
            'astro:build:done': ({ logger }) => {
                const made = new Set();
                for (const [from, to] of Object.entries(map)) {
                    const dest = join(clientDir, to);
                    const destDir = join(dest, '..');
                    if (!made.has(destDir)) {
                        mkdirSync(destDir, { recursive: true });
                        made.add(destDir);
                    }
                    copyFileSync(join(publicDir, from), dest);
                    // a minified script names its source map by its own file name: keep that name beside the copy
                    const mapFile = join(publicDir, `${from}.map`);
                    try {
                        copyFileSync(mapFile, join(destDir, `${from.split('/').pop()}.map`));
                    } catch {
                        /* no source map */
                    }
                }
                logger.info(`Wrote ${Object.keys(map).length} content-hashed copies under /assets/{css,js}-v.`);
            },
        },
    };
}
