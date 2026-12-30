import './helpers/basketballPreview';
import { describe, expect, test, vi } from 'vitest';

// The basketball all-time boards (ACC-2026-0360) in sitemap.xml: listed for a league once both its own flag and
// 'bball-all-time' are 'on', as football's boards are under 'all-time-leaderboards'; never while either is 'preview'
// (the route is the 404 for a crawler), and never while Plus redirects. Flags are flipped per test on the live FLAGS.
vi.mock('../src/utils/features', async (orig) => {
    const real = await orig<typeof import('../src/utils/features')>();
    return { ...real, FLAGS: { ...real.FLAGS } };
});

import { GET } from '../src/pages/sitemap.xml';
import { FLAGS } from '../src/utils/features';
import { BBALL_ALL_TIME_CATEGORIES } from '../src/utils/bballAllTime';

const sitemap = async (flags: Record<string, 'on' | 'off' | 'preview'>) => {
    const was = Object.fromEntries(Object.keys(flags).map((f) => [f, (FLAGS as Record<string, string>)[f]]));
    Object.assign(FLAGS, flags);
    try { return await ((GET as any)({} as any) as Response).text() as string; } finally { Object.assign(FLAGS, was); }
};

describe('sitemap.xml and the basketball all-time boards', () => {
    test("as shipped ('bball-all-time' and every league 'preview'): no basketball board", async () => {
        expect(FLAGS['bball-all-time']).toBe('preview');
        const xml = await sitemap({});
        expect(xml).not.toMatch(/\/(nba|wnba|mbb|wbb)\/all-time\//);
    });

    test("a live league with 'bball-all-time' still 'preview': none", async () => {
        expect(await sitemap({ nba: 'on' })).not.toContain('/nba/all-time/');
    });

    test("'bball-all-time' on with the league still 'preview': none", async () => {
        expect(await sitemap({ 'bball-all-time': 'on' })).not.toMatch(/\/(nba|wnba|mbb|wbb)\/all-time\//);
    });

    test('both on: every board of that league, and no other league', async () => {
        const xml = await sitemap({ nba: 'on', 'bball-all-time': 'on' });
        for (const c of Object.keys(BBALL_ALL_TIME_CATEGORIES)) expect(xml).toContain(`<loc>https://gameonpaper.com/nba/all-time/players/${c}</loc>`);
        expect(xml).not.toMatch(/\/(wnba|mbb|wbb)\/all-time\//);
    });

    test("'gop-plus' on without teasers: they leave (a crawler would get the redirect)", async () => {
        const xml = await sitemap({ nba: 'on', 'bball-all-time': 'on', 'gop-plus': 'on', 'plus-teasers': 'off' });
        expect(xml).not.toContain('/nba/all-time/');
    });

    test("'gop-plus' on with teasers on: they stay (a crawler gets the teaser page)", async () => {
        const xml = await sitemap({ nba: 'on', 'bball-all-time': 'on', 'gop-plus': 'on', 'plus-teasers': 'on' });
        expect(xml).toContain('<loc>https://gameonpaper.com/nba/all-time/players/pts</loc>');
    });
});
