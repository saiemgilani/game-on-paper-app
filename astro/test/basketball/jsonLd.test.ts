import { describe, expect, test } from 'vitest';
import { basketballPlayerJsonLd, basketballTeamJsonLd, seasonCoverage } from '../../src/basketball/jsonLd';
import { jsonLdScript } from '../../src/utils/seo';

const description = 'A description long enough for a Dataset: shooting, splits and the hex chart for the season.';

describe('basketball team and player JSON-LD', () => {
    test('a college team is an NCAA SportsTeam; an empty season claims no Dataset', () => {
        const full = basketballTeamJsonLd({ league: 'mbb', teamId: 251, path: '/mbb/team/251', name: 'Texas Longhorns', season: 2026, seasonLabel: '2025-26', description });
        expect(full).toMatchObject({ '@type': 'SportsTeam', '@id': 'https://gameonpaper.com/mbb/team/251#team', url: 'https://gameonpaper.com/mbb/team/251', memberOf: { name: 'NCAA' } });
        expect(full.subjectOf).toMatchObject({ name: 'Texas Longhorns 2025-26 shooting', temporalCoverage: '2025/2026' });
        const empty = basketballTeamJsonLd({ league: 'wbb', teamId: 2579, path: '/wbb/team/2579?season=2024', name: 'South Carolina', season: 2024, seasonLabel: '2023-24', description, empty: true });
        expect(empty.url).toBe('https://gameonpaper.com/wbb/team/2579?season=2024');
        // the entity is the team across seasons: the same @id on every season's page
        expect(empty['@id']).toBe('https://gameonpaper.com/wbb/team/2579#team');
        expect('subjectOf' in empty).toBe(false);
    });

    test('a player: one @id across seasons, his team the team page node, headshot made absolute', () => {
        const p = basketballPlayerJsonLd({
            league: 'wnba', personId: 1628932, path: '/wnba/players/1628932?season=2024', name: 'A Player', season: 2024, seasonLabel: '2024', description,
            image: '/assets/img/headshot.png', team: { id: 1611661319, name: 'Las Vegas Aces', path: null },
        });
        expect(p).toMatchObject({ '@type': 'Person', '@id': 'https://gameonpaper.com/wnba/players/1628932#person', url: 'https://gameonpaper.com/wnba/players/1628932?season=2024', image: 'https://gameonpaper.com/assets/img/headshot.png' });
        expect(p.memberOf).toEqual({ '@type': 'SportsTeam', '@id': 'https://gameonpaper.com/wnba/team/1611661319#team', name: 'Las Vegas Aces', sport: 'Basketball', memberOf: { '@type': 'SportsOrganization', name: 'WNBA' } });
        expect(p.subjectOf.temporalCoverage).toBe('2024');
        const cdn = basketballPlayerJsonLd({ league: 'nba', personId: 2544, path: '/nba/players/2544', name: 'B', season: 2026, seasonLabel: '2025-26', description, image: 'https://cdn.nba.com/headshots/nba/latest/1040x760/2544.png', team: null });
        expect(cdn.image).toBe('https://cdn.nba.com/headshots/nba/latest/1040x760/2544.png');
        expect('memberOf' in cdn).toBe(false);
        expect('image' in basketballPlayerJsonLd({ league: 'mbb', personId: 1, path: '/mbb/players/1', name: 'C', season: 2026, seasonLabel: '2025-26', description, image: null })).toBe(false);
        // a headshot that is not a URL is left out, never an exception that takes the page down
        expect('image' in basketballPlayerJsonLd({ league: 'mbb', personId: 1, path: '/mbb/players/1', name: 'C', season: 2026, seasonLabel: '2025-26', description, image: 'https://' })).toBe(false);
    });

    test('season coverage is an ISO interval for a season that spans two years', () => {
        expect(seasonCoverage('nba', 2026)).toBe('2025/2026');
        expect(seasonCoverage('mbb', 2019)).toBe('2018/2019');
        expect(seasonCoverage('wnba', 2026)).toBe('2026');
    });

    test('every block is plain JSON, and a name cannot break out of its script tag', () => {
        const p = basketballPlayerJsonLd({ league: 'nba', personId: 2544, path: '/nba/players/2544', name: 'B <!--<script> </script>', season: 2026, seasonLabel: '2025-26', description, team: { id: 1610612747, name: 'Lakers', path: '/nba/team/1610612747' } });
        expect(JSON.parse(JSON.stringify(p))).toEqual(p);
        const tag = jsonLdScript([p]);
        expect(tag).not.toContain('<');
        expect(JSON.parse(tag)).toEqual(p);
    });
});
