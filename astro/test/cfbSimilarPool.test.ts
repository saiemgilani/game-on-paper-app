import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { similarSeasons, type SimilarRow } from '../src/utils/cfbSimilarSeasons';

const pack = JSON.parse(readFileSync(new URL('./fixtures/cfb-similar-seasons.json', import.meta.url), 'utf8')).rb;
const rows = pack.rows.map((r: unknown[]) => Object.fromEntries(pack.columns.map((c: string, i: number) => [c, r[i]]))) as SimilarRow[];
const season = (data: SimilarRow[]) => similarSeasons(data, 'RB', '4890973', 2024);
const own = rows.find(r => r.player_id === 4890973 && r.season === 2024)!;

test('eligible players keep the independent 443-season reference ranking', () => {
    const result = season(rows)!;
    expect(result.pool).toBe(443);
    expect(result.matches.slice(0, 4).map(r => r.match)).toEqual([47, 42, 27, 25]);
});

test('invalid player and team identities never enter the ranking scale', () => {
    const invalid = [{ ...own, player_id: '04890973' }, { ...own, player_id: 4890973.1 }, { ...own, player_id: rows[0].player_id, pos_team_id: 0 }];
    expect(season([...rows, ...invalid])).toEqual(season(rows));
});

test('an entire cohort before usage coverage cannot alter the rankings', () => {
    expect(season([...rows, ...rows.map(r => ({ ...r, season: 2013 }))])).toEqual(season(rows));
});

test.each([{ rushes: 371.5 }, { games: -14 }, { games: 14.5 }, { first_down_share: 1.01 }, { first_down_share: -0.1 }])('rejects an impossible season metric %j', change => {
    expect(season(rows.map(r => r === own ? { ...r, ...change } : r))).toBeNull();
});

test('equal workloads cannot pick a conflicting stat line or school by arrival order', () => {
    expect(season([...rows, own])).toEqual(season(rows));
    for (const duplicate of [{ ...own, rush_yards: 0 }, { ...own, pos_team_id: rows[0].pos_team_id }]) {
        expect(season([duplicate, ...rows])).toBeNull();
        expect(season([...rows, duplicate])).toBeNull();
    }
});
