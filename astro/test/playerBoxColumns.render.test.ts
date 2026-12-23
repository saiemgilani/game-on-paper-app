import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { allTimePlayerQuery } from '../src/resources/sdv/playerBoards';
import { prepareAllTime } from '../src/routes/allTime';
import { playerMetricsFor, sortableMetrics } from '../src/utils/constants';
import { generateColorRampValue } from '../src/utils/misc';
import { formatPlayerMetric, playerBoardSort, withBoxColumns } from '../src/utils/players';

// ACC-2026-0450 'player-box-columns': the box-score columns on the football player boards. The rows are the Data API's own
// (fixtures/player-box-columns.json): the top 8 by EPA of each table, for the first season, a recent one and college 2013.
const fx = JSON.parse(readFileSync(new URL('./fixtures/player-box-columns.json', import.meta.url)).toString()) as Record<string, any[]>;
const calls = vi.hoisted(() => [] as unknown[][]);
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSummaries: async (...a: unknown[]) => { calls.push(a); return fx[`${a[7]}/${a[1]}/${a[0]}`]; },
}));
beforeEach(() => { calls.length = 0; });

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const FLAG = 'player-box-columns';
const AVERAGE = (metric: string, mean: number) => ({ season: 0, entity: 'player', category: 'passing', metric, level: 'fbs', mean, n: 125 });
async function season(league: string, category: string, year: number, metric = 'TEPA', on = true, averageRows: any[] = [], flags: Record<string, boolean> = {}) {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: year, category, metric, averageRows },
        request: new Request(`https://gameonpaper.com/year/${year}/players/${category}?sort=${metric}`),
        locals: { league, flagOverrides: { [FLAG]: on, 'metric-help': false, 'leaderboards-v2': averageRows.length > 0, ...flags } } as any,
    });
}
async function allTime(league: string, category: string, rows: any[], metric = 'TEPA', on = true) {
    const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
    return container.renderToString(Page, {
        props: { category, metric, rows, stamp: null }, request: new Request(`https://gameonpaper.com/all-time/players/${category}`),
        locals: { league, flagOverrides: { [FLAG]: on, 'metric-help': false } } as any,
    });
}
const text = (s: string) => s.replace(/<[^>]*>/g, '').replace(/(\d),(?=\d{3})/g, '$1').replace(/\s+/g, ' ').trim();
// names match without case: the site writes a meme list's team in lowercase (utils/teamDisplay.ts)
/** The board's header titles and its rows' cells, the phone copy of the sorted column left out. */
function board(html: string) {
    const cells = (row: string, tag: string) => [...row.matchAll(new RegExp(`<${tag}([^>]*)>([\\s\\S]*?)</${tag}>`, 'g'))].filter((m) => !/d-md-none/.test(m[1])).map((m) => text(m[2]));
    const heads = cells(/<thead[\s\S]*?<\/thead>/.exec(html)![0], 'th');
    const body = [...html.matchAll(/<tr(?![^>]*lb-sizer)[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => cells(m[1], 'td')).filter((r) => r.length === heads.length);
    return { heads, col: (title: string, player: string) => body.find((r) => r.some((c) => c.toLowerCase() === player.toLowerCase()))?.[heads.indexOf(title)], column: (title: string) => body.map((r) => r[heads.indexOf(title)]) };
}
const NEW: Record<string, string[]> = {
    passing: ['Cmp', 'Att', 'Cmp %', 'Pass Yds', 'Yards/Att', 'Pass TD', 'Sacks Taken'], rushing: ['Rush TD'], receiving: ['Yards/Catch', 'Rec TD'],
};
const NAME: Record<string, string> = { passing: 'passer_player_name', rushing: 'rusher_player_name', receiving: 'receiver_player_name' };

describe('season boards', () => {
    for (const key of Object.keys(fx)) {
        const [league, category, year] = key.split('/');
        test(`${key}: every row's new cells are its own row's numbers`, async () => {
            const b = board(await season(league, category, Number(year)));
            for (const t of NEW[category]) expect(b.heads).toContain(t);
            for (const p of fx[key]) {
                const at = (t: string) => b.col(t, p[NAME[category]]);
                if (category === 'passing') {
                    expect(at('Cmp')).toBe(String(p.comp));
                    // college `att` leaves interceptions out; the attempts shown are the ones Cmp % divides by
                    const att = league === 'cfb' ? p.att + p.pass_int : p.att;
                    expect(at('Att')).toBe(String(att));
                    expect(at('Cmp %')).toBe(`${(100 * p.comp / att).toFixed(1)}%`);
                    expect(at('Pass Yds')).toBe(String(p.yards));
                    expect(at('Yards/Att')).toBe((p.yards / att).toFixed(2));
                    expect(at('Pass TD')).toBe(String(p.passing_td));
                    expect(at('Sacks Taken')).toBe(key === 'cfb/passing/2013' ? '' : String(p.sacked));
                } else if (category === 'rushing') expect(at('Rush TD')).toBe(String(p.rushing_td));
                else {
                    expect(at('Yards/Catch')).toBe((p.yards / p.comp).toFixed(2));
                    expect(at('Rec TD')).toBe(String(p.passing_td));
                }
            }
        });
        test(`${key}: flag off, none of them`, async () => {
            const { heads } = board(await season(league, category, Number(year), 'TEPA', false));
            for (const t of NEW[category]) expect(heads).not.toContain(t);
        });
    }
    test('college 2013 sacks: blank in the average row too, said in the note, and a sort by them says why the board is empty', async () => {
        const avg = [AVERAGE('sacked', 0.272), AVERAGE('comp', 198)];
        const html = await season('cfb', 'passing', 2013, 'TEPA', true, avg);
        const row = /leaderboard-average"[\s\S]*?<\/tr>/.exec(html)![0];
        expect(text(row)).toContain('198');
        expect(text(row)).not.toMatch(/\b0\b/);
        expect(html).toContain('Sacks were not recorded in the 2013 data');
        expect(await season('cfb', 'passing', 2025, 'TEPA')).not.toContain('Sacks were not recorded');
        expect(await season('cfb', 'passing', 2013, 'sacked')).toContain('No 2013 player has a published Sacks Taken');
    });
    test('the NFL passing board says spikes are not attempts; the college one does not', async () => {
        expect(await season('nfl', 'passing', 2025)).toContain('Spikes are not counted as attempts');
        expect(await season('cfb', 'passing', 2025)).not.toContain('Spikes are not counted');
    });
    test('a count sorts by value, a ranked column by rank, and an address naming a worked-out rate opens the default sort', async () => {
        const order = async (m: string) => { calls.length = 0; await season('cfb', 'passing', 2025, m); return calls[0].slice(3, 5); };
        expect(await order('sacked')).toEqual(['sacked', false]);
        expect(await order('comppct_n')).toEqual(['comppct_n', false]);
        expect(await order('passing_td')).toEqual(['passing_td_rank', true]);
        expect(await order('yards_per_att')).toEqual(['TEPA_rank', true]);
        // the page follows the request: EPA is the menu's choice and the rows are there, as on the default board
        const fallback = await season('cfb', 'passing', 2025, 'yards_per_att');
        expect(fallback).toMatch(/<option value="TEPA" selected/);
        expect(board(fallback).column('EPA')).toEqual(board(await season('cfb', 'passing', 2025, 'TEPA')).column('EPA'));
        expect(board(fallback).column('EPA').length).toBeGreaterThanOrEqual(8);
        // a sort carried over from another category's board
        for (const m of ['sacked', 'yards_per_att', 'yards_per_catch', 'dropbacks']) {
            calls.length = 0;
            await season('nfl', 'rushing', 2025, m);
            expect(calls[0].slice(3, 5), m).toEqual(['TEPA_rank', true]);
        }
        // most sacks first
        const sacks = board(await season('cfb', 'passing', 2025, 'sacked')).column('Sacks Taken').map(Number);
        expect(sacks).toEqual(sacks.toSorted((a, b) => b - a));
        // fewer sacks shade better: the cell takes the color of the producer's percentile, which is lower for more sacks
        const html = await season('cfb', 'passing', 2025, 'TEPA');
        const byRate = fx['cfb/passing/2025'].toSorted((x, y) => x.sacked - y.sacked);
        const [fewest, most] = [byRate[0], byRate.at(-1)];
        expect(fewest.sacked_pct).toBeGreaterThan(most.sacked_pct);
        for (const p of [fewest, most]) {
            const row = html.split('<tr').find((r) => r.includes(p.passer_player_name) && !r.includes('lb-sizer'))!;
            const cell = [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)].filter((c) => text(c[2]) === String(p.sacked)).at(-1)!;
            const color = generateColorRampValue(p.sacked_pct, 100);
            if (color) expect(cell[1]).toContain(color); else expect(cell[1]).not.toMatch(/ramp|bg-/);
        }
    });
});

describe('all-time boards', () => {
    test('the columns join, and a 2013 passer has no sacks', async () => {
        const rows = [...fx['cfb/passing/2013'], ...fx['cfb/passing/2025']];
        const html = await allTime('cfb', 'passing', rows);
        const b = board(html);
        for (const p of rows) expect(b.col('Sacks Taken', p.passer_player_name)).toBe(p.season === 2013 ? '' : String(p.sacked));
        expect(html).toContain('Sacks were not recorded in the 2013 data');
        expect(await allTime('cfb', 'passing', fx['cfb/passing/2025'])).not.toContain('Sacks were not recorded');
        expect(await allTime('nfl', 'passing', fx['nfl/passing/2025'])).not.toContain('Sacks were not recorded');
        expect(board(await allTime('cfb', 'passing', rows, 'TEPA', false)).heads).not.toContain('Cmp');
    });
    test('the sort is offered only with the flag, never for a worked-out rate; Cmp % keeps the sample floor', () => {
        const metric = (sort: string, on: boolean) => (prepareAllTime({ params: { category: 'passing' }, url: new URL(`https://x.y/?sort=${sort}`), locals: { flagOverrides: { [FLAG]: on } } } as any, 'cfb') as any).metric;
        expect(metric('comppct', true)).toBe('comppct');
        expect(metric('comppct', false)).toBe('TEPA');
        expect(metric('yards_per_att', true)).toBe('TEPA');
        expect(Object.fromEntries(allTimePlayerQuery('passing', 'comppct'))).toMatchObject({ order: '-comppct', comppct_rank__gte: '1', dropbacks__gte: '150' });
        expect(Object.fromEntries(allTimePlayerQuery('passing', 'sacked'))).toMatchObject({ order: '-sacked', TEPA_rank__gte: '1' });
        expect(allTimePlayerQuery('passing', 'passing_td').get('dropbacks__gte')).toBeNull();
    });
});

test('the rendered sort menus offer the new columns with the flag, never without it, and never a worked-out rate', async () => {
    const option = (html: string, key: string) => new RegExp(`<option value="${key}"`).test(html);
    for (const on of [true, false]) {
        for (const html of [await season('cfb', 'passing', 2025, 'TEPA', on), await allTime('cfb', 'passing', fx['cfb/passing/2025'], 'TEPA', on)]) {
            expect(option(html, 'TEPA')).toBe(true);
            for (const k of ['comp', 'comppct_n', 'comppct', 'yards', 'passing_td', 'sacked']) expect(option(html, k), `${k} ${on}`).toBe(on);
            expect(html).not.toContain('value="yards_per_att"');
        }
    }
});

test('the route reads the rows the page shows: the same sort, with the flag on and off', async () => {
    const { preparePlayerRowsRead } = await import('../src/routes/leaderboards');
    for (const on of [true, false]) for (const m of ['passing_td', 'sacked', 'yards_per_att', 'EPAplay', 'dropbacks']) {
        calls.length = 0;
        const flags = { [FLAG]: on, 'leaderboard-conference-filter': false, 'leaderboard-consistency': false };
        await preparePlayerRowsRead({ url: new URL('https://x.y/'), locals: { league: 'cfb', flagOverrides: flags } } as any, 'cfb', 2025, 'passing', m);
        const route = calls[0].slice(3, 5);
        calls.length = 0;
        await season('cfb', 'passing', 2025, m, on, [], flags);
        expect(calls[0].slice(3, 5), `${m} ${on}`).toEqual(route);
        if (on) expect(route, m).toEqual({ passing_td: ['passing_td_rank', true], sacked: ['sacked', false], yards_per_att: ['TEPA_rank', true], EPAplay: ['EPAplay_rank', true], dropbacks: ['dropbacks', false] }[m]);
    }
});

test('the consistency sorts stay sorts with both flags on', async () => {
    const order = async (m: string) => { calls.length = 0; await season('cfb', 'passing', 2025, m, true, [], { 'leaderboard-consistency': true }); return calls[0].slice(3, 5); };
    expect(await order('boom_rate')).toEqual(['boom_rate_rank', true]);
    expect(await order('EPAplay_sd')).toEqual(['EPAplay_sd', false]);
});

test('the rows All Players adds under the divider: worked-out rates filled, 2013 sacks blank', async () => {
    const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
    const [ranked, unranked] = fx['cfb/passing/2013'];
    const html = await container.renderToString(Table, {
        props: { box: true, season: 2013, category: 'passing', metric: 'TEPA', rows: [ranked], v2: { averages: new Map(), partial: [{ ...unranked, sacked: 0 }], partialNote: 'n', boardRows: 150 } } as any,
        locals: { league: 'cfb', flagOverrides: { [FLAG]: true } } as any,
    });
    const heads = board(html).heads;
    const cells = [...html.split('<tr class="leaderboard-partial"')[1].split('</tr>')[0].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)].filter((c) => !/d-md-none/.test(c[1])).map((c) => text(c[2]));
    expect(cells).toHaveLength(heads.length);
    expect(cells[heads.indexOf('Yards/Att')]).toBe((unranked.yards / unranked.comppct_n).toFixed(2));
    expect(cells[heads.indexOf('Sacks Taken')]).toBe('');
});

test('withBoxColumns: no catch is a blank rate, never 0 or infinity, and a real 0 stays 0', () => {
    const [none, zero] = withBoxColumns([{ season: 2020, comp: 0, yards: 0, passing_td: 0 }, { season: 2020, comp: 4, yards: 0, passing_td: null }], 'receiving', 'cfb') as any[];
    expect(formatPlayerMetric('receiving', 'yards_per_catch', none.yards_per_catch, '')).toBe('');
    expect(formatPlayerMetric('receiving', 'passing_td', none.passing_td, '')).toBe('0');
    expect(formatPlayerMetric('receiving', 'yards_per_catch', zero.yards_per_catch, '')).toBe('0.00');
    expect(formatPlayerMetric('receiving', 'passing_td', zero.passing_td, '')).toBe('');
});

test('the menus offer every new column but the worked-out rates', () => {
    for (const [c, titles] of Object.entries(NEW)) {
        const offered = Object.values(sortableMetrics(playerMetricsFor(c, false, true))).map((m) => m.title);
        expect(titles.filter((t) => !offered.includes(t))).toEqual(titles.filter((t) => /Yards\//.test(t)));
        expect(playerBoardSort(c, Object.keys(playerMetricsFor(c, false, true))[0], false, true)).toEqual(playerBoardSort(c, Object.keys(playerMetricsFor(c))[0]));
    }
});
