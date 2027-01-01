// The league minutes table ('bball-league-minutes') on the real projections of December 23 and 25, 2026 (fixtures/README.md: projected-box.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';

const BOX: any[] = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/projected-box.json.gz', import.meta.url))).toString()).box;
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { MINUTES_SORTS, nextGames, sortMinutes } from '../src/utils/leagueMinutes';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-23T15:00:00Z'), toFake: ['Date'] });
    sdv.from.mockReset().mockImplementation(async (_s: unknown, _t: string, q: Record<string, string>) => BOX.filter((r) => r.game_date >= q.game_date__gte));
});
afterEach(() => { vi.useRealTimers(); });
const page = async (query = '', flags: Record<string, boolean> = bballOnly('bball-league-minutes')) =>
    container.renderToResponse((await import('../src/pages/nba/players/minutes.astro')).default, { request: new Request(`https://gameonpaper.com/nba/players/minutes${query}`), locals: { preview: true, flagOverrides: flags } as any });
const text = async (query = '') => withoutRoot(await (await page(query)).text()).replace(/\s+/g, ' ');

test('one row a player, his next game: a team playing on both days keeps the first, and a day already played is dropped', () => {
    const both = nextGames(BOX, '2026-12-23'), later = nextGames(BOX, '2026-12-24');
    expect(both).toHaveLength(new Set(BOX.map((r) => r.player_id)).size);
    for (const r of both) expect(r.date).toBe(BOX.filter((b) => b.player_id === r.id).map((b) => b.game_date).sort()[0]);
    expect(later.length).toBe(BOX.filter((r) => r.game_date === '2026-12-25').length);
    expect(nextGames(BOX, '2026-12-26')).toEqual([]);
});
test('a team\'s expected minutes are the 240 it plays', () => {
    const minutes = new Map<number, number>();
    for (const r of nextGames(BOX, '2026-12-23')) minutes.set(r.team, (minutes.get(r.team) ?? 0) + r.expected!);
    expect(minutes.size).toBe(30);
    for (const [team, n] of minutes) expect(n, String(team)).toBeCloseTo(240, 2);
});
test('every column from the most, and whoever is listed Out, with no minutes, after everyone', () => {
    const rows = nextGames(BOX, '2026-12-23'), out = rows.filter((r) => r.minutes === null).length;
    expect(out).toBeGreaterThan(50);
    for (const sort of MINUTES_SORTS) {
        const s = sortMinutes(rows, sort);
        expect(s.slice(-out).every((r) => r.minutes === null), sort).toBe(true);
        const values = s.slice(0, -out).map((r) => r[sort] ?? -Infinity);
        expect(values, sort).toEqual([...values].sort((a, b) => b - a));
    }
});
test('the page: every player, one team with ?team=, and the numbers are the producer\'s', async () => {
    const html = await text(), rows = nextGames(BOX, '2026-12-23');
    expect(html.match(/data-player="/g)).toHaveLength(rows.length);
    const top = sortMinutes(rows, 'minutes')[0], row = html.split(`data-player="${top.id}"`)[1].split('</tr>')[0];
    expect(html.indexOf('data-player="')).toBe(html.indexOf(`data-player="${top.id}"`));
    expect(row).toContain(`>${top.minutes!.toFixed(1)}</td>`);
    expect(row).toContain(`>${top.average!.toFixed(1)}</td>`);
    expect(html).not.toContain('>100%</td>');
    const team = await text('?team=1610612752&sort=change');
    expect(team.match(/data-player="/g)).toHaveLength(rows.filter((r) => r.team === 1610612752).length);
    expect(team).toContain('players on New York Knicks.');
    // one read, this season's, from today
    expect(sdv.from.mock.calls[0][2]).toMatchObject({ season: '2027', game_date__gte: '2026-12-23' });
    for (const h of [html, team]) expect(h).not.toMatch(/>[^<]*(NaN|undefined)[^<]*</);
});
test('locked once Plus launches: the card and no read; off, no page; no games ahead is said; a failed read is a 503', async () => {
    expect(await (await page('', { ...bballOnly('bball-league-minutes'), 'gop-plus': true })).text()).not.toContain('data-player="');
    await expect(page('', bballOnly())).rejects.toThrow('/404'); // the container can't serve the rewrite target
    expect(sdv.from).not.toHaveBeenCalled();
    sdv.from.mockResolvedValue([]);
    expect(await text()).toContain('id="league-minutes-none"');
    sdv.from.mockRejectedValue(new Error('503'));
    expect((await page()).status).toBe(503);
});
