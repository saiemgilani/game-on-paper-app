import { describe, expect, test, vi } from 'vitest';

// The sitemap once the all-time boards are promoted ('all-time-leaderboards': 'on'),
// with the NFL public: the three cfb boards and the /nfl ones. Its own file so the
// promotion path stays tested while the flag is 'preview'.
vi.mock('../src/utils/features', async (orig) => {
    const real = await orig<typeof import('../src/utils/features')>();
    return { ...real, FLAGS: { ...real.FLAGS, 'all-time-leaderboards': 'on', 'team-leaders': 'on', 'special-teams-leaders': 'on' } };
});

import { GET } from '../src/pages/sitemap.xml';
import { FLAGS } from '../src/utils/features';

describe('sitemap.xml with the all-time-leaderboards flag on', () => {
    test('lists each cfb all-time board', async () => {
        const xml: string = await ((GET as any)({} as any) as Response).text();
        for (const c of ['passing', 'rushing', 'receiving']) {
            expect(xml).toContain(`<loc>https://gameonpaper.com/all-time/players/${c}</loc>`);
        }
        expect(xml).toContain('/nfl/all-time/');
        // the leaders boards open on their all-time view (ACC-2026-0450)
        for (const p of ['/leaders/teams', '/nfl/leaders/special-teams']) expect(xml).toContain(`<loc>https://gameonpaper.com${p}</loc>`);
    });

    test("'gop-plus' on: the all-time boards leave the sitemap (Plus gates them; a crawler would get a redirect)", async () => {
        const was = FLAGS['gop-plus'];
        FLAGS['gop-plus'] = 'on';
        try {
            const xml: string = await ((GET as any)({} as any) as Response).text();
            expect(xml).not.toContain('/all-time/players/');
            expect(xml).not.toContain('/leaders/');
            expect(xml).toContain('/teams/offensive</loc>');
        } finally { FLAGS['gop-plus'] = was; }
    });
});
