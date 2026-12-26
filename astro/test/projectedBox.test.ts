// Projected box scores ('bball-projected-box', ACC-2026-0426) on the real projections of December 23 and 25, 2026 and the season's real grades
// (fixtures/README.md: projected-box.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/projected-box.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { easternClock, gamesOf, gradesOf } from '../src/utils/projectedBox';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

const dayRows = (day: string) => F.box.filter((r: any) => r.game_date === day);
const CHRISTMAS = dayRows('2026-12-25'), PAST = dayRows('2026-12-23');

describe('the games', () => {
    test('Christmas: five in order of tip-off, and the players\' chances add up to the producer\'s team totals', () => {
        const games = gamesOf(CHRISTMAS);
        expect(games.map((g) => easternClock(g.tip))).toEqual(['12:00 PM ET', '2:30 PM ET', '5:00 PM ET', '8:00 PM ET', '10:30 PM ET']);
        for (const g of [...games, ...gamesOf(PAST)]) for (const side of [g.away, g.home]) {
            const sum = (of: (p: (typeof side.players)[number]) => number | null) => side.players.reduce((n, p) => n + (p.chance ?? 0) * (of(p) ?? 0), 0);
            expect(sum((p) => p.stats[0]), `${g.id} ${side.id}`).toBeCloseTo(side.points!, 6);
            expect(sum((p) => p.minutes)).toBeCloseTo(240, 3);
        }
    });
    test('the most expected minutes first and everyone listed Out last, with no numbers', () => {
        for (const g of gamesOf(PAST)) for (const { players } of [g.away, g.home]) {
            const at = players.findIndex((p) => p.status === 'Out');
            if (at < 0) continue;
            expect(players.slice(at).every((p) => p.status === 'Out' && p.minutes === null && p.stats.every((v) => v === null))).toBe(true);
        }
        const out = PAST.filter((r: any) => r.injury_status === 'Out').length;
        expect(gamesOf(PAST).flatMap((g) => [...g.away.players, ...g.home.players]).filter((p) => p.minutes === null)).toHaveLength(out);
        expect(out).toBeGreaterThan(50);
    });
});

describe('the grades', () => {
    test('the season\'s misses are the study\'s, over players and not over days', () => {
        const g = gradesOf(F.grades)!, of = (stat: string) => g.lines.find((l) => l.stat === stat)!;
        expect(g).toMatchObject({ ahead: false, days: 56 });
        // /mnt/project-files/basketball/projected-minutes/RESULT.md, 2026-27 to December 23
        expect([of('min').error, of('min').average, of('pts').error, of('pts').average, of('play').error].map((v) => Number(v!.toFixed(4)))).toEqual([4.365, 4.839, 4.3911, 4.5053, 0.0753]);
        expect(of('play').average).toBeNull();
    });
    test('one day projected ahead of its games is all that counts from then on', () => {
        const day = F.grades.filter((r: any) => r.game_date === '2026-12-23').map((r: any) => ({ ...r, before_tip: true }));
        const g = gradesOf([...F.grades.filter((r: any) => r.game_date !== '2026-12-23'), ...day])!;
        expect(g).toMatchObject({ ahead: true, days: 1 });
        expect(g.lines.find((l) => l.stat === 'min')!.error).toBeCloseTo(day.find((r: any) => r.stat === 'min').error, 9);
        expect(gradesOf([])).toBeNull();
    });
});

test('the report\'s clock', () => {
    expect([easternClock('2026-12-24T00:00:00'), easternClock('2026-12-25 12:05:00'), easternClock(null)]).toEqual(['12:00 AM ET', '12:05 PM ET', null]);
});

describe('/nba/projections', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        vi.useFakeTimers({ now: new Date('2026-12-25T15:00:00Z'), toFake: ['Date'] });
        sdv.from.mockReset().mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => (table === 'projected_box_grades' ? F.grades
            : F.box.filter((r: any) => (q.game_date ? r.game_date === q.game_date : r.game_date >= q.game_date__gte))));
    });
    afterEach(() => { vi.useRealTimers(); });
    const page = async (query = '', flagOverrides: Record<string, boolean> = bballOnly('bball-projected-box')) => {
        const { default: Page } = await import('../src/pages/nba/projections.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/nba/projections${query}`), locals: { preview: true, flagOverrides } as any });
    };
    const text = async (query = '') => withoutRoot(await (await page(query)).text()).replace(/\s+/g, ' ');
    test('today: its games, the first one\'s two teams, the report and the time it was made', async () => {
        const html = await text();
        expect(html).toContain('December 25, 2026');
        expect(html.match(/data-game="/g)).toHaveLength(5);
        expect(html.match(/data-team="/g)).toHaveLength(2);
        expect(html).toContain('Injury report of Dec 24, 12:00 AM ET. Not every team had filed for this game. Projected Dec 25, 4:16 AM ET. It stops changing at tip-off.');
        expect(html).toContain('56 days');
        expect(html).toContain('These were projected after the games, from the last injury report before each tip-off.');
        expect(html).toContain('injury report, and misses by more');
        expect(html).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
        expect(sdv.from.mock.calls.find((c) => c[1] === 'projected_box')![2]).toMatchObject({ game_date__gte: '2026-12-24', season: '2027' });
        expect(sdv.from).toHaveBeenCalledTimes(2);
    });
    test('?team= opens that team\'s game; the day before is one read more, and says it was projected afterwards', async () => {
        const last = gamesOf(CHRISTMAS)[4], late = await text(`?team=${last.away.id}`);
        expect(late).toContain(`data-team="${last.home.id}"`);
        expect(late).toContain('?date=2026-12-23');
        sdv.from.mockClear();
        const past = await text('?date=2026-12-23');
        expect(sdv.from).toHaveBeenCalledTimes(3);
        expect(past.match(/data-game="/g)).toHaveLength(15);
        expect(past).toContain('Projected after the game, from what was known before tip-off.');
        expect(past).toContain('>Out</span>');
        expect(past).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
        // a day nobody played is today's page
        expect(await text('?date=2026-12-24')).toContain('id="projected-day">December 25, 2026');
    });
    test('once a game was projected ahead, the season\'s misses are those games\' and the night-before note goes', async () => {
        const real = sdv.from.getMockImplementation()!;
        sdv.from.mockImplementation(async (...a: unknown[]) => (a[1] === 'projected_box_grades' ? F.grades.map((r: any) => ({ ...r, before_tip: r.game_date === '2026-12-23' })) : real(...a)));
        const html = await text();
        expect(html).toContain('Only projections made before tip-off count.');
        expect(html).not.toContain('projected-night');
        expect(html).not.toContain('injury report, and misses by more');
    });
    test('before the season\'s first projections the page says so; a failed read is the 503', async () => {
        sdv.from.mockResolvedValue([]);
        expect(await text()).toContain('No projections yet.');
        sdv.from.mockRejectedValue(new Error('503'));
        expect((await page()).status).toBe(503);
    });
    test('a grades outage preserves real projections without caching or replacing a historical date', async () => {
        sdv.from.mockImplementation(async (_s, table) => {
            if (table === 'projected_box_grades') throw new Error('grades unavailable');
            return CHRISTMAS;
        });
        const response = await page();
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        const html = await response.text();
        expect(html).toContain('id="projected-day">December 25, 2026');
        const ids = Array.from(html.matchAll(/data-game="([^"]+)"/g), match => match[1]);
        expect(ids.sort()).toEqual([...new Set(CHRISTMAS.map((row: { game_id: string }) => String(row.game_id)))].sort());
        expect(html).toContain('Season grades are temporarily unavailable.');
        expect(html).not.toContain('id="projected-grades"');
        expect((await page('?date=2026-12-23')).status).toBe(503);
        sdv.from.mockRejectedValueOnce(new Error('no grades')).mockResolvedValueOnce([]);
        expect((await page()).status).toBe(503);
    });
    test('without Plus once it launches, the card and no read', async () => {
        const locked = await (await page('', { ...bballOnly('bball-projected-box'), 'gop-plus': true })).text();
        expect(locked).not.toContain('data-game="');
        expect(sdv.from).not.toHaveBeenCalled();
    });
});
