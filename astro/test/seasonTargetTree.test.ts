import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { applyGameSet, seasonTeams } from '../src/utils/gameSet';
import { seasonTargetTree, seasonUsageBox, type SeasonUsageRow } from '../src/utils/seasonTargetTree';
import { buildTargetTree } from '../src/utils/targetTree';

// Real 2025 bodies: the Data API's adv_player_usage rows for Alabama (cfb 333, 15 games) and Kansas City
// (nfl 12, 17 games), and the season's team_opponent_splits + team_summaries the game-set panel reads.
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const usage: Record<string, SeasonUsageRow[]> = {
    cfb: gz('season-usage-cfb-333-2025.json.gz').data,
    nfl: gz('season-usage-nfl-12-2025.json.gz').data,
};
const sets: Record<string, any> = { cfb: gz('team-game-sets-cfb-2025.json.gz'), nfl: gz('team-game-sets-nfl-2025.json.gz') };
const ID = { cfb: '333', nfl: '12' } as const;

/** team_targets once per game: every row of a game carries the same count */
const perGameTeamTargets = (rows: SeasonUsageRow[]) => {
    const g = new Map<string, Set<number>>();
    for (const r of rows) g.set(String(r.game_id), (g.get(String(r.game_id)) ?? new Set()).add(Number(r.team_targets)));
    return g;
};

describe.each(['cfb', 'nfl'] as const)('%s', (league) => {
    const rows = usage[league];
    const id = ID[league];

    test('the fixture: one team_targets per game, the premise of summing it once per game', () => {
        for (const [game, counts] of perGameTeamTargets(rows)) expect(counts.size, game).toBe(1);
    });

    test('all games: each receiver his summed targets, the team its per-game totals summed', () => {
        const box = seasonUsageBox(rows, id);
        const want = new Map<string, number>();
        // an id-less row (NFL: "M.Brown") is keyed on its name
        const keyOf = (r: { player_id: unknown, player_name: string | null }) => (r.player_id != null ? `id:${r.player_id}` : `name:${r.player_name}`);
        for (const r of rows) want.set(keyOf(r), (want.get(keyOf(r)) ?? 0) + Number(r.targets ?? 0));
        // nfl: the id-less "M.Brown" rows fold into Hollywood Brown (tested below)
        const folded = league === 'nfl' ? 1 : 0;
        expect((box.player_usage as any[]).length).toBe(want.size - folded);
        for (const p of box.player_usage as any[]) if (p.player_id !== '4241372') expect(p.targets, p.player_name).toBe(want.get(keyOf(p)));
        const team = [...perGameTeamTargets(rows).values()].reduce((s, c) => s + [...c][0], 0);
        expect((box.team_usage as any[])[0].targets).toBe(team);
        const tree = buildTargetTree(box, id)!;
        expect(tree.total).toBe(team);
        expect(tree.named).toBe([...want.values()].reduce((s, v) => s + v, 0));
        expect(tree.named).toBeLessThanOrEqual(tree.total);
        // shares sum to one with the unnamed arc
        const leaves = tree.groups.flatMap((g) => g.leaves).reduce((s, l) => s + l.share, 0);
        expect(leaves + tree.unnamed / tree.total).toBeCloseTo(1, 12);
    });

    test('a receiver keeps one group over the season', () => {
        const box = seasonUsageBox(rows, id);
        const ids = (box.player_usage as any[]).map((p) => p.player_id);
        expect(new Set(ids).size).toBe(ids.length);
        expect((box.player_usage as any[]).filter((p) => p.position_group).length).toBeGreaterThan(5);
    });
});

describe('game sets', () => {
    const teams = seasonTeams(sets.cfb.summaries.data);
    const splits = sets.cfb.splits.data;

    test('cfb vs FBS: Alabama drops its FCS game (2197) and keeps the rest', () => {
        const t = seasonTargetTree(usage.cfb, splits, teams, '333', 'nofcs', 'cfb')!;
        expect(t.set).toBe('nofcs');
        const kept = new Set(applyGameSet(splits.filter((r: any) => r.team_id === 333), 'nofcs', teams).map((r: any) => String(r.game_id)));
        const fcs = splits.find((r: any) => r.team_id === 333 && r.opponent_id === 2197).game_id;
        expect(kept.has(String(fcs))).toBe(false);
        expect(t.games).toBe(14);
        const all = seasonTargetTree(usage.cfb, splits, teams, '333', 'all', 'cfb')!;
        expect(all.games).toBe(15);
        const fcsTargets = usage.cfb.find((r) => r.game_id === fcs)!.team_targets!;
        expect(buildTargetTree(t.box, '333')!.total).toBe(buildTargetTree(all.box, '333')!.total - fcsTargets);
    });

    test('cfb: every set Alabama has a game in is offered, all first; an unknown set reads as all', () => {
        const t = seasonTargetTree(usage.cfb, splits, teams, '333', 'bogus' as any, 'cfb')!;
        expect(t.set).toBe('all');
        expect(t.sets[0]).toBe('all');
        expect(t.sets).toContain('nofcs');
        expect(t.sets).toContain('conf');
        expect(seasonTargetTree(usage.cfb, splits, teams, '333', 'last4', 'cfb')!.games).toBe(4);
    });

    test('nfl: no "vs FBS"', () => {
        const t = seasonTargetTree(usage.nfl, sets.nfl.splits.data, seasonTeams(sets.nfl.summaries.data), '12', 'nofcs', 'nfl')!;
        expect(t.sets).not.toContain('nofcs');
        expect(t.set).toBe('all');
    });

    test('no membership (a failed read): Conference and vs FBS keep no game and are not offered; the rest still are', () => {
        const t = seasonTargetTree(usage.cfb, splits, new Map(), '333', 'home', 'cfb')!;
        expect(t.sets).toEqual(['all', 'home', 'away', 'wins', 'losses', 'last4']);
        expect(t.set).toBe('home');
        expect(seasonTargetTree(usage.cfb, splits, new Map(), '333', 'nofcs', 'cfb')!.set).toBe('all');
    });

    test('no splits (a failed read): only all games, whatever was asked', () => {
        const t = seasonTargetTree(usage.cfb, null, teams, '333', 'nofcs', 'cfb')!;
        expect(t.sets).toEqual(['all']);
        expect(t.set).toBe('all');
        expect(t.games).toBe(15);
    });

    test('a game in the set with no usage rows yet: Last 4 counts the four Team Stats counts and says one is missing', () => {
        const last4 = applyGameSet(splits.filter((r: any) => r.team_id === 333), 'last4', teams).map((r: any) => r.game_id);
        const missing = last4[last4.length - 1];
        const t = seasonTargetTree(usage.cfb.filter((r) => r.game_id !== missing), splits, teams, '333', 'last4', 'cfb')!;
        expect(t.setGames).toBe(4);
        expect(t.games).toBe(3);
        const whole = seasonTargetTree(usage.cfb, splits, teams, '333', 'last4', 'cfb')!;
        expect([whole.games, whole.setGames]).toEqual([4, 4]);
    });

    test('All Games is the splits\' games: a missing usage game is named, a usage game the splits lack is left out', () => {
        const own = splits.filter((r: any) => r.team_id === 333);
        const latest = applyGameSet(own, 'last4', teams).map((r: any) => r.game_id).at(-1);
        const short = seasonTargetTree(usage.cfb.filter((r) => r.game_id !== latest), splits, teams, '333', 'all', 'cfb')!;
        expect([short.games, short.setGames]).toEqual([14, 15]);
        const extra = [...usage.cfb, { ...usage.cfb[0], game_id: 999999999, targets: 50, team_targets: 50 }];
        const t = seasonTargetTree(extra, splits, teams, '333', 'all', 'cfb')!;
        expect([t.games, t.setGames]).toEqual([15, 15]);
        expect(buildTargetTree(t.box, '333')!.total).toBe(buildTargetTree(seasonTargetTree(usage.cfb, splits, teams, '333', 'all', 'cfb')!.box, '333')!.total);
    });

    test('a set whose games all lack usage rows is not offered (it would draw no tree and hide the panel)', () => {
        const away = new Set(applyGameSet(splits.filter((r: any) => r.team_id === 333), 'away', teams).map((r: any) => r.game_id));
        expect(away.size).toBeGreaterThan(0);
        const t = seasonTargetTree(usage.cfb.filter((r) => !away.has(r.game_id)), splits, teams, '333', 'away', 'cfb')!;
        expect(t.sets).not.toContain('away');
        expect(t.sets).toContain('home');
        expect(t.set).toBe('all');
    });

    test('no usage rows: no tree', () => {
        expect(seasonTargetTree([], splits, teams, '333', 'all', 'cfb')).toBeNull();
        expect(seasonTargetTree(null, splits, teams, '333', 'all', 'cfb')).toBeNull();
    });
});

test('nfl: the id-less "M.Brown" rows are Hollywood Brown\'s, the season\'s only Brown with an id', () => {
    const box = seasonUsageBox(usage.nfl, '12');
    const names = (box.player_usage as any[]).map((p) => p.player_name);
    expect(names).not.toContain('M.Brown');
    expect(usage.nfl.filter((r) => r.player_name === 'M.Brown')).toHaveLength(2);
    const want = usage.nfl.filter((r) => String(r.player_id) === '4241372' || r.player_name === 'M.Brown').reduce((s, r) => s + Number(r.targets), 0);
    const hb = (box.player_usage as any[]).find((p) => p.player_id === '4241372');
    expect([hb.player_name, hb.position_group, hb.targets]).toEqual(['Hollywood Brown', 'WR', want]);
});

test('the name and group are each the most frequent over the season, the first alphabetically on a tie', () => {
    const box = seasonUsageBox(usage.nfl, '12');
    // 15 rows as 'JuJu Smith-Schuster', one as 'J.Smith-Schuster'
    expect((box.player_usage as any[]).find((p) => p.player_id === '3120348').player_name).toBe('JuJu Smith-Schuster');
    const tie = seasonUsageBox([
        { game_id: 1, player_id: 9, player_name: 'A Player', position_group: 'WR', targets: 1, team_targets: 5 },
        { game_id: 2, player_id: 9, player_name: 'A Player', position_group: 'TE', targets: 1, team_targets: 5 },
    ], 5);
    expect((tie.player_usage as any[])[0].position_group).toBe('TE');
});

test('an id-less row with no surname match, or one two receivers share, keeps its own name', () => {
    const rows: SeasonUsageRow[] = [
        { game_id: 1, player_id: 7, player_name: 'Ann Smith', position_group: 'WR', targets: 2, team_targets: 9 },
        { game_id: 1, player_id: 8, player_name: 'Bea Smith', position_group: 'TE', targets: 2, team_targets: 9 },
        { game_id: 1, player_id: null, player_name: 'C.Smith', position_group: null, targets: 1, team_targets: 9 },
        { game_id: 1, player_id: 6, player_name: 'Dee Jones', position_group: 'RB', targets: 1, team_targets: 9 },
        { game_id: 1, player_id: null, player_name: 'Eve Jones', position_group: null, targets: 1, team_targets: 9 },
    ];
    // a shared surname folds nothing; a full name with no id is someone else
    expect((seasonUsageBox(rows, 5).player_usage as any[]).map((p) => [p.player_id, p.player_name])).toEqual([['7', 'Ann Smith'], ['8', 'Bea Smith'], [null, 'C.Smith'], ['6', 'Dee Jones'], [null, 'Eve Jones']]);
});

test('a set that drops one of two same-surname receivers does not hand the id-less row to the other', () => {
    // Ann Smith plays at home, Bea Smith away, "C.Smith" (no id) at home: over the season "Smith" is two players
    const rows: SeasonUsageRow[] = [
        { game_id: 1, player_id: 7, player_name: 'Ann Smith', position_group: 'WR', targets: 2, team_targets: 9 },
        { game_id: 1, player_id: null, player_name: 'C.Smith', position_group: null, targets: 1, team_targets: 9 },
        { game_id: 2, player_id: 8, player_name: 'Bea Smith', position_group: 'TE', targets: 2, team_targets: 9 },
    ];
    const splits = [
        { team_id: 5, game_id: 1, is_home: true, opponent_id: 1, season_type: 2, week: 1 },
        { team_id: 5, game_id: 2, is_home: false, opponent_id: 2, season_type: 2, week: 2 },
    ] as any[];
    const t = seasonTargetTree(rows, splits, new Map(), '5', 'home', 'cfb')!;
    expect((t.box.player_usage as any[]).map((p) => [p.player_id, p.player_name, p.targets])).toEqual([['7', 'Ann Smith', 2], [null, 'C.Smith', 1]]);
});

test('an id-less receiver is keyed on his name, and two such rows merge', () => {
    const rows: SeasonUsageRow[] = [
        { game_id: 1, player_id: null, player_name: 'A Receiver', position_group: 'WR', targets: 3, team_targets: 10 },
        { game_id: 2, player_id: null, player_name: 'A Receiver', position_group: 'WR', targets: 2, team_targets: 12 },
        { game_id: 2, player_id: 7, player_name: 'B Receiver', position_group: 'TE', targets: 4, team_targets: 12 },
    ];
    const box = seasonUsageBox(rows, 5);
    expect((box.player_usage as any[]).map((p) => [p.player_name, p.targets])).toEqual([['A Receiver', 5], ['B Receiver', 4]]);
    expect((box.team_usage as any[])[0]).toEqual({ pos_team: '5', targets: 22, targets_known: true });
});

test("a game with a named target but no team count marks the season's count unknown", () => {
    const rows: SeasonUsageRow[] = [
        { game_id: 1, player_id: 7, player_name: 'B Receiver', position_group: 'TE', targets: 4, team_targets: 12 },
        { game_id: 2, player_id: 7, player_name: 'B Receiver', position_group: 'TE', targets: 3, team_targets: null },
        // a game whose rows carry no target needs no count
        { game_id: 3, player_id: 7, player_name: 'B Receiver', position_group: 'TE', targets: 0, team_targets: null },
    ];
    expect((seasonUsageBox(rows, 5).team_usage as any[])[0]).toEqual({ pos_team: '5', targets: 12, targets_known: false });
    // one row of the game carrying it is enough
    const other = { game_id: 2, player_id: 8, player_name: 'C Receiver', position_group: 'WR', targets: 1, team_targets: 9 };
    expect((seasonUsageBox([...rows, other], 5).team_usage as any[])[0]).toEqual({ pos_team: '5', targets: 21, targets_known: true });
    expect((seasonUsageBox(rows.filter((r) => r.game_id !== 2), 5).team_usage as any[])[0].targets_known).toBe(true);
});

describe("target_epa ('target-tree-epa')", () => {
    const rows = usage.cfb;
    const byName = (box: Partial<Record<string, any>>, name: string) => (box.player_usage as any[]).find((p) => p.player_name === name);

    test('each receiver his game rows summed (Alabama 2025: Bernard 102 targets, 42.46 target EPA)', () => {
        const box = seasonUsageBox(rows, '333');
        expect(byName(box, 'Germie Bernard')).toMatchObject({ targets: 102 });
        expect(byName(box, 'Germie Bernard').target_epa).toBeCloseTo(42.462035, 5);
        for (const p of box.player_usage as any[]) {
            const own = rows.filter((r) => String(r.player_id) === String(p.player_id));
            expect(p.target_epa, p.player_name).toBeCloseTo(own.reduce((s, r) => s + Number(r.target_epa), 0), 9);
        }
    });

    test('a game row with targets but no target_epa: his season value is null, never a partial sum', () => {
        let dropped = false;
        const holed = rows.map((r) => {
            if (!dropped && r.player_name === 'Germie Bernard' && Number(r.targets) > 0) { dropped = true; return { ...r, target_epa: null }; }
            return r;
        });
        const box = seasonUsageBox(holed, '333');
        expect(byName(box, 'Germie Bernard').target_epa).toBeNull();
        expect(byName(box, 'Isaiah Horton').target_epa).toBeCloseTo(45.550483, 5);
    });

    test('a row with no target leaves the sum alone, whatever its target_epa', () => {
        const extra = { ...rows.find((r) => r.player_name === 'Isaiah Horton')!, game_id: 1, targets: 0, target_epa: null };
        expect(byName(seasonUsageBox([...rows, extra], '333'), 'Isaiah Horton').target_epa).toBeCloseTo(45.550483, 5);
    });

    test('nfl rows (the rev16 release): each receiver his game rows summed (Kansas City 2025: Kelce 108 targets, 36.41)', () => {
        const box = seasonUsageBox(usage.nfl, '12');
        expect(byName(box, 'Travis Kelce')).toMatchObject({ targets: 108 });
        expect(byName(box, 'Travis Kelce').target_epa).toBeCloseTo(36.405275, 5);
        const withTargets = (box.player_usage as any[]).filter((p) => p.targets > 0);
        // 18 receivers by id: the id-less "M.Brown" rows fold into Hollywood Brown's (the only Brown with an id)
        expect(withTargets.length).toBe(18);
        expect(withTargets.every((p) => p.player_id != null)).toBe(true);
        const targeted = usage.nfl.filter((r: any) => Number(r.targets) > 0);
        const epaOf = (rs: any[]) => rs.reduce((s: number, r: any) => s + Number(r.target_epa), 0);
        const folded = targeted.filter((r: any) => r.player_id == null);
        expect(folded.map((r: any) => r.player_name)).toEqual(['M.Brown', 'M.Brown']);
        // every receiver: the sum over his own targeted rows, plus the folded rows for Brown
        for (const p of withTargets) {
            const own = targeted.filter((r: any) => String(r.player_id) === String(p.player_id));
            const expected = epaOf(own) + (p.player_name === 'Hollywood Brown' ? epaOf(folded) : 0);
            expect(p.target_epa, p.player_name).toBeCloseTo(expected, 9);
        }
        // and nothing lost or counted twice: the box's EPA is every targeted row's
        expect(withTargets.reduce((s, p) => s + p.target_epa, 0)).toBeCloseTo(epaOf(targeted), 9);
    });

    test('nfl rows read without the column (a table not yet reloaded): null for every receiver with a target', () => {
        const without = usage.nfl.map(({ target_epa: _, ...r }: any) => r);
        const withTargets = (seasonUsageBox(without, '12').player_usage as any[]).filter((p) => p.targets > 0);
        expect(withTargets.length).toBeGreaterThan(0);
        expect(withTargets.every((p) => p.target_epa == null)).toBe(true);
    });
});
