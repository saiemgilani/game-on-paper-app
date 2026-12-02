import { describe, expect, test } from 'vitest';
import { basketballPlayerJsonLd, basketballTeamJsonLd } from '../../src/basketball/jsonLd';

const description = 'A description long enough for a Dataset: shooting, splits and the hex chart for the season.';

describe('basketball team and player JSON-LD', () => {
    test('a college team is an NCAA SportsTeam; an empty season claims no Dataset', () => {
        const full = basketballTeamJsonLd({ league: 'mbb', path: '/mbb/team/251', name: 'Texas Longhorns', seasonLabel: '2025-26', description });
        expect(full).toMatchObject({ '@type': 'SportsTeam', url: 'https://gameonpaper.com/mbb/team/251', memberOf: { name: 'NCAA' } });
        expect(full.subjectOf?.name).toBe('Texas Longhorns 2025-26 shooting');
        const empty = basketballTeamJsonLd({ league: 'wbb', path: '/wbb/team/2579?season=2024', name: 'South Carolina', seasonLabel: '2023-24', description, empty: true });
        expect(empty.url).toBe('https://gameonpaper.com/wbb/team/2579?season=2024');
        expect('subjectOf' in empty).toBe(false);
    });

    test('a player: headshot made absolute, team optional, team page optional', () => {
        const p = basketballPlayerJsonLd({
            league: 'wnba', path: '/wnba/players/1628932', name: 'A Player', seasonLabel: '2026', description,
            image: '/assets/img/headshot.png', team: { name: 'Las Vegas Aces', path: null },
        });
        expect(p).toMatchObject({ '@type': 'Person', '@id': 'https://gameonpaper.com/wnba/players/1628932', image: 'https://gameonpaper.com/assets/img/headshot.png' });
        expect(p.memberOf).toEqual({ '@type': 'SportsTeam', name: 'Las Vegas Aces', sport: 'Basketball', memberOf: { '@type': 'SportsOrganization', name: 'WNBA' } });
        const cdn = basketballPlayerJsonLd({ league: 'nba', path: '/nba/players/2544', name: 'B', seasonLabel: '2025-26', description, image: 'https://cdn.nba.com/headshots/nba/latest/1040x760/2544.png', team: null });
        expect(cdn.image).toBe('https://cdn.nba.com/headshots/nba/latest/1040x760/2544.png');
        expect('memberOf' in cdn).toBe(false);
        expect('image' in basketballPlayerJsonLd({ league: 'mbb', path: '/mbb/players/1', name: 'C', seasonLabel: '2025-26', description, image: null })).toBe(false);
    });

    test('every block is plain JSON (no undefined values to drop silently)', () => {
        const p = basketballPlayerJsonLd({ league: 'nba', path: '/nba/players/2544', name: 'B', seasonLabel: '2025-26', description, team: { name: 'Lakers', path: '/nba/team/1610612747' } });
        expect(JSON.parse(JSON.stringify(p))).toEqual(p);
    });
});
