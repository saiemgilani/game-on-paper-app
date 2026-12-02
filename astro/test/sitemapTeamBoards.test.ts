import { describe, expect, test } from 'vitest';
import { GET } from '../src/pages/sitemap.xml';
import { AVAILABLE_SEASONS, DVP_FIRST_SEASON } from '../src/utils/constants';
import { FLAGS } from '../src/utils/features';

// 'cfb-drive-efficiency' and 'cfb-defense-vs-position' are public (#579): the sitemap lists their college team boards
// like the three original categories, Drive Efficiency every season and Position Defense from its route's 2014 floor.
const sitemap = async () => (await ((GET as any)({} as any) as Response).text()) as string;
const loc = (path: string) => `<loc>https://gameonpaper.com${path}</loc>`;

describe('the college team boards in the sitemap', () => {
    test('both flags are public', () => {
        expect([FLAGS['cfb-drive-efficiency'], FLAGS['cfb-defense-vs-position']]).toEqual(['on', 'on']);
    });

    test('Drive Efficiency in every listed season, Position Defense from 2014, never before', async () => {
        const xml = await sitemap();
        const listed = AVAILABLE_SEASONS.filter((y) => xml.includes(loc(`/year/${y}/teams/offensive`)));
        expect(listed.length).toBeGreaterThan(10);
        for (const y of listed) {
            expect(xml, String(y)).toContain(loc(`/year/${y}/teams/drive-efficiency`));
            if (y >= DVP_FIRST_SEASON) expect(xml, String(y)).toContain(loc(`/year/${y}/teams/position-defense`));
            else expect(xml, String(y)).not.toContain(loc(`/year/${y}/teams/position-defense`));
        }
        expect(xml).not.toContain('/nfl/year/2025/teams/drive-efficiency');
    });

    test('with the flags off, neither board is listed', async () => {
        const was = [FLAGS['cfb-drive-efficiency'], FLAGS['cfb-defense-vs-position']];
        FLAGS['cfb-drive-efficiency'] = 'preview';
        FLAGS['cfb-defense-vs-position'] = 'preview';
        try {
            const xml = await sitemap();
            expect(xml).not.toContain('/teams/drive-efficiency');
            expect(xml).not.toContain('/teams/position-defense');
        } finally {
            [FLAGS['cfb-drive-efficiency'], FLAGS['cfb-defense-vs-position']] = was;
        }
    });
});
