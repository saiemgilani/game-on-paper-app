// The Players column ('bball-lineup-sum', ACC-2026-0462): Boston's real 2025-26 fives beside the league's ratings of April 7, 2026
// (fixtures/README.md: lineup-finder.json.gz, leaderboards-current-impact-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const fixture = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const F = fixture('lineup-finder.json.gz'), I = fixture('leaderboards-current-impact-2026.json.gz'), NBA = fixture('lineups-nba-2025.json.gz');
const MBB_STRENGTH = fixture('conferences-mbb-2026.json.gz').team_strength;
const sdv = vi.hoisted(() => ({ rows: vi.fn(), season: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => sdv.season(...a) }));
import LineupsTab from '../src/components/nba/LineupsTab.astro';
import { fiveRatings, sumOfFive } from '../src/utils/lineupSum';
import { playerNames, unitLabels } from '../src/utils/lineups';
import { bballOnly } from './helpers/flags';

const DAY = '2026-04-07', ON = bballOnly('bball-lineup-finder', 'bball-lineup-sum', 'bball-current-impact');
let container: AstroContainer, ratingsFail = false;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => {
    ratingsFail = false;
    sdv.season.mockReset().mockResolvedValue(F.nba.players);
    sdv.rows.mockReset().mockImplementation(async (source: { namespace: string }, table: string, q: Record<string, string>) => {
        if (table === 'current_impact') {
            if (ratingsFail) throw new Error('503');
            return q.as_of ? I.currentRows : I.latest;
        }
        if (source.namespace === 'mbb') return ({ game_lineups_used: F.mbb.rows, team_strength: MBB_STRENGTH, ncaa_player_box: F.mbb.box } as any)[table];
        return ({ game_lineups_used: F.nba.rows, team_strength: F.nba.strength, shot_player_games: F.nba.games } as any)[table];
    });
});
const page = async (league: 'nba' | 'mbb', flags: Record<string, boolean>) => {
    const { default: Page } = league === 'nba' ? await import('../src/pages/nba/lineups/find.astro') : await import('../src/pages/mbb/lineups/find.astro');
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/lineups/find?team=${league === 'nba' ? 1610612738 : 150}&season=2026`), locals: { preview: true, flagOverrides: flags } as any });
};
const asked = () => sdv.rows.mock.calls.filter((c) => c[1] === 'current_impact').length;
/** The five's sum from the rows themselves: each side less the league's average by that side's possessions. */
const byHand = (ids: string[]) => ['o', 'd'].reduce((n, side) => {
    const w = side === 'o' ? 'off_poss' : 'def_poss', v = `${side}_current_impact`;
    const zero = I.currentRows.reduce((s: number, r: any) => s + r[v] * r[w], 0) / I.currentRows.reduce((s: number, r: any) => s + r[w], 0);
    return n + ids.reduce((s, id) => s + I.currentRows.find((r: any) => String(r.player_id) === id)[v] - zero, 0);
}, 0);

test('the finder: every five\'s ratings added up, and the day they are of', async () => {
    const html = await (await page('nba', ON)).text();
    const rows = html.split('data-five="').slice(1).map((r) => ({ id: r.slice(0, r.indexOf('"')), sum: r.match(/data-sum[^>]*>([^<]*)</)![1] }));
    expect(rows.length).toBeGreaterThan(10);
    for (const r of rows.slice(0, 10)) expect(Number(r.sum.replace('−', '-')), r.id).toBeCloseTo(byHand(r.id.split('-')), 1);
    expect(html).toContain('daily ratings of April 7, 2026');
});
test('the team page\'s table: fives with the ratings, and nothing without them', async () => {
    const units = NBA.units.filter((u: any) => u.n_players === 5 && u.poss >= 100), labels = unitLabels(units, playerNames(NBA.names, []));
    const ratings = fiveRatings(DAY, I.currentRows);
    const tab = (data: object) => container.renderToString(LineupsTab, { request: new Request('https://gameonpaper.com/nba/team/1610612750'), locals: { league: 'nba', preview: true, flagOverrides: ON } as any,
        props: { data: { unit: 5, basis: 'per100', gate: '100', sort: 'poss', dir: 'desc', units, labels, ...data }, season: 2025, current: 2027, basePath: '/nba/team/1610612750', teamName: 'Minnesota Timberwolves' } as any });
    const cells = [...(await tab({ ratings })).matchAll(/data-sum[^>]*>([^<]*)</g)].map((m) => m[1]);
    expect(cells).toHaveLength(units.length);
    expect(cells.some((c) => c !== '—')).toBe(true);
    expect(await tab({})).not.toContain('Players adds up');
});
test('four players, or one with no rating, have no sum', () => {
    const r = fiveRatings(DAY, I.currentRows), ids = I.currentRows.slice(0, 5).map((x: any) => x.player_id);
    expect(sumOfFive(r, ids)).toBeCloseTo(byHand(ids.map(String)), 9);
    expect(sumOfFive(r, [...ids.slice(0, 4), null])).toBeNull();
    expect(sumOfFive(r, [...ids.slice(0, 4), 1])).toBeNull();
});
test('no ratings read: the page without the column, not kept; college, a locked rating and the flag off: no read', async () => {
    ratingsFail = true;
    const res = await page('nba', ON);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    expect(await res.text()).not.toContain('data-sum');
    sdv.rows.mockClear();
    expect(await (await page('mbb', ON)).text()).not.toContain('data-sum');
    await page('nba', bballOnly('bball-lineup-finder', 'bball-lineup-sum'));
    expect(await (await page('nba', bballOnly('bball-lineup-finder', 'bball-current-impact'))).text()).not.toContain('data-sum');
    expect(asked()).toBe(0);
});
