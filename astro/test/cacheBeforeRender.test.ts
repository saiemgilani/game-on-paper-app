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

const standings = vi.hoisted(() => ({ rows: [] as unknown[], complete: true }));
vi.mock('../src/utils/standings', () => ({ readStandings: async () => ({ groups: standings.rows, complete: standings.complete }) }));
import { prepareStandings, standingsCache } from '../src/routes/standings';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
});
/** the file without its block comments (the JSX ones inside braces too) and whole-line `//` comments, so a commented-out line is not a finding */
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[^]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('no child component sets the cache policy or a response header', () => {
    const components = ['components', 'layouts'].flatMap((d) => walk(join(SRC, d))).filter((p) => p.endsWith('.astro'));
    test('there are components to check', () => expect(components.length).toBeGreaterThan(100));
    test.each([
        ['Astro.cache.set / Astro.cache?.set', /\bcache\??\.set\s*\(/],
        // the helpers that set the cache or a header for a page (routes/player.ts, utils/seo.ts): as late as a direct set
        ['uncacheable / setCache / setNoindex', /\b(uncacheable|setCache|setNoindex)\s*\(/],
        // any reach into the headers, so an alias (`const h = Astro.response.headers`) or `?.` counts too
        ['the response headers', /Astro\.response\??\.headers/],
        ['the response status', /Astro\.response\??\.status\s*=/],
    ])('%s: only in pages and the route helpers they await', (_label, re) => {
        const offenders = components.filter((p) => re.test(code(p))).map((p) => relative(SRC, p).replaceAll('\\', '/'));
        expect(offenders).toEqual([]);
    });
});

// The render tests reproduce each page (the helper's read, then the component); this checks each page really makes
// that read in its frontmatter and hands the result to its component, so a dropped prop cannot hide a board or a row.
describe('each page reads in its frontmatter and passes the result on', () => {
    const page = (p: string) => {
        const s = readFileSync(join(SRC, 'pages', p), 'utf8');
        const end = s.indexOf('---', 3);
        return { front: s.slice(0, end), body: s.slice(end) };
    };
    test.each([
        ['standings.astro', /await prepareStandings\(Astro, 'cfb'\)/, /conferences=\{conferences\}/],
        ['nfl/standings.astro', /await prepareStandings\(Astro, 'nfl'\)/, /conferences=\{conferences\}/],
        ['predictions.astro', /await readTrackerPage\(Astro\.url, 'cfb'/, /season=\{page\.season\} records=\{page\.records\}/],
        ['index.astro', /await prepareSlate\(Astro, 'cfb', CURRENT_YEAR, games\)/, /\{\.\.\.\(slate \? \{ slate \} : \{\}\)\}/],
        ['year/[year]/players.astro', /prepareWeekRead\(Astro, 'cfb', r\.season, "passing"\)/, /\{\.\.\.\(weekRead \? \{ weekRead \} : \{\}\)\}/],
        ['year/[year]/players/[category].astro', /prepareWeekRead\(Astro, 'cfb', r\.season, r\.category \?\? "passing"\)/, /\{\.\.\.\(weekRead \? \{ weekRead \} : \{\}\)\}/],
        ['year/[year]/teams.astro', /prepareAveragesRead\(Astro, 'cfb', r\.season\)/, /averageRows=\{averageRows\}/],
        ['year/[year]/teams.astro', /await Promise\.all\(\[prepareTeamRowsRead\(Astro, 'cfb', r\.season, "differential", "net_adj_epa"\)/, /teamRows=\{teamRows\}/],
        ['year/[year]/teams/[category].astro', /prepareAveragesRead\(Astro, 'cfb', r\.season\)/, /averageRows=\{averageRows\}/],
        ['year/[year]/teams/[category].astro', /await Promise\.all\(\[prepareTeamRowsRead\(Astro, 'cfb', r\.season, r\.category!, r\.metric!\)/, /teamRows=\{teamRows\}/],
        ['year/[year]/players.astro', /prepareAveragesRead\(Astro, 'cfb', r\.season, "passing"\)/, /averageRows=\{averageRows\}/],
        ['year/[year]/players.astro', /await Promise\.all\(\[preparePlayerRowsRead\(Astro, 'cfb', r\.season, "passing", "EPAplay", \{ week: weekRead/, /playerRows=\{playerRows\}/],
        ['year/[year]/players/[category].astro', /prepareAveragesRead\(Astro, 'cfb', r\.season, r\.category \?\? "passing"\)/, /averageRows=\{averageRows\}/],
        ['year/[year]/players/[category].astro', /await Promise\.all\(\[preparePlayerRowsRead\(Astro, 'cfb', r\.season, r\.category!, r\.metric!, \{ week: weekRead/, /playerRows=\{playerRows\}/],
        ['nfl/year/[year]/teams.astro', /prepareAveragesRead\(Astro, 'nfl', r\.season\)/, /averageRows=\{averageRows\}/],
        ['nfl/year/[year]/teams.astro', /await Promise\.all\(\[prepareTeamRowsRead\(Astro, 'nfl', r\.season, "differential", "net_adj_epa"\)/, /teamRows=\{teamRows\}/],
        ['nfl/year/[year]/teams/[category].astro', /prepareAveragesRead\(Astro, 'nfl', r\.season\)/, /averageRows=\{averageRows\}/],
        ['nfl/year/[year]/teams/[category].astro', /await Promise\.all\(\[prepareTeamRowsRead\(Astro, 'nfl', r\.season, r\.category!, r\.metric!\)/, /teamRows=\{teamRows\}/],
        ['nfl/year/[year]/players.astro', /prepareAveragesRead\(Astro, 'nfl', r\.season, "passing"\)/, /averageRows=\{averageRows\}/],
        ['nfl/year/[year]/players.astro', /await Promise\.all\(\[preparePlayerRowsRead\(Astro, 'nfl', r\.season, "passing", "EPAplay", \{ week: weekRead/, /playerRows=\{playerRows\}/],
        ['nfl/year/[year]/players/[category].astro', /prepareAveragesRead\(Astro, 'nfl', r\.season, r\.category \?\? "passing"\)/, /averageRows=\{averageRows\}/],
        ['nfl/year/[year]/players/[category].astro', /await Promise\.all\(\[preparePlayerRowsRead\(Astro, 'nfl', r\.season, r\.category!, r\.metric!, \{ week: weekRead/, /playerRows=\{playerRows\}/],
    ])('%s', (p, read, prop) => {
        const { front, body } = page(p);
        expect(front).toMatch(read);
        expect(body).toMatch(prop);
    });
});

/** The page's Astro, as far as a prepare* helper reads and writes it. */
const pageAstro = () => {
    const calls: unknown[] = [];
    return { url: new URL('https://gameonpaper.com/standings'), locals: {}, cache: { calls, set: (c: unknown) => { calls.push(c); } }, response: { headers: new Headers() } };
};

describe('prepareStandings (pages/standings.astro, pages/nfl/standings.astro)', () => {
    beforeEach(() => { standings.rows = []; standings.complete = true; });
    test.each(['cfb', 'nfl'] as const)('%s: standings read, an hour cached and two more stale, tagged standings-<league>', async (league) => {
        standings.rows = [{ groupId: '1', name: 'SEC', teams: [] }];
        const page = pageAstro();
        expect(await prepareStandings(page as any, league)).toBe(standings.rows);
        expect(page.cache.calls).toEqual([standingsCache(league)]);
        expect(standingsCache(league)).toEqual({ maxAge: 3600, swr: 7200, tags: [`standings-${league}`] });
        expect(page.response.headers.get('Cache-Control')).toBeNull();
    });
    test('a partial read (one conference failed and was dropped) renders what came back, never cached', async () => {
        standings.rows = [{ groupId: '1', name: 'SEC', teams: [] }];
        standings.complete = false;
        const page = pageAstro();
        expect(await prepareStandings(page as any, 'nfl')).toBe(standings.rows);
        expect(page.cache.calls).toEqual([false]);
        expect(page.response.headers.get('Cache-Control')).toBe('no-store');
    });
    test('the read came back empty (ESPN failed): never cached, like /rankings', async () => {
        const page = pageAstro();
        expect(await prepareStandings(page as any, 'cfb')).toEqual([]);
        expect(page.cache.calls).toEqual([false]);
        expect(page.response.headers.get('Cache-Control')).toBe('no-store');
    });
});
