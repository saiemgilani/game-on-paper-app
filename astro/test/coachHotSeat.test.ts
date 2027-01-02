// ACC-2026-0725: the college hot seat. Every head coach's real results at eight teams, 2004 to 2026 (test/fixtures/README.md, coach-hot-seat.json.gz);
// each part, chance and outcome is held to the fitting script's own, in Python.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import MODEL from '../src/static/coach-hot-seat.json';
import { SEAT_CHECK, SEAT_PARTS, seatBoard, seatSeasons, type SeatRow } from '../src/utils/coachSeat';
import type { CoachGame } from '../src/utils/headCoaches';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/coach-hot-seat.json.gz', import.meta.url))).toString()) as {
    columns: string[]; games: unknown[][]; expected: [team: number, season: number, coach: string, gone: number | null, now: number, rate: number, before: number, first: number, second: number, chance: number][];
};
const all = raw.games.map((g) => Object.fromEntries(raw.columns.map((c, i) => [c, g[i]]))) as unknown as CoachGame[];
const seasons = seatSeasons(all), boards = new Map(seasons.map((s) => [s, seatBoard(all, s)]));
const [FLORIDA, MISSISSIPPI_STATE, LOUISIANA, UCF, TENNESSEE, NEBRASKA] = [57, 344, 309, 2116, 2633, 158];
const at = (season: number, team: number) => boards.get(season)!.rows.find((r) => r.team === team)!;

vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), sdvIngestStamp: async () => '2026-12-23T22:21:00Z' }));
const { default: HotSeat } = await import('../src/components/teamtools/CoachHotSeat.astro');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const html = async (props: unknown) => withoutRoot(await container.renderToString(HotSeat, { props: props as any, request: new Request('https://gameonpaper.com/head-coaches/hot-seat'), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const cells = (h: string) => (/id="coach-seat-table"[\s\S]*?<\/table>/.exec(h)![0].replace(/<thead[\s\S]*?<\/thead>/, '').match(/<tr[\s\S]*?<\/tr>/g) ?? []).map((r) => (r.match(/<td[\s\S]*?<\/td>/g) ?? []).map(shown));

describe('the score', () => {
    test("every coach's parts, chance and outcome are the fitting script's", () => {
        const rows = [...boards].flatMap(([season, b]) => b.rows.map((r) => ({ season, ...r })));
        expect(rows).toHaveLength(raw.expected.length);
        for (const [team, season, coach, gone, now, rate, before, first, second, chance] of raw.expected) {
            const r = at(season, team), label = `${coach} ${season}`;
            expect(r.coach, label).toBe(coach);
            expect(r.next === null ? null : Number(r.next === 'gone'), label).toBe(gone);
            for (const [a, b] of [[r.parts.now, now], [r.parts.rate, rate], [r.parts.before, before], [r.parts.years, first + second], [r.chance, chance]]) expect(a, label).toBeCloseTo(b, 3);
        }
    });
    test('the parts add up to the score, and a higher score is a higher chance', () => {
        for (const { rows } of boards.values()) {
            for (const r of rows) expect(SEAT_PARTS.reduce((a, p) => a + r.parts[p], 0)).toBeCloseTo(r.total, 9);
            expect(rows.map((r) => r.total)).toEqual(rows.map((r) => r.total).sort((a, b) => b - a));
            expect(rows.map((r) => r.chance)).toEqual(rows.map((r) => r.chance).sort((a, b) => b - a));
        }
    });
    test('tells a coach who left the league from one who took another job in it', () => {
        expect([at(2017, MISSISSIPPI_STATE), at(2021, LOUISIANA), at(2020, UCF), at(2017, UCF)].map((r) => [r.coach, r.next]))
            .toEqual([['Dan Mullen', 'moved'], ['Billy Napier', 'moved'], ['Josh Heupel', 'moved'], ['Scott Frost', 'moved']]);
        expect([at(2017, TENNESSEE), at(2022, NEBRASKA)].map((r) => [r.coach, r.next, r.out])).toEqual([['Butch Jones', 'gone', true], ['Scott Frost', 'gone', true]]);
        expect([at(2021, FLORIDA).next, at(2022, FLORIDA).next, at(2022, FLORIDA).year, at(2023, FLORIDA).year]).toEqual(['gone', 'stayed', 1, 2]);
    });
    test('starts once years on the job are known, and the newest season has no outcome', () => {
        expect([seasons.at(-1), seasons[0]]).toEqual([2006, 2026]);
        expect(boards.get(2026)!.rows.every((r) => r.next === null)).toBe(true);
    });
    test('the record it quotes is the held-out one in the model file', () => {
        expect([SEAT_CHECK.topGone, SEAT_CHECK.topOf, SEAT_CHECK.holdout]).toEqual([38, 70, [2019, 2025]]);
        expect(MODEL.train[1]).toBeLessThan(MODEL.holdout[0]);
        expect(MODEL.brier).toBeLessThan(MODEL.vs_win_rate[0]);
    });
});

describe('the page', () => {
    test('shows every part beside the score, with what came next', async () => {
        const page = await html({ season: 2022, seasons, ...boards.get(2022)! }), rows = cells(page), frost = rows.find((r) => r[1].includes('Frost'))!;
        expect(rows).toHaveLength(8);
        expect(frost[0]).toMatch(/Nebraska/);
        expect(frost.at(-1)).toBe('Gone');
        // rounded parts add up to the rounded score, give or take the rounding
        for (const r of rows) expect(Math.abs(r.slice(3, 7).reduce((a, v) => a + Number(v.replace('−', '-')), 0) - Number(r[2].replace('−', '-')))).toBeLessThanOrEqual(0.25);
        expect(shown(page)).toContain('38 of the 70 coaches');
        expect(shown(page)).not.toMatch(/NaN|undefined|Infinity|\bnull\b|\[object|fired/);
    });
    test('this season has no next season, only who is out already', async () => {
        const board = boards.get(2026)!, page = await html({ season: 2026, seasons, ...board });
        expect(page).not.toContain('Next season');
        expect(page.includes('>Now<')).toBe(board.rows.some((r: SeatRow) => r.out));
    });
    test('says so when the coaches could not be read', async () => {
        const page = await html({ season: 2026, seasons: [], rows: null, interim: 0 });
        expect(page).toContain('coach-seat-unavailable');
        expect(page).not.toContain('coach-seat-table');
    });
});
