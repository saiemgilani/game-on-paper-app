import { describe, expect, test } from 'vitest';
import { pickGameColors, pickNflGameColors, NFL_TEAM_COLOR_OVERRIDES } from '../src/utils/misc';

// 'nfl-team-colors' (ACC-2026-0378): ESPN's header colours for the four games in the report
const T = {
    DEN: { id: '7', color: '0a2343', alternateColor: 'fc4c02' },
    NYJ: { id: '20', color: '115740', alternateColor: 'ffffff' },
    PHI: { id: '21', color: '06424d', alternateColor: '000000' },
    IND: { id: '11', color: '003b75', alternateColor: 'ffffff' },
    LV: { id: '13', color: '000000', alternateColor: 'a5acaf' },
    DAL: { id: '6', color: '002a5c', alternateColor: 'b0b7bc' },
};

describe('pickNflGameColors', () => {
    test('DEN at NYJ: Denver reads orange in light mode (today it is navy)', () => {
        expect(pickGameColors(T.NYJ, T.DEN).light).toEqual({ home: '#115740', away: '#0a2343' });
        expect(pickNflGameColors(T.NYJ, T.DEN).light).toEqual({ home: '#115740', away: '#fc4c02' });
    });
    test('IND at PHI: Philadelphia is kelly green, not black, in both themes', () => {
        expect(pickGameColors(T.PHI, T.IND).light.home).toBe('#000000');
        const c = pickNflGameColors(T.PHI, T.IND);
        expect(c.light).toEqual({ home: '#4c9f38', away: '#003b75' });
        expect(c.dark.home).toBe('#4c9f38');
    });
    test('PHI at LV: two dark colours must sit 30 apart, so Philadelphia falls back to kelly', () => {
        expect(pickNflGameColors(T.LV, T.PHI).light).toEqual({ home: '#000000', away: '#4c9f38' });
    });
    test('DAL at PHI: kelly against navy', () => {
        expect(pickNflGameColors(T.PHI, T.DAL).light).toEqual({ home: '#4c9f38', away: '#002a5c' });
    });
    test('team_info rows key by team_id, and an ESPN team listed second still finds the override', () => {
        expect(pickNflGameColors([{ team_id: 7, color: '0a2343' }], T.NYJ).light.home).toBe('#fc4c02');
        expect(pickNflGameColors([null, T.DEN], T.NYJ).light.home).toBe('#fc4c02');
    });
    test('a game with no override and no dark pair is exactly pickGameColors', () => {
        expect(pickNflGameColors(T.NYJ, T.IND)).toEqual(pickGameColors(T.NYJ, T.IND));
        expect(Object.keys(NFL_TEAM_COLOR_OVERRIDES).sort()).toEqual(['21', '7']);
    });
});
