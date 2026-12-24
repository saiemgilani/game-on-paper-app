// Team history ('bball-team-history', ACC-2026-0528) on Boston's rows of the public NBA team-strength files, 1996-97 to 2026-27 (fixtures/README.md: team-history-bos.json).
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const ROWS = JSON.parse(readFileSync(new URL('./fixtures/team-history-bos.json', import.meta.url)).toString());
const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
import { parseStats, statHistory, teamStats } from '../src/utils/teamHistory';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { sdv.rows.mockReset().mockResolvedValue(ROWS); });
const page = async (query = '') => {
    const { default: Page } = await import('../src/pages/nba/teams/history.astro');
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/nba/teams/history${query}`), locals: { preview: true, flagOverrides: bballOnly('bball-team-history') } as any });
};

test('a stat\'s seasons are in order with their ranks, and a season without the number is left out', () => {
    const net = teamStats('nba').find((s) => s.key === 'adj_net_rtg')!;
    const h = statHistory([], [...ROWS].reverse(), net);
    expect(h).toHaveLength(ROWS.length);
    expect(h[0].season).toBe(1997);
    expect(h.find((p) => p.season === 2024)).toMatchObject({ rank: 1 });
    expect(statHistory([], [{ season: 1997, adj_net_rtg: null }, ...ROWS.slice(1)], net)).toHaveLength(ROWS.length - 1);
    expect(parseStats('efg_pct,nope,efg_pct,pace,sos,net_rtg', 'nba').map((s) => s.key)).toEqual(['efg_pct', 'pace', 'sos']);
    expect(parseStats(null, 'mbb').map((s) => s.label)).toEqual(['Adj. EM', 'Adj. O', 'Adj. D']);
});
test('a folded franchise is on the list under its last name; an admin\'s flags ride along on the links', async () => {
    const { default: Wnba } = await import('../src/pages/wnba/teams/history.astro');
    const html = await container.renderToString(Wnba, { request: new Request('https://gameonpaper.com/wnba/teams/history'), locals: { preview: true, flagOverrides: bballOnly('bball-team-history') } as any });
    expect(html).toContain('>Houston Comets<');
    const flagged = await (await page('?team=1610612738&flags=coaches:on')).text();
    expect(flagged).toMatch(/href="\/nba\/team\/1610612738\?season=2024&amp;flags=coaches%3Aon"/);
});
test('no team, no read; a team, a chart a stat and only the tables they need; ranks put first place on top', async () => {
    expect(await (await page()).text()).toContain('Pick a team to start.');
    expect(sdv.rows).not.toHaveBeenCalled();
    const html = await (await page('?team=1610612738')).text();
    expect(sdv.rows.mock.calls.map((c) => c[1])).toEqual(['team_strength']);
    expect(html.match(/data-stat="/g)).toHaveLength(3);
    expect(html.match(/data-season="/g)).toHaveLength(ROWS.length);
    expect(withoutRoot(html)).not.toMatch(/NaN|undefined/);
    const ranks = await (await page('?team=1610612738&stats=adj_net_rtg&show=rank')).text();
    const cy = (season: string) => Number(ranks.match(new RegExp(`cy="([\\d.]+)"[^>]*><title>${season}:`))![1]);
    expect(cy('2023-24')).toBeLessThan(cy('2006-07')); // first in the league, against a 24-win season
    sdv.rows.mockRejectedValue(new Error('503'));
    expect((await page('?team=1610612738')).status).toBe(503);
});
