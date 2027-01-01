// The five hockey pages ('nhl', preview) on real rows of our own release files, the answers when a file is missing or the read fails, and the flag's gate.
import '../helpers/capturedSiteCss';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { FLAGS, isFeatureEnabled } from '../../src/utils/features';
import { withoutRoot } from '../helpers/astroRoot';
import { renderLocals } from '../helpers/renderLocals';
import Home from '../../src/pages/nhl/index.astro';
import Skaters from '../../src/pages/nhl/skaters.astro';
import Goalies from '../../src/pages/nhl/goalies.astro';
import Teams from '../../src/pages/nhl/teams.astro';
import Games from '../../src/pages/nhl/games.astro';
import NotFound from '../../src/pages/404.astro';

const fix = (name: string) => readFileSync(new URL(`../fixtures/nhl/${name}`, import.meta.url)).toString();
let down = false;
beforeEach(() => {
    down = false;
    vi.useFakeTimers({ now: new Date('2026-12-31T15:00:00Z'), toFake: ['Date'] });
    vi.stubGlobal('fetch', async (u: unknown) => {
        const file = String(u).split('/').at(-1)!;
        expect(String(u)).toMatch(/^https:\/\/github\.com\/sportsdataverse\/sportsdataverse-data\/releases\/download\//);
        if (down) return new Response('busy', { status: 503 });
        if (file === 'timestamp.json') return new Response('{"last_updated":"2026-12-27 01:45:00 EST"}');
        return /_2027\.csv$/.test(file) ? new Response(fix(file)) : new Response(null, { status: 404 });
    });
});
afterEach(() => vi.useRealTimers());
afterAll(() => vi.unstubAllGlobals());

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const answer = (Page: any, path: string) => container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}`), locals: renderLocals({ flagOverrides: { nhl: true } } as Partial<App.Locals>) });
const body = async (Page: any, path: string) => {
    const res = await answer(Page, path);
    expect(res.status).toBe(200);
    const html = withoutRoot(await res.text()).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
    return html.slice(html.indexOf('<h1'));
};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const PAGES: [string, any][] = [['/nhl', Home], ['/nhl/skaters', Skaters], ['/nhl/skaters?view=rapm', Skaters], ['/nhl/goalies', Goalies], ['/nhl/teams', Teams], ['/nhl/games', Games]];

describe('the hockey pages', () => {
    test.each(PAGES)('%s: one heading, the season, no blanks printed as words', async (path, Page) => {
        const html = await body(Page, path);
        expect(html.match(/<h1/g)).toHaveLength(1);
        expect(text(html)).toContain('2026-27');
        expect(text(html)).not.toMatch(/\b(NaN|undefined|null|Infinity)\b/);
        // the site's Bootstrap (5.2) has no one-axis overflow classes: a row that counts on one runs off a phone's screen
        expect(await (await answer(Page, path)).text()).not.toMatch(/overflow-[xy]-auto/);
    });
    test('skaters: best WAR first, and a position filter that holds', async () => {
        const top = fix('nhl_skater_war_2027.csv').split('\n')[1].split(',')[1];
        const name = fix('rosters_2027.csv').split('\n').find((l) => l.startsWith(`${top},`))!.split(',')[1];
        const rows = (await body(Skaters, '/nhl/skaters')).match(/<tr[\s\S]*?<\/tr>/g)!;
        expect(text(rows.find((r) => r.includes('<td'))!)).toContain(name);
        const position = new Map(fix('rosters_2027.csv').split('\n').slice(1).map((l) => [l.split(',')[1], l.split(',')[6]]));
        const named = (html: string) => [...position].filter(([n]) => n && html.includes(`>${n}<`)).map(([, p]) => p);
        const d = named(await body(Skaters, '/nhl/skaters?pos=D'));
        expect(d.length).toBeGreaterThan(5);
        expect(new Set(d)).toEqual(new Set(['D']));
        expect(named(await body(Skaters, '/nhl/skaters?pos=F'))).not.toContain('D');
    });
    test('a team that did not play that season is still the one the menu names', async () => {
        expect(await body(Skaters, '/nhl/skaters?team=ARI')).toMatch(/<option[^>]* selected[^>]*>(ARI|Arizona Coyotes)</);
    });
    test('teams: 32 rows and the day the ratings stop', async () => {
        const html = await body(Teams, '/nhl/teams');
        expect(html.match(/<tbody[\s\S]*?<\/tbody>/g)!.join('').match(/<tr/g)).toHaveLength(32);
        expect(text(html)).toContain('before December 26, 2026');
    });
    test('games: opens on today; a finished day shows scores; an opener has no forecast', async () => {
        expect(text(await body(Games, '/nhl/games'))).toMatch(/UTA at|at UTA/);
        expect(text(await body(Games, '/nhl/games?date=2026-12-26'))).toMatch(/CAR at|at CAR/);
        expect(text(await body(Games, '/nhl/games?date=2026-10-02'))).toContain('No forecast');
    });
    test.each([[Skaters, '/nhl/skaters?season=1999'], [Skaters, '/nhl/skaters?season=2026'], [Games, '/nhl/games?date=2026-08-01'], [Games, '/nhl/games?date=2026-12-32'], [Games, '/nhl/games?date=2026-11-31']])('404: %#', async (Page, path) => {
        container.insertPageRoute('/404', NotFound);
        expect((await answer(Page, path)).status).toBe(404);
    });
    test.each(PAGES)('%s: a failed read is a 503 no one caches, never an empty table', async (path, Page) => {
        down = true;
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const res = await answer(Page, path);
        expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store']);
        expect(log).toHaveBeenCalled();
        log.mockRestore();
    });
});

test('the flag is in preview: visitors do not get the pages', () => {
    expect(FLAGS.nhl).toBe('preview');
    expect(isFeatureEnabled('nhl', {} as App.Locals)).toBe(false);
    expect(isFeatureEnabled('nhl', { preview: true } as App.Locals)).toBe(true);
});
