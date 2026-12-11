import { describe, expect, test } from 'vitest';
import { GET } from '../src/pages/sitemap.xml';
import { AVAILABLE_SEASONS, CFB_FLAGGED_TEAM_CATEGORIES, teamCategoryFirstSeason } from '../src/utils/constants';
import { FLAGS } from '../src/utils/features';
import { PLUS_TEAM_BOARDS } from '../src/utils/plus';

// The flagged college team boards (Drive Efficiency, Deserved Wins, Position Defense) are listed in the sitemap exactly
// while their flag is 'on', from their first season (Position Defense: 2014, where its route starts), and never for the
// NFL. The expectations follow FLAGS, so rolling a flag back does not fail this file.
const sitemap = async () => (await ((GET as any)({} as any) as Response).text()) as string;
const loc = (path: string) => `<loc>https://gameonpaper.com${path}</loc>`;

async function withFlags<T>(values: Record<string, string>, fn: () => Promise<T>): Promise<T> {
    const was = Object.fromEntries(Object.keys(values).map((k) => [k, (FLAGS as any)[k]]));
    Object.assign(FLAGS, values);
    try { return await fn(); } finally { Object.assign(FLAGS, was); }
}

function expectBoards(xml: string) {
    const seasons = AVAILABLE_SEASONS.filter((y) => xml.includes(loc(`/year/${y}/teams/offensive`)));
    expect(seasons.length).toBeGreaterThan(10);
    for (const [c, flag] of CFB_FLAGGED_TEAM_CATEGORIES) {
        const first = teamCategoryFirstSeason(c) ?? -Infinity;
        for (const y of seasons) {
            const listed = xml.includes(loc(`/year/${y}/teams/${c}`));
            const plusGated = FLAGS['gop-plus'] === 'on' && (PLUS_TEAM_BOARDS as readonly string[]).includes(c);
            expect(listed, `${c} ${y}`).toBe(FLAGS[flag as keyof typeof FLAGS] === 'on' && y >= first && !plusGated);
        }
    }
    expect(xml).not.toMatch(/\/nfl\/year\/\d+\/teams\/(drive-efficiency|deserved-wins|position-defense)/);
}

describe('the flagged college team boards in the sitemap', () => {
    test("'gop-plus' on: the boards Plus gates leave the sitemap (a crawler would get a redirect)", async () => {
        const on = Object.fromEntries([...CFB_FLAGGED_TEAM_CATEGORIES.map(([, f]) => [f, 'on']), ['gop-plus', 'on']]);
        const xml = await withFlags(on, async () => { const x = await sitemap(); expectBoards(x); return x; });
        for (const c of PLUS_TEAM_BOARDS) expect(xml, c).not.toMatch(new RegExp(`\\.com/year/\\d+/teams/${c}</loc>`));
        expect(xml).toContain(loc('/year/2024/teams/offensive'));
    });

    test('as the flags stand: each public board in every listed season from its first, none otherwise', async () => {
        expectBoards(await sitemap());
    });

    test('all three on: Position Defense only from 2014', async () => {
        const on = Object.fromEntries(CFB_FLAGGED_TEAM_CATEGORIES.map(([, f]) => [f, 'on']));
        const xml = await withFlags(on, async () => { const x = await sitemap(); expectBoards(x); return x; });
        expect(xml).toContain(loc('/year/2014/teams/position-defense'));
        expect(xml).not.toContain(loc('/year/2013/teams/position-defense'));
        expect(xml).toContain(loc('/year/2004/teams/drive-efficiency'));
    });

    test('all three off: none listed', async () => {
        const off = Object.fromEntries(CFB_FLAGGED_TEAM_CATEGORIES.map(([, f]) => [f, 'preview']));
        const xml = await withFlags(off, sitemap);
        // college paths only: Fourth Downs and Situational are NFL boards too (/nfl/year/<y>/teams/<slug>)
        for (const [c] of CFB_FLAGGED_TEAM_CATEGORIES) expect(xml).not.toMatch(new RegExp(`\\.com/year/\\d+/teams/${c}</loc>`));
    });
});
