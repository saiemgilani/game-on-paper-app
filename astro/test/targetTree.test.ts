import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test } from 'vitest';
import { NO_GROUP, arcPath, buildTargetTree, lastName, radialLabel, topLeaf } from '../src/utils/targetTree';
import { FLAGS } from '../src/utils/features';

// Two real processed games (fixtures/README.md): Wisconsin (275) at Alabama (333), CFB 2025-09-13, where
// Wisconsin's player rows name 15 of its 17 targets; and an NFL game, Tampa Bay (27) v Carolina (29),
// where each team has one target with no receiver named.
const game = (file: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))).toString());
const cfb = game('game-401752696.json.gz');
const nfl = game('game-401873094-nfl.json.gz');

const START = -Math.PI / 2, TAU = 2 * Math.PI;
const leaves = (t: NonNullable<ReturnType<typeof buildTargetTree>>) => t.groups.flatMap((g) => g.leaves);

describe('buildTargetTree on real games', () => {
    test('Alabama: every target named, WR / TE / RB, HHI by hand', () => {
        const t = buildTargetTree(cfb.advBoxScore, 333)!;
        expect([t.total, t.named, t.unnamed, t.rest]).toEqual([30, 30, 0, null]);
        expect(t.groups.map((g) => [g.group, g.targets])).toEqual([['WR', 20], ['TE', 6], ['RB', 4]]);
        // targets 6,5,5,5,3,3,1,1,1 of 30
        expect(t.hhi).toBeCloseTo((36 + 25 * 3 + 9 * 2 + 1 * 3) / 900, 12);
        expect(topLeaf(t).name).toBe('Ryan Coleman-Williams');
        // the rings close: the last arc ends where the first began, a full turn on
        expect(t.groups[0].a0).toBe(START);
        expect(t.groups.at(-1)!.a1).toBeCloseTo(START + TAU, 12);
    });

    test("Wisconsin: 2 of 17 targets have no receiver, and the shares stay the usage table's", () => {
        const t = buildTargetTree(cfb.advBoxScore, 275)!;
        expect([t.total, t.named, t.unnamed]).toEqual([17, 15, 2]);
        // WR leads the order even with fewer targets than RB: a fixed reading order, not a ranking
        expect(t.groups.map((g) => [g.group, g.targets])).toEqual([['WR', 5], ['TE', 4], ['RB', 6]]);
        expect(t.rest!.a0).toBeCloseTo(START + TAU * (15 / 17), 12);
        expect(t.rest!.a1).toBe(START + TAU);
        // HHI is over the named targets, so it still reaches 1 for a single receiver: 2,4,1,1,2,2,1,2 of 15
        expect(t.hhi).toBeCloseTo((4 + 16 + 1 + 1 + 4 + 4 + 1 + 4) / 225, 12);
    });

    test.each([
        ['cfb', cfb, [275, 333]],
        ['nfl', nfl, [27, 29]],
    ] as const)('%s: each leaf and group share equals the processor target_share', (_lg, g, teams) => {
        for (const team of teams) {
            const t = buildTargetTree(g.advBoxScore, team)!;
            for (const l of leaves(t)) {
                const row = g.advBoxScore.player_usage.find((r: any) => r.pos_team == team && r.player_id === l.id);
                expect(l.share).toBeCloseTo(row.target_share, 12);
            }
            for (const grp of t.groups) {
                const row = g.advBoxScore.position_group_usage.find((r: any) => r.pos_team == team && r.position_group === grp.group);
                expect(grp.share).toBeCloseTo(row.target_share, 12);
            }
            // arcs are contiguous: each leaf starts where the last one ended
            const ls = leaves(t);
            ls.slice(1).forEach((l, i) => expect(l.a0).toBe(ls[i].a1));
        }
    });

    test('nfl: one unnamed target each side', () => {
        expect([27, 29].map((id) => buildTargetTree(nfl.advBoxScore, id)!.unnamed)).toEqual([1, 1]);
    });
});

describe('buildTargetTree edge cases', () => {
    const row = (o: Record<string, unknown>) => ({ pos_team: 1, player_id: 'p', player_name: 'A B', position_group: 'WR', targets: 1, ...o });

    test('a team with no targets, or no usage rows, draws nothing', () => {
        expect(buildTargetTree({ player_usage: [row({ targets: 0 }) as any] }, 1)).toBeNull();
        expect(buildTargetTree({}, 1)).toBeNull();
        expect(buildTargetTree(undefined, 1)).toBeNull();
        // the other team's rows are not this team's
        expect(buildTargetTree({ player_usage: [row({ pos_team: 2 }) as any] }, 1)).toBeNull();
    });

    test('one receiver: HHI 1 and a whole ring drawn as two halves', () => {
        const t = buildTargetTree({ player_usage: [row({ targets: 7 }) as any] }, 1)!;
        expect(t.hhi).toBe(1);
        expect(t.groups).toHaveLength(1);
        const [l] = leaves(t);
        expect(l.a1 - l.a0).toBeCloseTo(TAU, 12);
        const d = arcPath(73, 106, l.a0, l.a1);
        expect(d.match(/M/g)).toHaveLength(2);
        expect(d).not.toMatch(/NaN/);
    });

    test('an arc over half a turn is one path with the large-arc flag: no seam, no gap at its middle', () => {
        // 7 of 10 targets unnamed: the dashed arc is stroked, so a split would draw a line across it
        const t = buildTargetTree({ player_usage: [row({ targets: 3 }) as any], team_usage: [{ pos_team: 1, targets: 10 }] as any }, 1)!;
        const d = arcPath(36, 106, t.rest!.a0, t.rest!.a1, 0.006);
        expect(d.match(/M/g)).toHaveLength(1);
        expect(d).toMatch(/A106 106 0 1 1 /);
        expect(d).toMatch(/A36 36 0 1 0 /);
        // under half a turn keeps the small-arc flag
        expect(arcPath(36, 106, 0, 1)).toMatch(/A106 106 0 0 1 /);
        // a padded lone receiver is one path too (its pad gap is the one every arc has)
        expect(arcPath(73, 106, START, START + TAU, 0.006).match(/M/g)).toHaveLength(1);
    });

    test('missing position group goes last as Other; a nameless, idless row counts as unnamed', () => {
        const t = buildTargetTree({
            player_usage: [
                row({ player_id: 'x', player_name: 'X Y', position_group: null, targets: 3 }),
                row({ player_id: 'r', player_name: 'R S', position_group: 'RB', targets: 1 }),
                row({ player_id: null, player_name: null, position_group: null, targets: 2 }),
            ] as any,
            team_usage: [{ pos_team: 1, targets: 6 }] as any,
        }, 1)!;
        expect(t.groups.map((g) => g.group)).toEqual(['RB', NO_GROUP]);
        expect([t.total, t.named, t.unnamed]).toEqual([6, 4, 2]);
    });

    test('team total below the named count (or absent) falls back to the named targets', () => {
        const rows = [row({ targets: 3 }), row({ player_id: 'q', player_name: 'C D', targets: 1 })] as any;
        expect(buildTargetTree({ player_usage: rows, team_usage: [{ pos_team: 1, targets: 2 }] as any }, 1)!.total).toBe(4);
        expect(buildTargetTree({ player_usage: rows }, 1)!.unnamed).toBe(0);
    });

    test("totalKnown: team_usage carried the team's count (and a season box did not mark it missing)", () => {
        const rows = [row({ targets: 3 })] as any;
        expect(buildTargetTree({ player_usage: rows, team_usage: [{ pos_team: 1, targets: 5 }] as any }, 1)!.totalKnown).toBe(true);
        expect(buildTargetTree({ player_usage: rows }, 1)!.totalKnown).toBe(false);
        expect(buildTargetTree({ player_usage: rows, team_usage: [{ pos_team: 1, targets: null }] as any }, 1)!.totalKnown).toBe(false);
        expect(buildTargetTree({ player_usage: rows, team_usage: [{ pos_team: 1, targets: 5, targets_known: false }] as any }, 1)!.totalKnown).toBe(false);
    });

    test('a shared last name gets an initial; a player with an id but no name is Unknown', () => {
        const t = buildTargetTree({
            player_usage: [
                row({ player_id: 'a', player_name: 'Jaylen Smith', targets: 2 }),
                row({ player_id: 'b', player_name: 'Marcus Smith Jr.', targets: 1 }),
                row({ player_id: 'c', player_name: null, targets: 1 }),
            ] as any,
        }, 1)!;
        expect(leaves(t).map((l) => l.label)).toEqual(['J. Smith', 'M. Smith', 'Unknown']);
    });

    test('a string team id matches a numeric pos_team', () => {
        expect(buildTargetTree({ player_usage: [row({}) as any] }, '1')).not.toBeNull();
    });
});

describe('labels', () => {
    test('lastName drops a generational suffix', () => {
        expect(['Chris Brooks Jr.', 'Vinny Anthony II', 'Ted Hurst III', 'Germie Bernard', 'Cher'].map(lastName))
            .toEqual(['Brooks', 'Anthony', 'Hurst', 'Bernard', 'Cher']);
    });

    test('labels on the left half flip so they never read upside down', () => {
        expect(radialLabel(112, 0)).toEqual({ transform: 'rotate(0.00) translate(112,0)', anchor: 'start' });
        expect(radialLabel(112, Math.PI)).toEqual({ transform: 'rotate(180.00) translate(112,0) rotate(180)', anchor: 'end' });
    });
});

describe('TargetTree.astro', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create(); });
    const render = async (box: any, teamId: number) => {
        const { default: Tree } = await import('../src/components/game/metrics/TargetTree.astro');
        return container.renderToString(Tree, { props: { box, teamId } });
    };

    test('is on', () => {
        expect(FLAGS['target-tree']).toBe('on');
    });

    test('Alabama: the pill, one arc per group and receiver, the center count', async () => {
        const html = await render(cfb.advBoxScore, 333);
        expect(html).toContain('Target concentration (HHI): 0.15');
        expect(html).toMatch(/viewBox="-226 -226 452 452"/);
        expect(html.match(/<path /g)).toHaveLength(3 + 9);
        expect(html).toMatch(/>30<\/text>/);
        expect(html).toContain('Coleman-Wil… 20%');
        expect(html).not.toContain('stroke-dasharray');
        expect(html).not.toMatch(/NaN|undefined/);
    });

    test('Wisconsin: the dashed arc and its caption for the 2 unnamed targets', async () => {
        const html = await render(cfb.advBoxScore, 275);
        expect(html).toContain('stroke-dasharray');
        expect(html).toContain('the dashed arc is the 2 targets with no receiver named');
        expect(html).toContain('Target concentration (HHI): 0.16');
    });

    test('a team with no targets renders nothing', async () => {
        expect((await render({ player_usage: [] }, 1)).trim()).toBe('');
    });
});

describe('TargetTree.astro escaping', () => {
    test('processor strings render as text, never markup, attributes included', async () => {
        const container = await AstroContainer.create();
        const { default: Tree } = await import('../src/components/game/metrics/TargetTree.astro');
        const html = await container.renderToString(Tree, { props: {
            box: { player_usage: [{ pos_team: 1, player_id: 'a', player_name: '<i>n</i>', position_group: '<b>evil</b>', targets: 3 }] },
            teamId: 1,
        } });
        expect(html).toContain('&lt;b&gt;evil&lt;/b&gt;');
        expect(html).not.toContain('<b>evil</b>');
        expect(html).not.toContain('<i>n</i>');
    });
});

describe("TargetTree.astro: 'target-tree-epa' on the game page", () => {
    test('is on', () => {
        expect(FLAGS['target-tree-epa']).toBe('on');
    });

    // the processor's box before its sportsdataverse-py pin passes #1486: no row carries target_epa
    test('rows without target_epa: the grey tree, with no note, no key and no flag root', async () => {
        const container = await AstroContainer.create();
        const { default: Tree } = await import('../src/components/game/metrics/TargetTree.astro');
        const rows = cfb.advBoxScore.player_usage.filter((r: any) => r.pos_team === 333 && r.targets > 0);
        expect(rows.some((r: any) => 'target_epa' in r)).toBe(false);
        const html = await container.renderToString(Tree, { props: { box: cfb.advBoxScore, teamId: 333, league: 'cfb', year: 2025 } });
        expect(html).toContain('class="target-tree"');
        expect(html).not.toContain('data-flag="target-tree-epa"');
        expect(html).not.toContain('data-epa-key');
        expect(html).not.toContain('Receivers are not coloured');
        expect(html).not.toMatch(/hulk-text-(green|purple)/);
        expect(html).not.toContain('EPA/target');
    });

    // the same box once rows carry it: each receiver at exactly 2025's league figure (0.302 a target), so the key
    // renders and every arc keeps the neutral fill
    test('rows with target_epa: the key renders', async () => {
        const container = await AstroContainer.create();
        const { default: Tree } = await import('../src/components/game/metrics/TargetTree.astro');
        const box = { ...cfb.advBoxScore, player_usage: cfb.advBoxScore.player_usage.map((r: any) => ({ ...r, target_epa: r.targets * 0.302 })) };
        const html = await container.renderToString(Tree, { props: { box, teamId: 333, league: 'cfb', year: 2025 } });
        expect(html).toMatch(/<div data-flag="target-tree-epa">\s*<p[^>]*data-epa-key[^>]*>Receiver colour: EPA per target against the league's 0\.30 in 2025/);
        expect(html).not.toMatch(/hulk-text-(green|purple)"? fill/);
        expect(html).toContain('0.30 EPA/target');
    });
});

describe("TargetTree.astro: 'target-tree-epa-nfl' on an nfl game page", () => {
    test('is on (owner 2026-12-10)', () => {
        expect(FLAGS['target-tree-epa-nfl']).toBe('on');
    });

    // every receiver at exactly 2025's nfl figure (0.176 a target): a preview render keys and keeps the neutral fill
    const box = () => ({ ...nfl.advBoxScore, player_usage: nfl.advBoxScore.player_usage.map((r: any) => ({ ...r, target_epa: r.targets * 0.176 })) });
    const render = async (locals?: object) => {
        const container = await AstroContainer.create();
        const { default: Tree } = await import('../src/components/game/metrics/TargetTree.astro');
        return container.renderToString(Tree, { props: { box: box(), teamId: 27, league: 'nfl', year: 2025 }, ...(locals ? { locals: locals as any } : {}) });
    };

    test('an anonymous viewer gets the nfl root and key, as a preview viewer does', async () => {
        const html = await render();
        expect(html).toMatch(/<div data-flag="target-tree-epa-nfl">\s*<p[^>]*data-epa-key[^>]*>Receiver colour: EPA per target against the league's 0\.18 in 2025/);
        expect(html).toBe(await render({ preview: true }));
    });

    test('the flag off (an admin override) gives the grey tree: no root, no key, no colour', async () => {
        const html = await render({ flagOverrides: { 'target-tree-epa-nfl': false } });
        expect(html).toContain('class="target-tree"');
        expect(html).not.toContain('data-flag="target-tree-epa');
        expect(html).not.toContain('data-epa-key');
        expect(html).not.toMatch(/hulk-text-(green|purple)/);
        expect(html).not.toContain('EPA/target');
    });

    test("a preview viewer gets the nfl root, keyed by 2025's nfl figure, not cfb's", async () => {
        const html = await render({ preview: true });
        expect(html).toMatch(/<div data-flag="target-tree-epa-nfl">\s*<p[^>]*data-epa-key[^>]*>Receiver colour: EPA per target against the league's 0\.18 in 2025/);
        expect(html).not.toContain('data-flag="target-tree-epa">');
        expect(html).not.toMatch(/hulk-text-(green|purple)"? fill/);
        expect(html).toContain('0.18 EPA/target');
    });

    test("a preview viewer's receiver well above 2025's nfl figure is green", async () => {
        const container = await AstroContainer.create();
        const { default: Tree } = await import('../src/components/game/metrics/TargetTree.astro');
        const rows = box().player_usage;
        const top = rows.filter((r: any) => r.pos_team === 27 && r.targets > 0).sort((a: any, b: any) => b.targets - a.targets)[0];
        // 2.0 a target: far enough above 0.176 that even the pull toward it leaves at least one step
        const html = await container.renderToString(Tree, {
            props: { box: { ...box(), player_usage: rows.map((r: any) => (r === top ? { ...r, target_epa: r.targets * 2 } : r)) }, teamId: 27, league: 'nfl', year: 2025 },
            locals: { preview: true } as any,
        });
        expect(html).toMatch(/hulk-text-green"? fill/);
        expect(html).not.toMatch(/hulk-text-purple"? fill/);
        expect(html).toContain('2.00 EPA/target');
    });
});

test('the HHI tooltip says unnamed targets are left out', async () => {
    const container = await AstroContainer.create();
    const { default: Tree } = await import('../src/components/game/metrics/TargetTree.astro');
    const html = await container.renderToString(Tree, { props: { box: cfb.advBoxScore, teamId: 275 } });
    expect(html).toContain('squared share of the targets with a receiver named (targets with none are left out)');
});

test('TeamPlayerStats draws the tree for the full game only, not once per quarter / half window', async () => {
    const container = await AstroContainer.create();
    const { default: Stats } = await import('../src/components/game/metrics/TeamPlayerStats.astro');
    // the CFB fixture's six span windows all carry usage rows, so a per-window tree would render seven times
    const props = { box: cfb.advBoxScore, plays: cfb.plays, teamId: 333, season: 2025, spans: cfb.advBoxScoreSpans };
    expect(Object.keys(cfb.advBoxScoreSpans)).toHaveLength(6);
    const html = await container.renderToString(Stats, { props: { ...props, targetTree: true } });
    expect(html.match(/class="target-tree"/g)).toHaveLength(1);
    expect(await container.renderToString(Stats, { props })).not.toContain('target-tree');
});
