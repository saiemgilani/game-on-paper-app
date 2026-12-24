// Lineup bubbles ('bball-lineup-bubbles', ACC-2026-0520) on Minnesota's real 2024-25 units (fixtures/README.md: lineups-nba-2025.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { expect, test } from 'vitest';
import LineupsTab from '../src/components/nba/LineupsTab.astro';
import { playerNames, unitLabels } from '../src/utils/lineups';
import { bballOnly } from './helpers/flags';

const NBA = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/lineups-nba-2025.json.gz', import.meta.url))).toString());
const units = NBA.units.filter((u: any) => u.n_players === 5 && u.poss >= 100), labels = unitLabels(units, playerNames(NBA.names, []));
const EDWARDS = '1630162';
const render = async (flags: Record<string, boolean>, query = '') => (await AstroContainer.create()).renderToString(LineupsTab, {
    request: new Request(`https://gameonpaper.com/nba/team/1610612750${query}`), locals: { league: 'nba', preview: true, flagOverrides: flags } as any,
    props: { data: { unit: 5, basis: 'per100', gate: '100', sort: 'poss', dir: 'desc', units, labels }, season: 2025, current: 2027, basePath: '/nba/team/1610612750', teamName: 'Minnesota Timberwolves' } as any,
});
const bubbles = (html: string) => [...html.matchAll(/<circle data-unit="([^"]+)" cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)" fill="([^"]+)"/g)].map((m) => ({ id: m[1], x: Number(m[2]), y: Number(m[3]), r: Number(m[4]), on: m[5].includes('blue') }));

test('a bubble a unit: more possessions further right, a better net higher, more minutes bigger', async () => {
    const all = bubbles(await render(bballOnly('bball-lineups', 'bball-lineup-bubbles')));
    expect(all).toHaveLength(units.length);
    const at = new Map(all.map((b) => [b.id, b])), of = (u: any) => at.get(u.lineup_id)!;
    const [first, second] = [...units].sort((a: any, b: any) => b.poss - a.poss);
    expect(of(first).x).toBeGreaterThan(of(second).x);
    const net = [...units].sort((a: any, b: any) => b.net_rtg - a.net_rtg);
    expect(of(net[0]).y).toBeLessThan(of(net.at(-1)).y);
    const time = [...units].sort((a: any, b: any) => b.minutes - a.minutes);
    expect(of(time[0]).r).toBeCloseTo(13, 1);
    expect(of(time.at(-1)).r).toBeLessThan(of(time[0]).r);
    expect(all.every((b) => b.on)).toBe(true);
});
test('?lplayer= picks out one player\'s units, and someone not on them picks out nobody', async () => {
    const flags = bballOnly('bball-lineups', 'bball-lineup-bubbles');
    const picked = bubbles(await render(flags, `?lplayer=${EDWARDS}`));
    const his = units.filter((u: any) => u.lineup_id.split('-').includes(EDWARDS)).map((u: any) => u.lineup_id).sort();
    expect(his.length).toBeGreaterThan(0);
    expect(his.length).toBeLessThan(units.length);
    expect(picked.filter((b) => b.on).map((b) => b.id).sort()).toEqual(his);
    expect(bubbles(await render(flags, '?lplayer=1')).every((b) => b.on)).toBe(true);
});
test('off: not a byte of it', async () => {
    expect(await render(bballOnly('bball-lineups'))).not.toContain('bubbles');
});
