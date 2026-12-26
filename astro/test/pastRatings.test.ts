// Ratings by date ('bball-past-ratings', ACC-2026-0426) on real NBA and WNBA daily ratings (fixtures/README.md: past-ratings.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/past-ratings.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { listedSeasons } from '../src/basketball/config';
import { dateInForce, defaultDate, floorOn, pastRatings } from '../src/utils/pastRatings';
import { bballOnly } from './helpers/flags';
import { withoutRoot } from './helpers/astroRoot';

const plain = (html: string) => html.replace(/&(?:amp|#38);/g, '&');

const N = F.nba, [OPEN, NOV, JAN, APR] = ['2025-10-21', '2025-11-04', '2026-01-06', '2026-04-07'], LATEST = '2026-12-26';

describe('the date and its floor', () => {
    test('a day reads the rating date in force; before opening night, the first', () => {
        expect(dateInForce(N.dates[2026], '2026-01-10')).toBe(JAN);
        expect(dateInForce(N.dates[2026], JAN)).toBe(JAN);
        expect(dateInForce(N.dates[2026], '2025-07-01')).toBe(OPEN);
        expect(dateInForce(N.dates[2026], '2026-06-30')).toBe(APR);
    });
    test('the page opens four weeks before the latest rating; a season younger than that, on its first', () => {
        expect(defaultDate(N.dates[2027])).toBe('2026-11-24');
        expect(defaultDate(N.dates[2027].slice(0, 3))).toBe('2026-10-20');
    });
    test('the floor grows over four weeks and stops', () => {
        expect([OPEN, NOV, JAN].map((d) => floorOn(250, OPEN, d))).toEqual([0, 125, 250]);
    });
});

describe('the places', () => {
    const then = { rows: N.days[JAN], floor: 250 }, now = { rows: N.days[LATEST], floor: 250 };
    test('best first among named players over the floor, places counted from the producer\'s numbers', () => {
        for (const [sort, col] of [['net', 'current_impact'], ['off', 'o_current_impact'], ['def', 'd_current_impact']] as const) {
            const lines = pastRatings(then, N.players[2026], now, sort);
            const named = new Set(N.players[2026].map((p: any) => p.player_id));
            const pool = N.days[JAN].filter((r: any) => r.off_poss >= 250 && named.has(r.player_id));
            expect(lines).toHaveLength(pool.length);
            for (const l of lines) expect(l.rank).toBe(1 + pool.filter((r: any) => r[col] > l[sort]).length);
            expect(lines.map((l) => l.rank)).toEqual([...lines.map((l) => l.rank)].sort((a, b) => a - b));
        }
    });
    test('now is the latest rating; a player with none has none, and one under the floor has no place', () => {
        const lines = pastRatings(then, N.players[2026], now, 'net'), latest = new Map(N.days[LATEST].map((r: any) => [r.player_id, r]));
        for (const l of lines) expect(l.now?.value ?? null).toBe((latest.get(l.id) as any)?.current_impact ?? null);
        expect(lines.some((l) => l.now === null)).toBe(true);
        const under = lines.filter((l) => l.now && (latest.get(l.id) as any).off_poss < 250);
        expect(under.length).toBeGreaterThan(0);
        expect(under.every((l) => l.now!.rank === null)).toBe(true);
    });
    test('opening night ranks everyone who went on to play', () => {
        const lines = pastRatings({ rows: N.days[OPEN], floor: 0 }, N.players[2026], null, 'net');
        const rated = new Set(N.days[OPEN].map((r: any) => r.player_id));
        expect(lines).toHaveLength(N.players[2026].filter((p: any) => rated.has(p.player_id)).length);
        expect(lines.every((l) => l.now === null)).toBe(true);
    });
});

describe('/<league>/players/ratings', () => {
    let container: AstroContainer;
    const ON = bballOnly('bball-past-ratings', 'bball-current-impact', 'wnba-current-impact');
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    // the Data API over the fixture: one table's filters, order and limit as the reads send them
    let league = 'nba';
    beforeEach(() => {
        league = 'nba';
        sdv.from.mockReset().mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => {
            const D = F[league];
            if (table === 'player_impact') return D.players[q.season] ?? [];
            const dates: string[] = D.dates[q.season] ?? [];
            if (q.select === 'as_of') return q.player_id ? dates.map((as_of) => ({ as_of })) : dates.slice(-1).map((as_of) => ({ as_of }));
            const rows = D.days[q.as_of];
            if (!rows) throw new Error(`the fixture has no ${q.as_of}`);
            return rows;
        });
    });
    const section = (html: string) => html.slice(html.indexOf('data-flag="bball-past-ratings"'), html.indexOf('<script', html.indexOf('data-flag=')));
    const page = async (query = '', flagOverrides: Record<string, boolean> = ON) => {
        const { default: Page } = league === 'nba' ? await import('../src/pages/nba/players/ratings.astro') : await import('../src/pages/wnba/players/ratings.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/players/ratings${query}`), locals: { preview: true, flagOverrides } as any });
    };
    test('bare: four weeks ago beside now, every rating date in the select', async () => {
        const html = await (await page()).text();
        expect(html).toMatch(/<option value="[^"]*" selected[^>]*>November 24, 2026</);
        expect(html).toContain('Now is December 26, 2026');
        expect(html.match(/<tr data-player="/g)).toHaveLength(100);
        expect(html.match(/<select id="past-date"[\s\S]*?<\/select>/)![0].match(/<option/g)).toHaveLength(N.dates[2027].length);
        expect(withoutRoot(section(html))).not.toMatch(/NaN|undefined|null/);
    });
    test('a past season\'s date, sorted by defense: each row is the producer\'s, and the sort is kept by the date select', async () => {
        const html = plain(await (await page('?season=2026&date=2026-01-08&sort=def')).text());
        expect(html).toContain('players with at least 250 offensive possessions before that date.');
        const [best] = pastRatings({ rows: N.days[JAN], floor: 250 }, N.players[2026], { rows: N.days[LATEST], floor: 250 }, 'def');
        const row = html.match(new RegExp(`<tr data-player="${best.id}"[\\s\\S]*?</tr>`))![0];
        const cells = [...row.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
        const minus = (v: string) => Number(v.replace('−', '-'));
        expect(cells.slice(0, 2)).toEqual([best.team, '1']);
        expect(cells.slice(2, 5).map(minus)).toEqual([best.net, best.off, best.def].map((v) => Number(v.toFixed(1))));
        // Change is the difference of the two numbers printed
        for (const r of [...html.matchAll(/<tr data-player="\d+"[\s\S]*?<\/tr>/g)].map((m) => [...m[0].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((c) => c[1]))) if (r[7] !== '—') expect(minus(r[7])).toBeCloseTo(minus(r[6]) - minus(r[4]), 6);
        expect(html).toMatch(/value="\/nba\/players\/ratings\?season=2026&date=2026-04-07&sort=def"/);
    });
    test('the latest date has nothing to compare with; a bad season or date falls back', async () => {
        const html = await (await page(`?date=${LATEST}`)).text();
        expect(html).not.toContain('>Now</th>');
        expect(await (await page('?season=1999&date=soon&sort=x')).text()).toMatch(/<option value="[^"]*" selected[^>]*>November 24, 2026</);
    });
    test('before the newest season\'s first rating, the season before is the newest', async () => {
        const real = sdv.from.getMockImplementation()!;
        sdv.from.mockImplementation(async (s: unknown, t: string, q: Record<string, string>) => (Number(q.season) === listedSeasons('nba').at(-1) && t === 'current_impact' ? [] : real(s, t, q)));
        const html = await (await page(`?date=${JAN}`)).text();
        expect(html).toMatch(/<option value="[^"]*" selected[^>]*>January 6, 2026</);
        expect(html).toContain('Now is April 7, 2026');
    });
    test('a date published while the page is read is not offered yet: nothing is newer than now', async () => {
        const real = sdv.from.getMockImplementation()!;
        sdv.from.mockImplementation(async (s: unknown, t: string, q: Record<string, string>) => [...await real(s, t, q), ...(q.player_id ? [{ as_of: '2026-12-27' }] : [])]);
        const html = await (await page('?date=2026-12-30')).text();
        expect(html).toMatch(/<option value="[^"]*" selected[^>]*>December 26, 2026</);
        expect(html).not.toContain('December 27, 2026');
    });
    test('the WNBA, on its own floor', async () => {
        league = 'wnba';
        const html = await (await page('?date=2026-07-03')).text();
        expect(html).toContain('with at least 100 offensive possessions');
        expect(html).toContain('href="/wnba/player');
    });
    test('off, the 404; locked, the card and no read; a failed read, the 503', async () => {
        const { preparePastRatings } = await import('../src/routes/basketball/pastRatings');
        const prep = (flagOverrides: Record<string, boolean>) => preparePastRatings({ url: new URL('https://gameonpaper.com/nba/players/ratings'), locals: { preview: true, flagOverrides }, response: { headers: new Headers() } } as any, 'nba');
        expect(await prep(bballOnly('bball-current-impact'))).toEqual({ notFound: true });
        expect(await prep(bballOnly('bball-past-ratings'))).toEqual({ notFound: true });
        const locked = await (await page('', { ...ON, 'gop-plus': true })).text();
        expect(locked).not.toContain('data-player="');
        expect(sdv.from).not.toHaveBeenCalled();
        sdv.from.mockRejectedValue(new Error('503'));
        expect((await page()).status).toBe(503);
    });
});
