import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { pageStyles } from '../src/utils/pageStyles.mjs';
import { buildPageBundles, versionedAssetMap, withPlainSourceMap } from '../integrations/versioned-assets.mjs';
import { assetUrl, currentAssetFor, staleAssetResponse } from '../src/utils/assetUrl';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const map: Record<string, string> = versionedAssetMap(PUBLIC);

describe('versionedAssetMap', () => {
    it('gives every public css and js file a content-hashed copy beside its directory', () => {
        expect(map['/assets/css/base.css']).toMatch(/^\/assets\/css-v\/base\.[0-9a-f]{12}\.css$/);
        expect(map['/assets/js/bootstrap.bundle.min.js']).toMatch(/^\/assets\/js-v\/bootstrap\.bundle\.min\.[0-9a-f]{12}\.js$/);
        for (const [from, to] of Object.entries(map)) {
            expect(from).toMatch(/^\/assets\/(css|js)\/[^/]+\.(css|js)$/);
            expect(to.startsWith(from.replace(/^\/assets\/(css|js)\//, '/assets/$1-v/').replace(/\.(css|js)$/, '.'))).toBe(true);
        }
        expect(Object.keys(map).some((k) => k.endsWith('.map'))).toBe(false);
    });

    it('names each copy by the sha256 of that file, so a changed file gets a new name', () => {
        for (const [from, to] of Object.entries(map)) {
            const digest = createHash('sha256').update(readFileSync(`${PUBLIC}${from}`)).digest('hex').slice(0, 12);
            expect(to, from).toContain(`.${digest}.`);
        }
        expect(new Set(Object.values(map)).size).toBe(Object.keys(map).length);
    });
});

describe('GenericPage styles', () => {
    const bundles = buildPageBundles(PUBLIC);
    for (const basketball of [false, true]) {
        it(`bundles the original cascade with a recoverable content hash (basketball=${basketball})`, () => {
            const common = ['bootstrap.min', 'base', 'nav-header', 'dark-game'];
            const files = (basketball ? [...common, 'nba', 'dark-nba'] : common).map(name => `/assets/css/${name}.css`);
            expect(pageStyles(basketball, assetUrl)).toEqual(files);
            const path = basketball ? '/assets/css/page-basketball.css' : '/assets/css/page.css';
            const { css, url } = bundles[path];
            const original = files.map(file => readFileSync(PUBLIC + file, 'utf8')).join('\n');
            expect(css).toBe(original.replace(/\/\*# sourceMappingURL=bootstrap\.min\.css\.map \*\//, ''));
            const digest = createHash('sha256').update(css).digest('hex').slice(0, 12);
            expect(url).toBe(path.replace('/css/', '/css-v/').replace('.css', `.${digest}.css`));
            const built = { ...map, [path]: url };
            expect(pageStyles(basketball, key => assetUrl(key, built))).toEqual([url]);
            expect(currentAssetFor(url.replace(digest, '0123456789ab'), built)).toBe(url);
        });
    }
});

describe('withPlainSourceMap', () => {
    it('points a relative source map at its plain path, and leaves everything else alone', () => {
        const css = (t: string) => withPlainSourceMap(Buffer.from(t, 'latin1'), '/assets/css/').toString('latin1');
        expect(css('a{}\n/*# sourceMappingURL=bootstrap.min.css.map */')).toBe('a{}\n/*# sourceMappingURL=/assets/css/bootstrap.min.css.map */');
        expect(css('//# sourceMappingURL=x.js.map')).toBe('//# sourceMappingURL=/assets/css/x.js.map');
        for (const t of ['/*# sourceMappingURL=/abs.map */', '//# sourceMappingURL=https://cdn.example/x.map', 'a{}']) expect(css(t)).toBe(t);
        const plain = Buffer.from('a{}');
        expect(withPlainSourceMap(plain, '/assets/css/')).toBe(plain);
    });
});

describe('assetUrl', () => {
    it('returns the versioned copy from the build map, and the plain path outside a build', () => {
        expect(assetUrl('/assets/css/base.css', map)).toBe(map['/assets/css/base.css']);
        expect(assetUrl('/assets/css/not-a-file.css', map)).toBe('/assets/css/not-a-file.css');
        expect(assetUrl('/assets/css/base.css')).toBe('/assets/css/base.css');
    });
});

describe('currentAssetFor / staleAssetResponse', () => {
    const current = map['/assets/css/base.css'];

    const BASE = 'https://gameonpaper.com';
    const served: string[] = [];
    const assets = async (u: URL) => {
        served.push(u.href);
        return u.pathname === current
            ? new Response('body{}', { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' } })
            : new Response('', { status: 404 });
    };

    it('answers an old hash of a file with the current copy, in one round trip, kept an hour', async () => {
        expect(currentAssetFor('/assets/css-v/base.0123456789ab.css', map)).toBe(current);
        served.length = 0;
        const r = await staleAssetResponse(new URL(`${BASE}/assets/css-v/base.0123456789ab.css`), assets, map);
        expect(served).toEqual([`${BASE}${current}`]);
        expect(r.status).toBe(200);
        expect(await r.text()).toBe('body{}');
        expect(r.headers.get('content-type')).toBe('text/css; charset=utf-8');
        expect(r.headers.get('cache-control')).toBe('public, max-age=3600');
    });

    it('answers 404 when the static assets lack the current copy', async () => {
        const r = await staleAssetResponse(new URL(`${BASE}/assets/css-v/base.0123456789ab.css`), async () => new Response('', { status: 404 }), map);
        expect(r.status).toBe(404);
    });

    it('is reachable: the 404 page stays server-rendered', () => {
        // With not_found_handling "404-page", a built 404.html would answer every unmatched asset request
        // itself, so an old hash on a year-cached page would never reach the Worker.
        const page = readFileSync(fileURLToPath(new URL('../src/pages/404.astro', import.meta.url)), 'utf8');
        expect(page).not.toMatch(/prerender\s*=\s*true/);
    });

    it('answers 404 for anything that is not an old copy of a known file', async () => {
        for (const p of [current, '/assets/css-v/nope.0123456789ab.css', '/assets/css-v/base.css', '/assets/css/base.css', '/assets/css-v/base.0123456789ab.js']) {
            expect(currentAssetFor(p, map)).toBeNull();
            served.length = 0;
            expect((await staleAssetResponse(new URL(BASE + p), assets, map)).status).toBe(404);
            expect(served).toEqual([]);
        }
    });
});

describe('links to public css and js', () => {
    it('go through assetUrl in every source file', () => {
        // a plain link would be served the old revalidating headers and never reach the immutable copy
        let hits = '';
        try {
            hits = execFileSync('git', ['grep', '-nE', `(href|src)=["']/assets/(css|js)/`, '--', 'src'], {
                cwd: fileURLToPath(new URL('..', import.meta.url)),
            }).toString();
        } catch {
            hits = ''; // git grep exits 1 when nothing matches
        }
        expect(hits).toBe('');
    });
});

describe('public/_headers', () => {
    const headers = readFileSync(fileURLToPath(new URL('../public/_headers', import.meta.url)), 'utf8');

    it('caches only the content-hashed copies immutably', () => {
        const block = (path: string) => headers.split(/\r?\n/)[headers.split(/\r?\n/).indexOf(path) + 1].trim();
        expect(block('/assets/css-v/*')).toBe('Cache-Control: public, max-age=31536000, immutable');
        expect(block('/assets/js-v/*')).toBe('Cache-Control: public, max-age=31536000, immutable');
        expect(headers.match(/immutable/g)).toHaveLength(2);
    });

    // The adapter skips its own immutable /_astro/* rule when a rule here that matches the path sets Cache-Control
    // (@astrojs/cloudflare dist/index.js, "_headers already sets Cache-Control on a matching rule"). The security
    // headers' /* rule matches it, so it must set no Cache-Control.
    it('leaves /_astro/* caching to the adapter: no matching rule sets Cache-Control', () => {
        const lines = headers.split(/\r?\n/);
        const matching = lines.flatMap((l, i) => (l === '/*' || l.startsWith('/_astro') ? [i] : []));
        expect(matching.length).toBeGreaterThan(0); // the security headers' /* rule
        for (const i of matching) {
            const body: string[] = [];
            for (let j = i + 1; j < lines.length && lines[j].startsWith('  '); j++) body.push(lines[j]);
            expect(body.join('\n'), lines[i]).not.toMatch(/cache-control/i);
        }
    });
});
