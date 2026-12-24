import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import {
    carriedFilters, compareAxis, dotColor, filterPlayers, formatPlayerAxis, labelOrder, placeLabels, PLAYER_AXES, playerAxes, playerBuilderUrl, playerCategory,
    playerChartHref, playerMinimum, playerPosition, playerRail, positionsPresent,
} from '../src/utils/chartBuilder';
import { GAME_BACKGROUNDS, contrastRatio } from '../src/utils/misc';

// Real CFB 2026 rows (test/fixtures/README.md, chart-players-cfb-2026.json.gz): every qualified passer,
// rusher and receiver as the builder's player read returns them, and every team's colours.
const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/chart-players-cfb-2026.json.gz', import.meta.url))).toString());
const asPoints = (rows: any[], vol: string, name: string) => rows.map((r) => ({ ...r, name: r[name], pos: r.position_group ?? null, vol: r[vol], x: r.EPAplay, y: r.success }));
const PASSERS = asPoints(FIX.passing, 'dropbacks', 'passer_player_name');
const RECEIVERS = asPoints(FIX.receiving, 'targets', 'receiver_player_name');

describe('URL parsing: anything the categories cannot plot falls back, never reaching the API', () => {
    test('category', () => {
        expect(playerCategory('receiving')).toBe('receiving');
        expect(playerCategory('kicking')).toBe('passing');
        expect(playerCategory(null)).toBe('passing');
    });
    test('axes: a known column is kept, an unknown or another category\'s falls back per axis', () => {
        expect(playerAxes('passing', 'comppct', 'sacked')).toEqual(['comppct', 'sacked']);
        expect(playerAxes('passing', 'catchpct', 'success')).toEqual(['EPAplay', 'success']);
        // a link saved when Attempts read the college table's `att`, which leaves interceptions out
        expect(playerAxes('passing', 'att', 'success')).toEqual(['comppct_n', 'success']);
        expect(playerAxes('rushing', 'stuff_rate', 'drop table')).toEqual(['stuff_rate', 'success']);
        expect(playerAxes('receiving', null, null)).toEqual(['EPAplay', 'success']);
        // inherited object keys are not columns
        expect(playerAxes('passing', 'constructor', 'toString')).toEqual(['EPAplay', 'success']);
    });
    test('position and minimum', () => {
        expect(['QB', 'other', 'qb', 'K', null].map(playerPosition)).toEqual(['QB', 'other', 'all', 'all', 'all']);
        expect(['150', '0', '-3', 'abc', '12.9', '99999', null].map(playerMinimum)).toEqual([150, 0, 0, 0, 12, 10000, 0]);
    });
});

describe('the menus and the numbers', () => {
    test('one family per category, in board order, the boards\' titles', () => {
        const rail = playerRail('passing');
        expect(rail.map((f) => f.family)).toEqual(['Passing']);
        expect(rail[0].metrics.slice(0, 6).map((m) => m.title)).toEqual(['Dropbacks', 'Attempts', 'EPA', 'EPA/DB', 'EPA/Game', 'Pass SR%']);
    });
    test('a Plot keeps position and minimum only within the loaded category', () => {
        expect(carriedFilters('receiving', 'receiving', 'WR', 60)).toEqual({ pos: 'WR', min: 60 });
        // receiving WR 60+ into passing would be zero passers (and 60 would count dropbacks): both reset
        expect(carriedFilters('passing', 'receiving', 'WR', 60)).toEqual({ pos: 'all', min: 0 });
        expect(carriedFilters('passing', undefined, 'all', 0)).toEqual({ pos: 'all', min: 0 });
    });
    test('the axis sort puts a missing value last in either direction, never in the middle as 0', () => {
        const vals = [0.2, null, -0.1, undefined, 0.5, NaN];
        expect(vals.toSorted((a, b) => compareAxis(a, b, false)).slice(0, 3)).toEqual([0.5, 0.2, -0.1]);
        expect(vals.toSorted((a, b) => compareAxis(a, b, true)).slice(0, 3)).toEqual([-0.1, 0.2, 0.5]);
        expect(vals.toSorted((a, b) => compareAxis(a, b, true)).slice(3).every((v) => !Number.isFinite(v))).toBe(true);
    });
    test('the lower-is-better columns are the ones the producer ranks lowest-first, checked on the real rows', () => {
        // pass_int / sacked / fumbles / stuff_rate rank 1 = fewest; every other ranked column ranks 1 = most
        const lower = Object.entries(PLAYER_AXES).flatMap(([c, axes]) => Object.entries(axes).filter(([, a]) => a.lower).map(([k]) => `${c}.${k}`));
        expect(lower.sort()).toEqual(['passing.pass_int', 'passing.sacked', 'receiving.fumbles', 'rushing.fumbles', 'rushing.stuff_rate']);
        const top = FIX.passing.reduce((a: any, b: any) => (a.EPAplay_rank < b.EPAplay_rank ? a : b));
        expect(top.EPAplay).toBe(Math.max(...FIX.passing.map((r: any) => r.EPAplay)));
    });
    test('formats match the season boards on a real passer', () => {
        const p = FIX.passing.find((r: any) => r.TEPA_rank === 1);
        expect(formatPlayerAxis('passing', 'EPAplay', p.EPAplay)).toMatch(/^-?\d+\.\d{2}$/);
        expect(formatPlayerAxis('passing', 'success', 0.4567)).toBe('45.7%');
        expect(formatPlayerAxis('passing', 'dropbacks', 301)).toBe('301');
        expect(formatPlayerAxis('passing', 'EPAplay', null)).toBe('—');
    });
});

describe('filters on the real 2026 rows', () => {
    test('qualified rows only: 138 passers, 729 receivers, every one ranked', () => {
        expect(PASSERS).toHaveLength(138);
        expect(RECEIVERS).toHaveLength(729);
        expect([...PASSERS, ...RECEIVERS].every((p) => p.TEPA_rank >= 1)).toBe(true);
    });
    test('position keeps only that group; all keeps everyone', () => {
        const qbs = filterPlayers(PASSERS, 'QB', 0);
        expect(qbs.length).toBeGreaterThan(100);
        expect(qbs.every((p) => p.pos === 'QB')).toBe(true);
        expect(filterPlayers(PASSERS, 'all', 0)).toHaveLength(138);
        const tes = filterPlayers(RECEIVERS, 'TE', 0);
        expect(tes.length).toBe(RECEIVERS.filter((p) => p.position_group === 'TE').length);
    });
    test('a minimum keeps the players at or above it, and the count falls as it rises', () => {
        const at = (min: number) => filterPlayers(RECEIVERS, 'all', min);
        expect(at(40).every((p) => p.targets >= 40)).toBe(true);
        expect(at(40).length).toBe(RECEIVERS.filter((p) => p.targets >= 40).length);
        expect(at(80).length).toBeLessThan(at(40).length);
        expect(at(100000)).toHaveLength(0);
    });
    test('the position options are the groups present, in order', () => {
        const groups = new Set(RECEIVERS.map((p) => p.pos));
        expect(positionsPresent(RECEIVERS)).toEqual(['QB', 'RB', 'WR', 'TE', 'other'].filter((g) => groups.has(g)));
    });
});

describe('shareable URLs and links', () => {
    test('defaults are left out; the rest round-trips', () => {
        expect(playerBuilderUrl('cfb', { season: 2026, category: 'passing', x: 'EPAplay', y: 'success' }))
            .toBe('/charts/builder?entity=player&category=passing&season=2026&x=EPAplay&y=success');
        const url = new URL(playerBuilderUrl('nfl', { season: 2025, category: 'receiving', x: 'yards', y: 'catchpct', pos: 'TE', min: 40, mode: 'logos', hl: ' Kelce ' }), 'https://x');
        expect(url.pathname).toBe('/nfl/charts/builder');
        expect(Object.fromEntries(url.searchParams)).toEqual({ entity: 'player', category: 'receiving', season: '2025', x: 'yards', y: 'catchpct', pos: 'TE', min: '40', mode: 'logos', hl: 'Kelce' });
        expect(playerCategory(url.searchParams.get('category'))).toBe('receiving');
        expect(playerPosition(url.searchParams.get('pos'))).toBe('TE');
        expect(playerMinimum(url.searchParams.get('min'))).toBe(40);
    });
    test('player links follow the flag and the id shape', () => {
        expect(playerChartHref('cfb', 4433971, 2026, true)).toBe('/players/4433971?season=2026');
        expect(playerChartHref('cfb', 4433971, 2026, false)).toBeNull();
        expect(playerChartHref('nfl', '00-0031381', 2025, true)).toBe('/nfl/players/00-0031381?season=2025');
        expect(playerChartHref('cfb', '00-0031381', 2026, true)).toBeNull();
        expect(playerChartHref('cfb', null, 2026, true)).toBeNull();
    });
});

describe('team-colour dots', () => {
    const colors: Record<string, { color: string | null; alt_color: string | null }> = Object.fromEntries(FIX.team_info.map((t: any) => [String(t.team_id), t]));
    test('every 2026 passer\'s team that has a colour gets one that reads on each theme, or its primary', () => {
        for (const theme of ['light', 'dark'] as const) {
            const bg = GAME_BACKGROUNDS[theme];
            for (const p of PASSERS) {
                const c = dotColor(colors[String(p.team_id)], bg);
                if (c === null) continue;
                const t = colors[String(p.team_id)];
                const readable = [t.color, t.alt_color].some((x) => /^#?[0-9a-f]{6}$/i.test(x ?? '') && contrastRatio(`#${x!.replace('#', '')}`, bg) >= 2.5);
                if (readable) expect(contrastRatio(c, bg)).toBeGreaterThanOrEqual(2.5);
            }
        }
    });
    test('the alternate stands in for an unreadable primary; junk and missing colours are null', () => {
        expect(dotColor({ color: '#ffffff', alt_color: '#00274c' }, GAME_BACKGROUNDS.light)).toBe('#00274c');
        expect(dotColor({ color: '00274C', alt_color: '#ffcb05' }, GAME_BACKGROUNDS.dark)).toBe('#ffcb05');
        expect(dotColor({ color: '#null', alt_color: 'null' }, GAME_BACKGROUNDS.light)).toBeNull();
        expect(dotColor(undefined, GAME_BACKGROUNDS.light)).toBeNull();
    });
});

describe('labels never collide', () => {
    // the real 729 receivers mapped onto a 1000 x 600 plot, as Chart.js would scale them
    const area = { left: 50, right: 1050, top: 40, bottom: 640 };
    const xs = RECEIVERS.map((p) => p.x);
    const ys = RECEIVERS.map((p) => p.y);
    const px = (v: number, vs: number[], lo: number, hi: number) => lo + ((v - Math.min(...vs)) / (Math.max(...vs) - Math.min(...vs))) * (hi - lo);
    const cands = RECEIVERS.map((p) => ({ x: px(p.x, xs, area.left, area.right), y: px(p.y, ys, area.bottom, area.top), r: 5, h: 12, w: p.receiver_player_name.length * 6 }));

    test('placed boxes overlap no other label, no other mark, and stay inside the plot', () => {
        const placed = placeLabels(cands, labelOrder(RECEIVERS), area, 14);
        expect(placed.length).toBeGreaterThan(5);
        expect(placed.length).toBeLessThanOrEqual(14);
        const box = (l: (typeof placed)[number]) => {
            const c = cands[l.i];
            const left = l.align === 'left' ? l.x : l.align === 'right' ? l.x - c.w : l.x - c.w / 2;
            return { l: left, r: left + c.w, b: l.y + 1, t: l.y + 1 - c.h };
        };
        const hit = (a: any, b: any) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
        const boxes = placed.map(box);
        boxes.forEach((a, i) => {
            expect(a.l).toBeGreaterThanOrEqual(area.left);
            expect(a.r).toBeLessThanOrEqual(area.right);
            boxes.forEach((b, j) => { if (i !== j) expect(hit(a, b)).toBe(false); });
            cands.forEach((m, j) => { if (j !== placed[i].i) expect(hit(a, { l: m.x - m.r, r: m.x + m.r, t: m.y - m.r, b: m.y + m.r })).toBe(false); });
        });
    });

    test('highlight matches (name or team, any case) are tried first; a point missing an axis is never labelled', () => {
        const team = RECEIVERS[RECEIVERS.length - 1].pos_team;
        const order = labelOrder(RECEIVERS, team.toUpperCase());
        const hits = RECEIVERS.map((p, i) => [p, i] as const).filter(([p]) => p.pos_team.toLowerCase().includes(team.toLowerCase()) || p.name.toLowerCase().includes(team.toLowerCase())).map(([, i]) => i);
        expect(hits.length).toBeGreaterThan(0);
        expect(order.slice(0, hits.length).toSorted((a, b) => a - b)).toEqual(hits);
        expect(order).toHaveLength(RECEIVERS.length);
        expect(labelOrder([{ x: 1, y: null }, { x: 2, y: 3 }])).toEqual([1]);
        expect(labelOrder([])).toEqual([]);
    });

    test('with the cap at zero, nothing is placed', () => {
        expect(placeLabels(cands, labelOrder(RECEIVERS), area, 0)).toEqual([]);
    });
});
