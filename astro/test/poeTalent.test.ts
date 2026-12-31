import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import type { ShotQualityRow } from '../src/resources/shotQuality';
import { poeTalent } from '../src/utils/poeTalent';

const rows: Record<'nbaTeam' | 'mbbTeam' | 'wnbaGameDay', ShotQualityRow[]> = JSON.parse(
    gunzipSync(readFileSync(new URL('./fixtures/shot-quality.json.gz', import.meta.url))).toString(),
);
const porter = rows.nbaTeam.find(r => r.person_id === 1629008)!;

test('the fitted NBA and MBB estimates preserve sign and damp a nine-shot outlier', () => {
    expect(poeTalent('nba', porter)).toBeCloseTo(2.316527244, 6);
    const nine = rows.nbaTeam.find(r => r.person_id === 1641761)!;
    expect(nine.attempts).toBe(9);
    expect(poeTalent('nba', nine)).toBeCloseTo(-0.423164027, 6);
    expect(poeTalent('mbb', rows.mbbTeam.find(r => r.person_id === 5287474)!)).toBeCloseTo(-4.02206235, 6);
});

test('WNBA and WBB use their own priors on the highest-volume 2026 stints', () => {
    // SDV shot_quality_season player rows captured on Dec 30, 2026.
    expect(poeTalent('wnba', {
        season: 2026, person_id: 1628909, team_id: 1611661325, team_tricode: 'IND', level: 'player', games: 44,
        attempts: 748, makes: 381, pts: 897, xpts: 775.2610074522195, poe: 121.73899254778067,
        poe_se: 31.932280514118197, xpps: 1.0364451971286357, fg_pct_oe: 0.05930916713053553,
    })).toBeCloseTo(12.940563054, 6);
    expect(poeTalent('wbb', {
        season: 2026, person_id: 5174674, team_id: 87, team_tricode: 'ND', level: 'player', games: 36,
        attempts: 714, makes: 339, pts: 714, xpts: 650.1262785896539, poe: 63.87372141034597,
        poe_se: 28.47448905395474, xpps: 0.9105410064280867, fg_pct_oe: 0.050717328558762084,
    })).toBeCloseTo(7.688378481, 6);
});

test('exclude team totals, game rows, malformed stints and seasons outside the fit window', () => {
    expect(poeTalent('nba', rows.nbaTeam.find(r => r.level === 'team')!)).toBeNull();
    expect(poeTalent('wnba', rows.wnbaGameDay[0])).toBeNull();
    for (const change of [
        { season: 2024 }, { season: 2028 }, { game_id: '1' }, { games: undefined }, { attempts: 0 },
        { poe: null }, { poe: NaN }, { poe_se: null }, { poe_se: -1 }, { poe_se: 0 }, { poe_se: Infinity },
        { team_id: 0 }, { person_id: null },
    ]) expect(poeTalent('nba', { ...porter, ...change })).toBeNull();
});
