/**
 * Player sections' rush rows ('player-quarter-filter'): a play the processor counts as a carry
 * but gives no EPA (a college sack filed as a QB rush, an NFL kneel) must not make a row of its
 * own in a quarter window, nor put Yards/play over a different play count than EPA/play.
 * Real fixture: Baltimore at Kansas City, 2024 (401671789, test/fixtures/README.md). Patrick Mahomes' kneel at the
 * end of the 1st half is in his rush row with no EPA: the box reads Game "3 car, 3 yds",
 * YPC 1.00 (3 plays) beside EPA/play 0.54 (2 plays), and Q2 / 1st half "1 car, -1 yds, EPA 0.00".
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test } from 'vitest';
import { isNoEpaRush, rushOverEpaPlays } from '../src/utils/rushRows';
import { loadGzJson } from './helpers/tables';

const g = loadGzJson('game-401671789-nfl.json.gz');
const KC = 12;
const MAHOMES = 'Patrick Mahomes';
const rowOf = (rows: any[]) => rows.find((r) => r.rusher_player_name === MAHOMES);
const inPeriods = (periods: number[]) => g.plays.filter((p: any) => periods.includes(p.period));

describe('rushOverEpaPlays on the real box', () => {
    test('the fixture carries the defect: a no-EPA kneel inflates the carries', () => {
        const full = rowOf(g.advBoxScore.rush);
        expect([full.Car, full.Yds, full.YPC]).toEqual([3, 3, 1]);
        expect(full.EPA / full.EPA_per_Play).toBeCloseTo(2, 6); // EPA/play is over 2 plays
        const kneel = g.plays.filter((p: any) => p.rusher_player_name === MAHOMES && isNoEpaRush(p));
        expect(kneel).toHaveLength(1);
        expect(kneel[0].text).toMatch(/kneels/);
        expect(rowOf(g.advBoxScoreSpans.q2.rush)).toMatchObject({ Car: 1, Yds: -1, EPA: 0, EPA_per_Play: null });
    });

    test('Game: Yards/play is over the same 2 plays as EPA/play', () => {
        const row = rowOf(rushOverEpaPlays(g.advBoxScore.rush, g.plays));
        expect([row.Car, row.Yds]).toEqual([2, 4]);
        expect(row.YPC).toBe(2);
        expect(row.EPA / row.Car).toBeCloseTo(row.EPA_per_Play, 9);
        // EPA, SR and WPA were already over those plays
        expect(row.EPA).toBe(rowOf(g.advBoxScore.rush).EPA);
    });

    test('a window whose only carry has no EPA has no row; other windows are untouched', () => {
        expect(rowOf(rushOverEpaPlays(g.advBoxScoreSpans.q2.rush, inPeriods([2])))).toBeUndefined();
        expect(rowOf(rushOverEpaPlays(g.advBoxScoreSpans.h1.rush, inPeriods([1, 2])))).toBeUndefined();
        const q4 = g.advBoxScoreSpans.q4.rush;
        expect(rushOverEpaPlays(q4, inPeriods([4]))).toEqual(q4);
        // every other row in every window of the game is returned as it came
        for (const [key, periods] of Object.entries({ q1: [1], q2: [2], h1: [1, 2], q3: [3], q4: [4], h2: [3, 4] })) {
            const rows = g.advBoxScoreSpans[key].rush.filter((r: any) => r.rusher_player_name !== MAHOMES);
            expect(rushOverEpaPlays(rows, inPeriods(periods)), key).toEqual(rows);
        }
    });

    test('sacks filed as QB carries (the college parser) leave the row the same way', () => {
        // Mahomes' two real 1st-quarter sacks, as the college parser files them: rush plays of
        // the QB that the box counts as carries with no EPA (the 401858540 Bryce Underwood shape)
        const sacks = inPeriods([1]).filter((p: any) => p.sack === true && /Mahomes sacked/.test(p.text))
            .map((p: any) => ({ ...p, rush: true, rusher_player_name: MAHOMES, yds_rushed: p.statYardage, EPA: null }));
        expect(sacks).toHaveLength(2);
        const yds = sacks.reduce((s: number, p: any) => s + p.yds_rushed, 0);
        const sackOnly = { pos_team: KC, rusher_player_name: MAHOMES, Car: 2, Yds: yds, YPC: yds / 2, EPA: 0, EPA_per_Play: null, SR: null };
        expect(rushOverEpaPlays([sackOnly], sacks)).toEqual([]);
        // a row the plays do not explain (EPA/play over a count the plays cannot give) is left as it came
        const odd = { ...sackOnly, Car: 5, EPA: 1, EPA_per_Play: 0.5 };
        expect(rushOverEpaPlays([odd], sacks)).toEqual([odd]);
    });
});

describe('the player section renders the corrected rows', () => {
    test('Q2 has no Mahomes rush row; Game reads Yards/play 2.00 next to EPA/play 0.54', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: TeamPlayerStats } = await import('../src/components/game/metrics/TeamPlayerStats.astro');
        const html = await container.renderToString(TeamPlayerStats, {
            props: { box: g.advBoxScore, plays: g.plays, teamId: KC, season: 2024, spans: g.advBoxScoreSpans, league: 'nfl' },
        });
        const win = (key: string) => html.match(new RegExp(`data-player-span="${key}"[^]*?(?=data-player-span=|$)`))![0];
        const rush = (key: string) => win(key).match(/Rush attempts[^]*?(?=gt_group_heading|$)/)?.[0] ?? '';
        expect(rush('q2')).not.toContain(MAHOMES);
        expect(rush('h1')).not.toContain(MAHOMES);
        const game = rush('all');
        const row = game.match(new RegExp(`${MAHOMES}[^]*?</tr>`))![0];
        const cells = [...row.matchAll(/<td class="numeral"[^>]*>([^<]*)</g)].map((m) => m[1]);
        expect(cells.slice(0, 3)).toEqual(['2.00', '0.54', '1.08']);
    });
});
