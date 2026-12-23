// Content-hashed copies of public/assets/{css,js} for long browser caching.
//
// Workers Static Assets serve public/ files with `max-age=0, must-revalidate`, so every page view
// revalidates each stylesheet and script. These files keep their names (pages cached at the edge for up
// to a year still link them), so they can't be cached long as they are. Instead the build copies each one
// to /assets/<kind>-v/<name>.<hash><ext>, pages link that copy through `assetUrl()` (src/utils/assetUrl.ts),
// and public/_headers caches the -v directories immutably. A changed file gets a new hash, so a new deploy
// is picked up at once. A page cached before a deploy links a hash that no longer exists: that request
// falls through to the Worker, which answers it with the current file (src/pages/assets/{css,js}-v/), so a
// cached page gets today's styles, as it did when it linked the plain path.
// The -v directories sit beside css/ and js/, so a stylesheet's relative url('../fonts/...') still resolves.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { workerOutput } from '../scripts/lib/worker-output.mjs';
import { fileURLToPath } from 'node:url';
import { pageBundles } from '../src/utils/pageStyles.mjs';

const VERSIONED_KINDS = ['css', 'js'];

/** `/assets/<kind>/<file>` -> `/assets/<kind>-v/<name>.<12 hex of sha256><ext>`, for every .css and .js file. */
export function versionedAssetMap(publicDir) {
    /** @type {Record<string, string>} */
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

/** Point a relative `sourceMappingURL` at the map's plain path in `dir` (e.g. `/assets/css/`); other bytes untouched. */
export function withPlainSourceMap(buf, dir) {
    const text = buf.toString('latin1');
    const out = text.replace(/(sourceMappingURL=)(?![a-z]+:|\/)([^\s*]+)/g, (_, k, file) => k + dir + file);
    return out === text ? buf : Buffer.from(out, 'latin1');
}

// Keep every rule (including those used by older cached pages) in its original order.
// Both the plain and hashed directories are one level below /assets, so relative
// font URLs still work. Bootstrap's source map covers only its own file.
export function buildPageBundles(publicDir) {
    return Object.fromEntries(Object.entries(pageBundles).map(([path, files]) => {
        const css = files.map(file => readFileSync(join(publicDir, 'assets/css', file), 'utf8')
            .replace(/\/\*# sourceMappingURL=[^*]*\*\//g, '')).join('\n');
        const hash = createHash('sha256').update(css).digest('hex').slice(0, 12);
        const url = path.replace('/css/', '/css-v/').replace(/\.css$/, '.' + hash + '.css');
        return [path, { css, url }];
    }));
}

export default function versionedAssets() {
    let publicDir = '';
    let clientDir = '';
    let map = {};
    let bundles = {};
    return {
        name: 'gop-versioned-assets',
        hooks: {
            'astro:config:setup': ({ config, command, updateConfig }) => {
                publicDir = fileURLToPath(config.publicDir);
                // only a build writes the copies, so dev and preview link the plain files
                map = command === 'build' ? versionedAssetMap(publicDir) : {};
                bundles = command === 'build' ? buildPageBundles(publicDir) : {};
                for (const [path, { url }] of Object.entries(bundles)) {
                    if (map[path]) throw new Error('Reserved bundle path already exists: ' + path);
                    // Include virtual paths in stale-asset lookup for cached HTML.
                    map[path] = url;
                }
                updateConfig({ vite: { define: { __GOP_ASSET_MAP__: JSON.stringify(map) } } });
            },
            'astro:config:done': ({ config }) => {
                clientDir = join(fileURLToPath(config.root), workerOutput, 'assets');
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
                    // A source map stays at its plain path, beside the original (no immutable copy that would never
                    // update): a relative sourceMappingURL is pointed back there.
                    const kindDir = from.slice(0, from.lastIndexOf('/') + 1);
                    writeFileSync(dest, bundles[from]?.css ?? withPlainSourceMap(readFileSync(join(publicDir, from)), kindDir));
                }
                logger.info(`Wrote ${Object.keys(map).length} content-hashed copies under /assets/{css,js}-v.`);
            },
        },
    };
}
