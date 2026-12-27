import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test } from 'vitest';
import { contrastRatio, deltaE2000, GAME_BACKGROUNDS, GAME_COLOR_MIN_CONTRAST, pickGameColors, pickNflGameColors, NFL_TEAM_COLOR_OVERRIDES } from '../src/utils/misc';

// 'nfl-team-colors' (ACC-2026-0378): ESPN's header colours for the four games in the report
const T = {
    DEN: { id: '7', color: '0a2343', alternateColor: 'fc4c02' },
    NYJ: { id: '20', color: '115740', alternateColor: 'ffffff' },
    PHI: { id: '21', color: '06424d', alternateColor: '000000' },
    IND: { id: '11', color: '003b75', alternateColor: 'ffffff' },
    LV: { id: '13', color: '000000', alternateColor: 'a5acaf' },
    DAL: { id: '6', color: '002a5c', alternateColor: 'b0b7bc' },
    BAL: { id: '33', color: '29126f', alternateColor: '000000' },
    ATL: { id: '1', color: 'a71930', alternateColor: '000000' },
    CLE: { id: '5', color: '472a08', alternateColor: 'ff3c00' },
    GB: { id: '9', color: '204e32', alternateColor: 'ffb612' },
    MIA: { id: '15', color: '008e97', alternateColor: 'fc4c02' },
    SEA: { id: '26', color: '002a5c', alternateColor: '69be28' },
    JAX: { id: '30', color: '007487', alternateColor: 'd7a22a' },
};

describe('pickNflGameColors', () => {
    // ACC-2026-0642: near-black navy against dark green read as one team, 32.8 apart
    const CHI = { id: '3', color: '0b1c3a', alternateColor: 'e64100' };
    const DET = { id: '8', color: '0076b6', alternateColor: 'bbbbbb' };
    test.each([
        ['GB', T.GB, { home: '#ffb612', away: '#e64100' }],
        ['NYJ', T.NYJ, { home: '#ffffff', away: '#e64100' }],
        ['JAX', T.JAX, { home: '#007487', away: '#e64100' }],
        ['DET', DET, { home: '#0076b6', away: '#e64100' }],
        ['CLE', T.CLE, { home: '#755330', away: '#4f5a7e' }],
    ] as const)('CHI and %s: on light the Bears are orange, whichever side is home; the dark pair is the one before ACC-2026-0642', (_, opp, dark) => {
        expect(pickNflGameColors(opp, CHI).light).toEqual({ home: `#${opp.color}`, away: '#e64100' });
        expect(pickNflGameColors(CHI, opp).light).toEqual({ home: '#e64100', away: `#${opp.color}` });
        // team_info rows
        const row = (t: { id: string, color: string, alternateColor: string }) => ({ team_id: Number(t.id), color: t.color, alt_color: t.alternateColor });
        expect(pickNflGameColors([null, row(opp)], row(CHI)).light.away).toBe('#e64100');
        expect(pickNflGameColors(opp, CHI).dark).toEqual(dark);
        expect(pickNflGameColors(CHI, opp).dark).toEqual({ home: dark.away, away: dark.home });
    });
    test('the Bears keep navy where it separates, and with no second colour', () => {
        const ARI = { id: '22', color: 'a40227', alternateColor: 'ffffff' };
        expect(pickNflGameColors(ARI, CHI).light).toEqual({ home: '#a40227', away: '#0b1c3a' });
        expect(pickNflGameColors(CHI, T.PHI).light).toEqual({ home: '#0b1c3a', away: '#4c9f38' });
        expect(pickNflGameColors(T.GB, { id: '3', color: '0b1c3a', alternateColor: 'null' }).light.away).toBe('#0b1c3a');
    });
    // the pregame and matchup pages read team_info before ESPN: there the Chargers' blue is 21.7 from Miami's teal, ESPN's is 19.99
    const FINS = { team_id: 15, color: '#008E97', alt_color: '#F58220' };
    test.each([
        ['LAC', { team_id: 24, color: '#007BC7', alt_color: '#ffc20e' }, '#007bc7', ['light', 'dark']],
        ['DET', { team_id: 8, color: '#0076B6', alt_color: '#B0B7BC' }, '#0076b6', ['light', 'dark']],
        ['HOU', { team_id: 34, color: '#03202F', alt_color: '#A71930' }, '#465f71', ['dark']],
    ] as const)('MIA and %s: the Dolphins are orange, whichever side is home, and the opponent keeps its colour', (_, opp, color, themes) => {
        for (const theme of themes) {
            expect(pickNflGameColors(FINS, opp)[theme]).toEqual({ home: '#f58220', away: color });
            expect(pickNflGameColors(opp, FINS)[theme]).toEqual({ home: color, away: '#f58220' });
            expect(pickNflGameColors([FINS, T.MIA], [opp, null])[theme]).toEqual({ home: '#f58220', away: color });
        }
    });
    test('the Dolphins keep teal where it separates, and with no second colour', () => {
        const BUF = { team_id: 2, color: '#00338D', alt_color: '#C60C30' }, LAC = { team_id: 24, color: '#007BC7', alt_color: '#ffc20e' };
        expect(pickNflGameColors(FINS, BUF).light).toEqual({ home: '#008e97', away: '#00338d' });
        expect(pickNflGameColors(T.LV, T.MIA).dark).toEqual({ home: '#a5acaf', away: '#008e97' });
        expect(pickNflGameColors({ ...FINS, alt_color: 'null' }, LAC).light.home).toBe('#008e97');
    });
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
    test('LV at PHI: kelly against black in light; Las Vegas is its silver in dark', () => {
        const c = pickNflGameColors(T.PHI, T.LV);
        expect(c.light).toEqual({ home: '#4c9f38', away: '#000000' });
        expect(c.dark).toEqual({ home: '#4c9f38', away: '#a5acaf' }); // kelly stays: a clear pair is never re-picked
    });
    test('CLE at ATL: two dimmed colours on the dark theme, ΔE 24 apart, are re-picked there', () => {
        const before = pickGameColors(T.ATL, T.CLE).dark, after = pickNflGameColors(T.ATL, T.CLE).dark;
        expect(deltaE2000(before.home, before.away)).toBeLessThan(30);
        expect(deltaE2000(after.home, after.away)).toBeGreaterThanOrEqual(30);
    });
    test('a dark pair is re-picked in the dark theme too (its lifted colours sat ΔE 21 apart)', () => {
        const before = pickGameColors(T.PHI, T.BAL).dark, after = pickNflGameColors(T.PHI, T.BAL).dark;
        expect(deltaE2000(before.home, before.away)).toBeLessThan(30);
        expect(deltaE2000(after.home, after.away)).toBeGreaterThanOrEqual(30);
    });
    test('DAL at PHI: kelly against navy', () => {
        expect(pickNflGameColors(T.PHI, T.DAL).light).toEqual({ home: '#4c9f38', away: '#002a5c' });
    });
    // NM-0570: the Eagles chart in midnight green or kelly, so an opponent's own green reads as the same team at any lightness
    test.each([
        ['GB', { home: '#06424d', away: '#d99600' }, { home: '#4c9f38', away: '#ffb612' }],
        ['NYJ', { home: '#06424d', away: '#a3a3a3' }, { home: '#4c9f38', away: '#ffffff' }],
        ['MIA', { home: '#06424d', away: '#fc4c02' }, { home: '#4c9f38', away: '#fc4c02' }],
        ['SEA', { home: '#4c9f38', away: '#002a5c' }, { home: '#4c9f38', away: '#445991' }],
    ] as const)('%s and PHI: the opponent is never green, whichever side is home', (opp, light, dark) => {
        const flip = (p: { home: string, away: string }) => ({ home: p.away, away: p.home });
        expect(pickNflGameColors(T.PHI, T[opp])).toEqual({ light, dark });
        expect(pickNflGameColors(T[opp], T.PHI)).toEqual({ light: flip(light), dark: flip(dark) });
        // the matchup page's team_info rows (team_id, alt_color), and a missing first source
        const row = (t: { id: string, color: string, alternateColor: string }) => ({ team_id: Number(t.id), color: t.color, alt_color: t.alternateColor });
        expect(pickNflGameColors(row(T.PHI), row(T[opp]))).toEqual({ light, dark });
        expect(pickNflGameColors([null, T[opp]], [null, T.PHI])).toEqual({ light: flip(light), dark: flip(dark) });
        for (const [theme, pair] of [['light', light], ['dark', dark]] as const) {
            expect(deltaE2000(pair.home, pair.away)).toBeGreaterThanOrEqual(30);
            for (const c of [pair.home, pair.away]) expect(contrastRatio(c, GAME_BACKGROUNDS[theme])).toBeGreaterThanOrEqual(GAME_COLOR_MIN_CONTRAST);
        }
    });
    test('an opponent with only greens keeps the pair it had', () => {
        const kept = { light: { home: '#4c9f38', away: '#204e32' }, dark: { home: '#4c9f38', away: '#366446' } };
        for (const alternateColor of ['null', '204e32']) expect(pickNflGameColors(T.PHI, { id: '9', color: '204e32', alternateColor })).toEqual(kept);
    });
    test('Jacksonville keeps its blue-teal, and two green teams without the Eagles are untouched', () => {
        expect(pickNflGameColors(T.PHI, T.JAX).light).toEqual({ home: '#4c9f38', away: '#007487' });
        expect(pickNflGameColors(T.MIA, T.NYJ)).toEqual(pickGameColors(T.MIA, T.NYJ));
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

// the call sites outside GamePage (gameColors.render.test.ts) read the league and the flag the same way
describe('call sites', () => {
    const spot = { x: 40, offense: 'home' as const, toGo: 60, redZone: false, downDistance: null };
    const strip = async (league: 'nfl' | 'cfb', on?: boolean) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Strip } = await import('../src/components/game/BallSpotStrip.astro');
        const html = await container.renderToString(Strip, {
            props: { spot, homeTeam: { ...T.PHI, abbreviation: 'PHI' }, awayTeam: { ...T.LV, abbreviation: 'LV' } },
            locals: { league, ...(on === undefined ? {} : { flagOverrides: { 'nfl-team-colors': on } }) } as any,
        });
        return /--ez-home:(#[0-9a-f]{6})/.exec(html)![1];
    };
    test('the ball-spot strip: NFL with the flag on reads the NFL picks; off, or college, it does not', async () => {
        expect(await strip('nfl', true)).toBe(pickNflGameColors(T.PHI, T.LV).light.home);
        expect(await strip('nfl', false)).toBe(pickGameColors(T.PHI, T.LV).light.home);
        expect(await strip('cfb', true)).toBe(pickGameColors(T.PHI, T.LV).light.home);
        expect(pickNflGameColors(T.PHI, T.LV).light.home).not.toBe(pickGameColors(T.PHI, T.LV).light.home);
    });
    test('public since 2026-12-22: a visitor with no preview or override reads the NFL picks; college does not', async () => {
        expect(await strip('nfl')).toBe(pickNflGameColors(T.PHI, T.LV).light.home);
        expect(await strip('cfb')).toBe(pickGameColors(T.PHI, T.LV).light.home);
    });
    test('the matchup view: NFL with the flag on reads the NFL picks; college does not', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: View } = await import('../src/components/game/MatchupView.astro');
        const eagles = { team_id: 21, color: '06424d', alt_color: '000000' }, raiders = { team_id: 13, color: '000000', alt_color: 'a5acaf' };
        const dolphins = { team_id: 15, color: '#008E97', alt_color: '#F58220' }, chargers = { team_id: 24, color: '#007BC7', alt_color: '#ffc20e' };
        const radar = async (league: 'nfl' | 'cfb', home: object = eagles, away: object = raiders) => {
            const html = await container.renderToString(View, {
                props: { homeTeamSeason: { team: home, events: [] }, awayTeamSeason: { team: away, events: [] }, homeTeamSummary: null, awayTeamSummary: null, matchupHistory: [] } as any,
                locals: { league, flagOverrides: { 'game-colours': true, 'nfl-team-colors': true } } as any,
            });
            const props = html.replace(/&quot;/g, '"').match(/MatchupRadarChart[^>]*/)![0];
            return /"home":\[0,"(#[0-9a-f]{6})"\]/.exec(props)![1];
        };
        expect(await radar('nfl')).toBe(pickNflGameColors(eagles, raiders).light.home);
        expect(await radar('cfb')).toBe(pickGameColors(eagles, raiders).light.home);
        expect(pickNflGameColors(eagles, raiders).light.home).not.toBe(pickGameColors(eagles, raiders).light.home);
        expect(await radar('nfl', dolphins, chargers)).toBe('#f58220');
    });
});
