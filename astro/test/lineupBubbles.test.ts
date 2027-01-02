// Lineup bubbles ('bball-lineup-bubbles', ACC-2026-0520) on Minnesota's real 2024-25 units (fixtures/README.md: lineups-nba-2025.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, test, vi } from 'vitest';
import LineupsTab from '../src/components/nba/LineupsTab.astro';
import { retrieveLeagueUnits } from '../src/resources/lineups';
import { DEFAULT_X, DEFAULT_Y, parseAxis } from '../src/utils/lineupAxes';
import { axisKeys, playerNames, unitLabels } from '../src/utils/lineups';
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

// 'bball-lineup-axes': every NBA five of 2025-26 with 150 or more possessions, all 30 teams (fixtures/README.md: lineups-fives-2026.json.gz).
describe('any stat on either axis', () => {
    const LEAGUE = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/lineups-fives-2026.json.gz', import.meta.url))).toString()).nba as any[];
    const WOLVES = 1610612750, ours = LEAGUE.filter((u) => u.team_id === WOLVES && u.poss >= 200), rest = LEAGUE.filter((u) => u.team_id !== WOLVES && u.poss >= 200);
    const chart = async (x: string, y: string, league: [number, number][] | null, query = '') => (await AstroContainer.create()).renderToString(LineupsTab, {
        request: new Request(`https://gameonpaper.com/nba/team/${WOLVES}?season=2026&min=200${query}`), locals: { league: 'nba', preview: true, flagOverrides: bballOnly('bball-lineups', 'bball-lineup-bubbles', 'bball-lineup-axes') } as any,
        props: { data: { unit: 5, basis: 'per100', gate: '200', sort: 'poss', dir: 'desc', units: ours, labels: unitLabels(ours, playerNames(NBA.names, [])), axes: { x, y, league } }, season: 2026, current: 2027, basePath: `/nba/team/${WOLVES}`, teamName: 'Minnesota Timberwolves' } as any,
    });
    const pair = (x: string, y: string) => rest.map((u): [number, number] => [u[x], u[y]]);
    const dots = (html: string) => (/id="lineup-bubbles-league" d="([^"]+)"/.exec(html)?.[1] ?? '').split('M').filter(Boolean);

    test('the team in color on every other unit of the league, better always right and up', async () => {
        const html = await chart('off_rtg', 'def_rtg', pair('off_rtg', 'def_rtg'));
        expect(dots(html)).toHaveLength(rest.length);
        const all = bubbles(html);
        expect(all).toHaveLength(ours.length);
        const at = (u: any) => all.find((b) => b.id === u.lineup_id)!;
        const by = (key: string) => [...ours].sort((a, b) => a[key] - b[key]);
        expect(at(by('off_rtg').at(-1)).x).toBeGreaterThan(at(by('off_rtg')[0]).x);
        expect(at(by('def_rtg')[0]).y).toBeLessThan(at(by('def_rtg').at(-1)).y);
        expect(html).toContain('DRtg (lower is better)');
        for (const d of dots(html)) { const [x, y] = d.split(/[ h]/).map(Number); expect(x >= 60 && x <= 704 && y >= 12 && y <= 332, d).toBe(true); }
        expect(html).not.toMatch(/NaN|undefined/);
    });
    test('the chosen stats stay with the unit size, the gate and the picked player, and are in the address only when they are not the default', async () => {
        const html = await chart('efg_pct', 'net_rtg', pair('efg_pct', 'net_rtg'), '&x=efg_pct');
        const options = (id: string) => [...new RegExp(`id="${id}"[^>]*>(.*?)</select>`, 's').exec(html)![1].matchAll(/value="([^"]+)"([^>]*)/g)].map((m) => ({ href: m[1].replaceAll('&amp;', '&').replaceAll('&#38;', '&'), on: m[2].includes('selected') }));
        expect(options('lineups-unit').every((o) => o.href.includes('x=efg_pct'))).toBe(true);
        expect(options('lineup-bubbles-player').every((o) => o.href.includes('x=efg_pct') && !o.href.includes('y='))).toBe(true);
        expect(options('lineup-bubbles-x').find((o) => o.on)!.href).toContain('x=efg_pct');
        expect(options('lineup-bubbles-x').find((o) => !o.href.includes('x='))!.on).toBe(false);
        expect(options('lineup-bubbles-x')).toHaveLength(13);
    });
    test('the league could not be read: the team alone, and it says so', async () => {
        const html = await chart('poss', 'net_rtg', null);
        expect(dots(html)).toHaveLength(0);
        expect(bubbles(html)).toHaveLength(ours.length);
        expect(html).toContain('temporarily unavailable');
    });
    test('?x= and ?y= take the table\'s columns only, shot zones in college', () => {
        expect(parseAxis('def_rtg', axisKeys('nba'), DEFAULT_X)).toBe('def_rtg');
        expect(parseAxis('rim_rate', axisKeys('nba'), DEFAULT_X)).toBe('poss');
        expect(parseAxis('rim_rate', axisKeys('mbb'), DEFAULT_X)).toBe('rim_rate');
        expect(parseAxis('lineup_id', axisKeys('mbb'), DEFAULT_Y)).toBe('net_rtg');
    });
    test('one read for all of a league\'s teams: the two stats, the unit size and the gate', async () => {
        const urls: string[] = [];
        vi.stubGlobal('fetch', async (u: any) => { urls.push(String(u?.url ?? u)); return new Response(JSON.stringify({ data: [] }), { headers: { 'content-type': 'application/json' } }); });
        await retrieveLeagueUnits('nba', 2026, 5, '200', ['off_rtg', 'def_rtg']).catch(() => undefined);
        vi.unstubAllGlobals();
        const q = new URL(urls.find((u) => u.includes('lineup_seasons'))!).searchParams;
        expect(Object.fromEntries(q)).toMatchObject({ season: '2026', n_players: '5', poss__gte: '200', order: '-poss', limit: '600', select: 'team_id,poss,def_rtg,off_rtg' });
        expect(q.has('team_id')).toBe(false);
    });
});
