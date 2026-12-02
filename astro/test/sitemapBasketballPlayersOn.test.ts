import { describe, expect, test, vi } from 'vitest';

// The basketball player sitemaps once the leagues are promoted ('nba', 'wnba', 'mbb', 'wbb': 'on').
// Their own file so the promotion path stays tested while the flags are 'preview'
// (playerSitemapFlags.test.ts covers the shipped flags). The index reads no basketball ids;
// a season file reads its season's shot_season_players rows, mocked here.
vi.mock('../src/utils/features', async (orig) => {
    const real = await orig<typeof import('../src/utils/features')>();
    return { ...real, FLAGS: { ...real.FLAGS, nba: 'on', wnba: 'on', mbb: 'on', wbb: 'on' } };
});

const seasonRows = vi.fn();
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: (season: number, league: string) => seasonRows(season, league),
}));
const footballIds = vi.fn(async () => new Map([[2024, ['4361214']]]));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSitemapIds: (...a: unknown[]) => (footballIds as any)(...a),
}));

import { GET as indexGET } from '../src/pages/sitemap-index.xml';
import { GET as playersGET } from '../src/pages/sitemap-players-[key].xml';
import { listedSeasons } from '../src/basketball/config';
import { BASKETBALL_LEAGUES } from '../src/utils/league';
import { basketballPlayerSitemapFiles, basketballSeasonLastmod } from '../src/utils/sitemap';

// a stand-in Workers Caching provider, so a test sees what each response asked of it
let cacheSets: unknown[] = [];
const cache = { set: (c: unknown) => { cacheSets.push(c); } };
const file = async (key: string) => { cacheSets = []; return (await (playersGET as any)({ params: { key }, cache })) as Response; };
const current = (lg: (typeof BASKETBALL_LEAGUES)[number]) => listedSeasons(lg).at(-1)!;

describe('basketball player sitemaps with the league flags on', () => {
    test('the index lists one file per listed season for each league, newest first, and reads no basketball ids', async () => {
        footballIds.mockClear();
        const xml = await ((await (indexGET as any)({})) as Response).text();
        for (const lg of BASKETBALL_LEAGUES) {
            const seasons = listedSeasons(lg);
            const locs = [...xml.matchAll(new RegExp(`sitemap-players-${lg}-(\\d{4})-(\\d+)\\.xml`, 'g'))];
            expect(locs.map((m) => Number(m[1]))).toEqual([...seasons].reverse());
            expect(locs.every((m) => m[2] === '1')).toBe(true);
            expect(xml).not.toContain(`sitemap-players-${lg}-career`);
        }
        // only football's two leagues were read
        expect(footballIds.mock.calls.map((c: any[]) => c[0]).sort()).toEqual(['cfb', 'nfl'].filter((l) => xml.includes(`sitemap-players-${l}-`)).sort());
        // the college leagues list their dashboard seasons only (shotFirstSeason 2019), never 2018
        expect(xml).not.toContain('sitemap-players-mbb-2018-1.xml');
    });

    test('a current-season file lists each player once at his bare canonical URL', async () => {
        const season = current('nba');
        seasonRows.mockResolvedValueOnce([
            { person_id: 2544, season, attempts: 400 }, { person_id: 1629029, season, attempts: 6 }, { person_id: 1629029, season, attempts: 5 }, // traded: two rows, 11 FGA
            { person_id: null, season, attempts: 50 }, { person_id: 'x1', season, attempts: 50 },
            // the current season is never thin (its bare URL is the player's main page): a 2-shot start is listed
            { person_id: 1630000, season, attempts: 2 },
        ]);
        const res = await file(`nba-${season}-1`);
        expect(res.status).toBe(200);
        expect(res.headers.get('Content-Type')).toContain('application/xml');
        const xml = await res.text();
        const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
        expect(locs).toEqual(['https://gameonpaper.com/nba/players/2544', 'https://gameonpaper.com/nba/players/1629029', 'https://gameonpaper.com/nba/players/1630000']);
        expect(seasonRows).toHaveBeenLastCalledWith(season, 'nba');
        // held for a day in Workers Caching, as football's files are
        expect(cacheSets).toEqual([expect.objectContaining({ maxAge: 86400, tags: ['sitemap'] })]);
    });

    test('a past season lists ?season= URLs, frozen at the day that season was over', async () => {
        seasonRows.mockResolvedValueOnce([{ person_id: 4433134, season: 2023, attempts: 120 }]);
        const xml = await (await file('mbb-2023-1')).text();
        expect(xml).toContain('<loc>https://gameonpaper.com/mbb/players/4433134?season=2023</loc><lastmod>2023-04-30</lastmod><changefreq>yearly</changefreq>');
        seasonRows.mockResolvedValueOnce([{ person_id: 1628932, season: 2015, attempts: 80 }]);
        expect(await (await file('wnba-2015-1')).text()).toContain('<loc>https://gameonpaper.com/wnba/players/1628932?season=2015</loc><lastmod>2015-11-01</lastmod>');
    });

    test('a past season leaves out a thin season (the page is noindex), at exactly the page\'s line', async () => {
        seasonRows.mockResolvedValueOnce([
            { person_id: 10, season: 2024, attempts: 10 }, // exactly THIN_PLAYER_FGA: listed (and indexed)
            { person_id: 9, season: 2024, attempts: 9 }, // one under: left out
            { person_id: 11, season: 2024, attempts: 6 }, { person_id: 11, season: 2024, attempts: 5 }, // traded, 11 charted
            { person_id: 8, season: 2024, attempts: null }, // nothing charted, no box line: left out
            // college 2019-style: 3 charted shots but 262 box-score FGA is a full season, listed
            { person_id: 262, season: 2024, attempts: 3, fga_total: 262 },
        ]);
        const xml = await (await file('nba-2024-1')).text();
        expect([...xml.matchAll(/players\/(\d+)\?season=2024/g)].map((m) => m[1])).toEqual(['10', '11', '262']);
    });
    test('an empty listed season is an empty urlset (the index lists it), a failed read an uncached 503', async () => {
        seasonRows.mockResolvedValueOnce([]);
        const empty = await file(`wbb-${current('wbb')}-1`);
        expect(empty.status).toBe(200);
        expect((await empty.text()).match(/<url>/g)).toBeNull();
        expect(cacheSets).toEqual([false]);
        expect(empty.headers.get('Cache-Control')).toBe('no-store');
        seasonRows.mockRejectedValueOnce(new Error('boom'));
        const failed = await file('wbb-2024-1');
        expect(failed.status).toBe(503);
        expect(failed.headers.get('Cache-Control')).toBe('no-store');
        expect(cacheSets).toEqual([false]);
    });

    test('keys the index never writes are 404s', async () => {
        for (const key of ['nba-career-1', 'nba-2024-2', 'nba-2024-01', 'mbb-2018-1', 'nba-1996-1', `wnba-${current('wnba') + 1}-1`, 'nhl-2024-1']) {
            expect((await file(key)).status, key).toBe(404);
            expect(cacheSets, key).toEqual([false]);
        }
    });

    test('lastmod is today while a season is played and frozen once it is over', () => {
        expect(basketballSeasonLastmod('nba', 2027, '2026-12-02')).toBe('2026-12-02');
        expect(basketballSeasonLastmod('nba', 2026, '2026-12-02')).toBe('2026-07-01');
        expect(basketballSeasonLastmod('wnba', 2026, '2026-12-02')).toBe('2026-11-01');
        expect(basketballSeasonLastmod('wnba', 2026, '2026-08-15')).toBe('2026-08-15');
        expect(basketballSeasonLastmod('mbb', 2027, '2027-05-02')).toBe('2027-04-30');
        // the bubble and the season after it ran late
        expect(basketballSeasonLastmod('nba', 2020, '2026-12-02')).toBe('2020-10-15');
        expect(basketballSeasonLastmod('nba', 2021, '2026-12-02')).toBe('2021-07-25');
    });

    test("the season before the current one keeps today's date in the index: its URLs changed at the season bump", () => {
        for (const lg of BASKETBALL_LEAGUES) {
            const files = basketballPlayerSitemapFiles(lg, '2026-12-02');
            const prev = current(lg) - 1;
            expect(files.find((f) => f.loc.endsWith(`-${prev}-1.xml`))?.lastmod, lg).toBe('2026-12-02');
            const older = files.find((f) => f.loc.endsWith(`-${prev - 1}-1.xml`))!;
            expect(older.lastmod, lg).toBe(basketballSeasonLastmod(lg, prev - 1, '2026-12-02'));
            expect(older.lastmod < '2026-12-02', lg).toBe(true);
        }
    });
});
