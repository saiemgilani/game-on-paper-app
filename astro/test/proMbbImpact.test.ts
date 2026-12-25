import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// College transfer impact, men and women (/pro/mbb/impact, ACC-2026-0461). Who may open it is in proMbb.test.ts. The
// numbers are paid and this repository is public, so the files under fixtures/pro/mbb/impact/ are made up by hand.
vi.mock('astro:env/server', () => ({ getSecret: () => 'test-secret' }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { PRO_BUCKET } from './helpers/memKV';
import { CACHE_KEY_PARAMS, keyedRequest } from '../src/utils/cacheKey';
import { impactHref, impactPlot, impactRows, impactTrust, parseImpact, type ImpactIndex, type ImpactSeason } from '../src/utils/proMbbImpact';

const read = <T>(rest: string): T => JSON.parse(readFileSync(new URL(`./fixtures/pro/mbb/impact/${rest}`, import.meta.url)).toString());
const index = read<ImpactIndex>('index.json');
const men = read<ImpactSeason>('mens/2026.json');
const parse = (q: string) => parseImpact(new URLSearchParams(q), index);

describe('the query', () => {
    test('men and the newest finished season by default; a season the league lacks falls back', () => {
        expect(parse('')).toEqual({ league: 'mens', season: 2026 });
        expect(parse('season=2027')).toEqual({ league: 'mens', season: 2027 });
        expect(parse('league=womens&season=2027')).toEqual({ league: 'womens', season: 2026 });
        expect(parse('league=__proto__&season=2026e0')).toEqual({ league: 'mens', season: 2026 });
        const shuffled = { ...index, leagues: { ...index.leagues, mens: { ...index.leagues.mens, seasons: [...index.leagues.mens.seasons].reverse() } } };
        expect(parseImpact(new URLSearchParams(), shuffled).season).toBe(2026); // by year, not by the file's order
        expect(parseImpact(new URLSearchParams('league=womens'), null)).toEqual({ league: 'womens', season: null });
    });

    test('every parameter the pages read survives the Worker\'s cache key', () => {
        const asked = { league: 'womens', season: '2026', view: 'talent', q: 'kan', conference: 'Big 12', sort: 'team' };
        for (const p of Object.keys(asked)) expect([...CACHE_KEY_PARAMS], p).toContain(p);
        const kept = new URL(keyedRequest(new Request(`https://gameonpaper.com/pro/mbb/impact?${new URLSearchParams(asked)}`)).url).searchParams;
        expect(Object.fromEntries(kept)).toEqual(asked);
    });

    test('links carry the league and season', () => {
        expect(impactHref('womens', 2026, { sort: 'team' })).toBe('/pro/mbb/impact?league=womens&season=2026&sort=team');
        expect(impactHref('mens', 2026, {}, '2305')).toBe('/pro/mbb/impact/2305?league=mens&season=2026');
    });
});

test('rows: by net talent, a team with no rating last in the sorts it lacks, name and conference narrow', () => {
    const names = (o = {}) => impactRows(men.teams, o).map((t) => t.team);
    expect(names()).toEqual(['Kansas', 'Georgia', 'Purdue']);
    expect(names({ sort: 'actual_change' })).toEqual(['Kansas', 'Purdue', 'Georgia']);
    expect(names({ sort: 'team' })).toEqual(['Georgia', 'Kansas', 'Purdue']);
    expect(names({ q: 'KAN' })).toEqual(['Kansas']);
    expect(names({ conference: 'SEC' })).toEqual(['Georgia']);
});

test('the trust sentence follows the verdict and never claims more', () => {
    const a = men.accuracy!;
    expect(impactTrust(a)).toContain('9.1% better');
    expect(impactTrust(a)).toContain('2011-12 to 2025-26');
    expect(impactTrust(a)).not.toContain('suggestive');
    expect(impactTrust(index.leagues.womens.accuracy)).toContain('only suggestive');
    expect(impactTrust({ ...a, verdict: 'none' })).toMatch(/did no better/);
    expect(impactTrust({ ...a, verdict: 'none' })).not.toContain('%');
    expect(impactTrust(null)).toBeNull();
});

test('the chart plots teams with a change, on the axis asked for', () => {
    const count = impactPlot(men.teams, 'count')!;
    expect(count.dots.map((d) => d.team.team)).toEqual(['Kansas', 'Purdue']);
    expect(count.dots[0].cx).toBeGreaterThan(count.dots[1].cx);
    expect(count.dots[0].cy).toBeLessThan(count.y(0)); // a gain is above the zero line
    expect(impactPlot(men.teams, 'talent')!.xTicks.some((v) => v < 0)).toBe(true);
    expect(impactPlot(read<ImpactSeason>('mens/2027.json').teams, 'count')).toBeNull();
});

describe('the pages', () => {
    const viewer = { email: 'coach@example.edu', tier: 'pro', expires: '2099-01-01T00:00:00Z', addons: ['portal'] };
    let container: Awaited<ReturnType<typeof AstroContainer.create>>;
    let pages: Record<'index' | 'team', any>;
    beforeAll(async () => {
        container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        pages = { index: (await import('../src/pages/pro/mbb/impact/index.astro')).default, team: (await import('../src/pages/pro/mbb/impact/[id].astro')).default };
    }, 120_000);
    beforeEach(() => PRO_BUCKET.m.clear());
    const respond = (page: 'index' | 'team', query = '', id = '2305') => container.renderToResponse(pages[page], {
        params: page === 'team' ? { id } : {}, request: new Request(`https://gameonpaper.com/pro/mbb/impact${page === 'team' ? `/${id}` : ''}${query}`),
        locals: { preview: true, pro: viewer } as any,
    });
    const main = async (...a: Parameters<typeof respond>) => {
        const res = await respond(...a);
        expect(res.status).toBe(200);
        return (await res.text()).split('data-flag="pro-mbb">').at(-1)!.split('<footer')[0];
    };
    const cells = (html: string, mark: string) => [...html.split('<tbody>').slice(1).join('').split(mark)[1].split('</tr>')[0].matchAll(/<td[^>]*>([^<]*)</g)].map((m) => m[1]);

    test('a finished season: chart, rows with the change, the trust line and the limits', async () => {
        const html = await main('index');
        expect(html).toContain('id="pro-impact-chart"');
        expect(html.match(/<circle/g)).toHaveLength(2);
        expect(cells(html, '>Kansas</a>')).toEqual(['3', '2', '+7.5', '-1.2', '+4.4']);
        expect(cells(html, '>georgia</a>').slice(-2)).toEqual(['—', '—']);
        for (const s of ['9.1% better', 'Synthetic limit one.', '3 of 3 teams', '/pro/mbb/impact/2305?league=mens&amp;season=2026']) expect(html, s).toContain(s);
    }, 60_000);

    test('the women\'s page says its gain is only suggestive, and its links stay on the women\'s side', async () => {
        const html = await main('index', '?league=womens');
        expect(html).toContain('only suggestive');
        expect(html).toContain('/pro/mbb/impact/2305?league=womens&amp;season=2026');
        expect(html).not.toContain('/pro/mbb/impact/2305?league=mens');
        const team = await main('team', '?league=womens');
        expect(team).toContain('Women&#39;s basketball, 2025-26');
        expect(team.match(/Synthetic Womanin/g)).toHaveLength(3);
        expect(team).not.toMatch(/Synthetic (Mover|Leaver)/); // the men's file
    }, 60_000);

    test('a season under way shows the forecast and no change', async () => {
        const html = await main('index', '?season=2027');
        expect(html).toContain('id="pro-impact-in-progress"');
        expect(html).not.toContain('pro-impact-chart');
        expect(cells(html, '>Kansas</a>')).toEqual(['3', '2', '+7.5', '-1.2']);
        expect(await main('team', '?season=2027')).toContain('after the season ends');
    }, 60_000);

    test('filters and the chart\'s axis stay in each other\'s links; a search that finds nothing says so', async () => {
        expect(await main('index', '?conference=Big+12&view=talent')).toMatch(/conference=Big\+12&amp;view=talent&amp;sort=team/);
        const none = await main('index', '?q=%22%3E%3Cscript%3E');
        expect(none).toContain('id="pro-no-hits"');
        expect(none.split('id="pro-no-hits"')[1].split('</p>')[0]).not.toContain('<script');
        expect(none).toContain('value="&quot;><script>"'); // the quote cannot end the attribute
    }, 60_000);

    test('one team: its totals, and each player taken and lost, largest talent first', async () => {
        const html = await main('team');
        const taken = html.split('id="pro-impact-in-table"')[1].split('</table>')[0], lost = html.split('id="pro-impact-out-table"')[1].split('</table>')[0];
        expect([...taken.matchAll(/Synthetic Mover\w/g)].map((m) => m[0])).toEqual(['Synthetic Moverb', 'Synthetic Movera', 'Synthetic Moverc']);
        expect(lost.match(/Synthetic Leaver/g)).toHaveLength(2);
        expect(taken).not.toContain('Synthetic Leaver');
        expect(taken).toContain('/pro/mbb/impact/2509?league=mens');
        expect(taken).not.toContain('/pro/mbb/impact/99999'); // a school with no row that season has no page
        for (const s of ['+9.0', '3 players', 'from +20.0 the season before']) expect(html, s).toContain(s);
        expect(await main('team', '', '61')).toContain('no rating the season before');
    }, 60_000);

    test('no such team, or no files yet', async () => {
        await expect(respond('team', '', '7')).rejects.toThrow('/404'); // Astro.rewrite, which a container has no route for
        await PRO_BUCKET.put('pro/mbb/impact/index.json', JSON.stringify({ ...index, leagues: {} }));
        expect(await main('index')).toContain('id="pro-impact-unavailable"');
        const away = await respond('team'); // the board says so, and the team is not called missing
        expect([away.status, away.headers.get('location')]).toEqual([302, '/pro/mbb/impact?league=mens']);
    }, 60_000);

    test('a player list that does not add up to the team\'s totals, as mid-publish, is not shown', async () => {
        const file = read<{ moves: unknown[] }>('mens/2026-moves.json');
        await PRO_BUCKET.put('pro/mbb/impact/mens/2026-moves.json', JSON.stringify({ ...file, moves: file.moves.slice(1) }));
        const html = await main('team');
        expect(html).not.toContain('id="pro-impact-in-table"');
        expect(html).toContain('unavailable right now');
    }, 60_000);
});
