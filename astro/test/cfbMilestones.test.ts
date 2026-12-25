/** Season milestones (/milestones): the lists and counts against Python's over the same box scores (test/fixtures/README.md). */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { milestones, type MilestoneBoxRow, type MilestoneGame, type MilestoneStat } from '../src/utils/milestones';

type Season = { teams: [number, string][]; games: MilestoneGame[]; lines: Record<MilestoneStat, MilestoneBoxRow[]>; python: Record<MilestoneStat, { passed: number[]; near: [number, number, number][] }> };
const data = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-milestones.json.gz', import.meta.url))).toString()) as Record<'2025' | '2026', Season>;
const NOW = Date.UTC(2026, 11, 24, 20);
const board = (season: '2025' | '2026', stat: MilestoneStat, now = NOW) => {
    const s = data[season];
    return milestones(stat, s.lines[stat], new Map(s.teams.map(([id, name]) => [String(id), name])), s.games, now);
};

describe('season milestones', () => {
    for (const season of ['2025', '2026'] as const) for (const stat of ['passing', 'rushing', 'receiving'] as const) test(`${season} ${stat}: Python's players and counts`, () => {
        const b = board(season, stat);
        expect(b.passed.map((p) => p.count)).toEqual(data[season].python[stat].passed);
        const near = [...b.close, ...b.short].map((p) => [Number(p.id), p.yards, p.games]).sort((x, y) => x[0] - y[0]);
        expect(near).toEqual([...data[season].python[stat].near].sort((x, y) => x[0] - y[0]));
        for (const p of [...b.close, ...b.short]) { expect(p.need).toBe(p.mark - p.yards); expect(p.need).toBeGreaterThan(0); }
    });
    test('a finished season has nobody with a game to come; on December 24, 2026 some still have a bowl', () => {
        for (const stat of ['passing', 'rushing', 'receiving'] as const) expect(board('2025', stat).close).toEqual([]);
        const close = (['passing', 'rushing', 'receiving'] as const).flatMap((s) => board('2026', s).close);
        expect(close.length).toBeGreaterThan(0);
        for (const p of close) { expect(Date.parse(p.next!.date)).toBeGreaterThan(NOW - 86_400_000); expect(p.next!.opponent.id).not.toBe(p.team.id); }
    });
    test("a repeated line, the team's own line and an unknown team count for nothing", () => {
        const teams = new Map([['1', 'A']]), row = { athlete_id: 5, athlete_name: 'x', team_id: 1, game_id: 1, yards: '950' };
        const b = milestones('rushing', [row, row, { ...row, athlete_id: -1 }, { ...row, athlete_id: 6, team_id: 2 }, { ...row, game_id: 2, yards: null }], teams, [], NOW);
        expect(b.short).toMatchObject([{ id: '5', yards: 950, games: 1, mark: 1000, need: 50 }]);
    });
    test('exactly on a mark has passed it', () => {
        const b = milestones('rushing', [{ athlete_id: 5, athlete_name: 'x', team_id: 1, game_id: 1, yards: 1000 }], new Map([['1', 'A']]), [], NOW);
        expect(b.passed[0].count).toBe(1);
        expect(b.short.map((p) => p.mark)).toEqual([1500]);
    });
});
