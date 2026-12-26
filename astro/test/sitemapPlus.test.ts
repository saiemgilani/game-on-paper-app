import { afterEach, describe, expect, test, vi } from 'vitest';

// The sitemap once Plus is on sale (docs/plus-search-plan.md): every feature flag 'on', as after the last of them is
// promoted, so a board added to Plus without its sitemap rule fails here before the launch does it in search results.
vi.mock('../src/utils/features', async (orig) => {
    const real = await orig<typeof import('../src/utils/features')>();
    return { ...real, FLAGS: { ...real.FLAGS } };
});
const sale = vi.hoisted(() => ({ since: null as string | null }));
vi.mock('../src/utils/plus', async (orig) => {
    const real = await orig<typeof import('../src/utils/plus')>();
    return { ...real, get PLUS_ON_SALE_SINCE() { return sale.since; } };
});

import { GET } from '../src/pages/sitemap.xml';
import { FLAGS } from '../src/utils/features';
import { isPlusGatedPage, isPlusPath, plusTeaserDefault, plusTeaserPage } from '../src/utils/plus';

const shipped = { ...FLAGS };
afterEach(() => { Object.assign(FLAGS, shipped); sale.since = null; });

const ORIGIN = 'https://gameonpaper.com';
const sitemap = async (): Promise<string> => ((GET as any)({} as any) as Response).text();
/** Every sitemap URL with all flags 'on' but the ones named. */
async function urls(but: Record<string, string>): Promise<URL[]> {
    for (const f of Object.keys(FLAGS)) (FLAGS as Record<string, string>)[f] = 'on';
    Object.assign(FLAGS, but);
    const xml = await sitemap();
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1].replaceAll('&amp;', '&')));
}
const overrides = (but: Record<string, string>) => ({ flagOverrides: Object.fromEntries(Object.keys(FLAGS).map((f) => [f, (but[f] ?? 'on') === 'on'])) });

describe('sitemap.xml once Plus is on sale', () => {
    test('with teasers: a gated page is listed only where a crawler gets its teaser, never a redirect', async () => {
        const all = await urls({});
        const locals = overrides({});
        const gated = all.filter((u) => isPlusGatedPage(u.pathname, locals, u.searchParams));
        expect(gated.length).toBeGreaterThan(50);
        const redirects = gated.filter((u) => !plusTeaserPage(u.pathname, locals, u.searchParams) || plusTeaserDefault(u.pathname, u.searchParams) !== null);
        expect(redirects.map((u) => u.pathname + u.search)).toEqual([]);
        expect(all.filter((u) => isPlusPath(u.pathname))).toEqual([]);
    });

    test('without teasers: no gated page is listed', async () => {
        const but = { 'plus-teasers': 'off' };
        const locals = overrides(but);
        expect((await urls(but)).filter((u) => isPlusGatedPage(u.pathname, locals, u.searchParams)).map((u) => u.pathname + u.search)).toEqual([]);
    });

    test("a finished season's Plus board is dated the day Plus went on sale, an open board stays pinned", async () => {
        FLAGS['gop-plus'] = 'on';
        FLAGS['plus-teasers'] = 'on';
        const lastmod = async (path: string) => new RegExp(`<loc>${ORIGIN}${path}</loc><lastmod>([^<]+)<`).exec(await sitemap())?.[1];
        const frozen = await lastmod('/year/2015/teams/drive-efficiency');
        expect(frozen).toBe('2016-01-15');
        sale.since = '2027-01-05';
        expect(await lastmod('/year/2015/teams/drive-efficiency')).toBe('2027-01-05');
        expect(await lastmod('/year/2015/teams/differential')).toBe(frozen);
        FLAGS['gop-plus'] = 'preview';
        expect(await lastmod('/year/2015/teams/drive-efficiency')).toBe(frozen);
    });

    test('/pricing is listed once Plus or Pro is on sale, and only then', async () => {
        const listed = async (plus: string, pro: string) => {
            Object.assign(FLAGS, { 'gop-plus': plus, pro });
            return (await sitemap()).includes(`<loc>${ORIGIN}/pricing</loc>`);
        };
        expect([await listed('preview', 'preview'), await listed('on', 'preview'), await listed('preview', 'on')]).toEqual([false, true, true]);
    });

    // the launch pull request turns the flag 'on' and sets the day in one change (docs/plus-search-plan.md)
    test("PLUS_ON_SALE_SINCE is a day once 'gop-plus' ships 'on'", async () => {
        const { PLUS_ON_SALE_SINCE } = await vi.importActual<typeof import('../src/utils/plus')>('../src/utils/plus');
        if ((shipped as Record<string, string>)['gop-plus'] === 'on') expect(PLUS_ON_SALE_SINCE).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        else expect(PLUS_ON_SALE_SINCE).toBeNull();
    });
});
