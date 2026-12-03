// astro/test/cacheBeforeRender.test.ts
// A page's cache policy is decided in its frontmatter (or a route helper it awaits there), never in a child component.
// Production renders stream: Astro builds the response headers once the page's frontmatter settles, so a cache.set
// (or a header) a component writes after its own await lands too late. /standings and /nfl/standings were never
// cached that way, and a weekly board or a slate sort that meant to opt out of caching was cached anyway (the 3-day
// /year/* route rule). The vitest container renders to completion before it builds headers, so a component-level
// set passes a render test and still fails in production: hence the source guard below.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const standings = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock('../src/utils/standings', () => ({ loadStandings: async () => standings.rows }));
import { prepareStandings, standingsCache } from '../src/routes/standings';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
});
/** the file without its comments, so a commented-out line is not a finding */
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[^]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[^]*?\*\/\}/g, '');

describe('no child component sets the cache policy or a response header', () => {
    const components = ['components', 'layouts'].flatMap((d) => walk(join(SRC, d))).filter((p) => p.endsWith('.astro'));
    test('there are components to check', () => expect(components.length).toBeGreaterThan(100));
    test.each([
        ['Astro.cache.set / Astro.cache?.set', /\bcache\??\.set\s*\(/],
        ['a response header', /Astro\.response\.headers\.(set|append|delete)\s*\(/],
        ['the response status', /Astro\.response\.status\s*=/],
    ])('%s: only in pages and the route helpers they await', (_label, re) => {
        const offenders = components.filter((p) => re.test(code(p))).map((p) => relative(SRC, p).replaceAll('\\', '/'));
        expect(offenders).toEqual([]);
    });
});

/** The page's Astro, as far as a prepare* helper reads and writes it. */
const pageAstro = () => {
    const calls: unknown[] = [];
    return { url: new URL('https://gameonpaper.com/standings'), locals: {}, cache: { calls, set: (c: unknown) => { calls.push(c); } }, response: { headers: new Headers() } };
};

describe('prepareStandings (pages/standings.astro, pages/nfl/standings.astro)', () => {
    beforeEach(() => { standings.rows = []; });
    test.each(['cfb', 'nfl'] as const)('%s: standings read, an hour cached and two more stale, tagged standings-<league>', async (league) => {
        standings.rows = [{ groupId: '1', name: 'SEC', teams: [] }];
        const page = pageAstro();
        expect(await prepareStandings(page as any, league)).toBe(standings.rows);
        expect(page.cache.calls).toEqual([standingsCache(league)]);
        expect(standingsCache(league)).toEqual({ maxAge: 3600, swr: 7200, tags: [`standings-${league}`] });
        expect(page.response.headers.get('Cache-Control')).toBeNull();
    });
    test('the read came back empty (ESPN failed): never cached, like /rankings', async () => {
        const page = pageAstro();
        expect(await prepareStandings(page as any, 'cfb')).toEqual([]);
        expect(page.cache.calls).toEqual([false]);
        expect(page.response.headers.get('Cache-Control')).toBe('no-store');
    });
});
