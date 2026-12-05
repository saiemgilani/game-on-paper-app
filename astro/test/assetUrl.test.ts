import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { versionedAssetMap } from '../integrations/versioned-assets.mjs';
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

describe('assetUrl', () => {
    it('returns the versioned copy from the build map, and the plain path outside a build', () => {
        expect(assetUrl('/assets/css/base.css', map)).toBe(map['/assets/css/base.css']);
        expect(assetUrl('/assets/css/not-a-file.css', map)).toBe('/assets/css/not-a-file.css');
        expect(assetUrl('/assets/css/base.css')).toBe('/assets/css/base.css');
    });
});

describe('currentAssetFor / staleAssetResponse', () => {
    const current = map['/assets/css/base.css'];

    it('sends an old hash of a file to its current copy', () => {
        expect(currentAssetFor('/assets/css-v/base.0123456789ab.css', map)).toBe(current);
        const r = staleAssetResponse('/assets/css-v/base.0123456789ab.css', map);
        expect(r.status).toBe(302);
        expect(r.headers.get('location')).toBe(current);
        expect(r.headers.get('cache-control')).toBe('no-store');
    });

    it('is reachable: the 404 page stays server-rendered', () => {
        // With not_found_handling "404-page", a built 404.html would answer every unmatched asset request
        // itself, so an old hash on a year-cached page would never reach the redirect.
        const page = readFileSync(fileURLToPath(new URL('../src/pages/404.astro', import.meta.url)), 'utf8');
        expect(page).not.toMatch(/prerender\s*=\s*true/);
    });

    it('answers 404 for anything that is not an old copy of a known file', () => {
        for (const p of [current, '/assets/css-v/nope.0123456789ab.css', '/assets/css-v/base.css', '/assets/css/base.css', '/assets/css-v/base.0123456789ab.js']) {
            expect(currentAssetFor(p, map)).toBeNull();
            expect(staleAssetResponse(p, map).status).toBe(404);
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
    const rules = headers.split(/\r?\n/).filter((l) => l.startsWith('/'));

    it('caches only the content-hashed copies immutably', () => {
        const block = (path: string) => headers.split(/\r?\n/)[headers.split(/\r?\n/).indexOf(path) + 1].trim();
        expect(block('/assets/css-v/*')).toBe('Cache-Control: public, max-age=31536000, immutable');
        expect(block('/assets/js-v/*')).toBe('Cache-Control: public, max-age=31536000, immutable');
        expect(headers.match(/immutable/g)).toHaveLength(2);
    });

    it('leaves /_astro/* to the adapter, which skips its own rule when one here matches', () => {
        expect(rules.some((r) => r === '/*' || r.startsWith('/_astro'))).toBe(false);
    });
});
