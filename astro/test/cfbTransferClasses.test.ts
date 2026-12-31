// How a season's transfers turned out (/transfers, 'cfb-transfer-classes'), on real rows of the published 2025
// class of 12 teams (test/fixtures/README.md, cfb-transfer-classes.json.gz), held to a second calculation in Python (`oracle`).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreePart } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-transfer-classes.json.gz', import.meta.url))).toString()) as Record<string, any>;
type Team = { in: number; back: number; usage_players?: number; passing?: number; usage_tackles?: number };
const oracle = raw.oracle as { players: number; used: number; next: [number, number, number]; roles: Record<string, [number, number, number, number]>; teams: Record<string, Team> };
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, p.rows.map((r: unknown[]) => Object.fromEntries(p.columns.map((c: string, i: number) => [c, r[i]])))]));

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        const at = `${table}:${query.season}`;
        if (feed.fail.includes(at)) throw new Error('down');
        return feed.empty.includes(at) ? [] : (DATA[table] ?? []).filter((r) => String(r.season) === query.season);
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { backShare, classSort, classSorts, sortClasses, transferClasses } = await import('../src/utils/transferClasses');
const { prepareTransferClasses } = await import('../src/routes/programBoards');
const { default: Page } = await import('../src/components/teamtools/TransferClasses.astro');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string) {
    const cache: Row[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (props: unknown, path: string) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);

describe('the class', () => {
    test('agrees with the second calculation: totals, next season, roles and every team', async () => {
        const { board } = await prepareTransferClasses(request('/transfers?season=2025').astro);
        expect(board).toMatchObject({ players: oracle.players, used: oracle.used, fbs: 12, next: { back: oracle.next[0], moved: oracle.next[1], gone: oracle.next[2] } });
        const role = (k: string) => { const [kept, of, stayedKept, stayedOf] = oracle.roles[k]; return { moved: { kept, of }, stayed: { kept: stayedKept, of: stayedOf } }; };
        expect(board!.roles).toMatchObject([role('passing'), role('usage_players'), role('usage_tackles')]);
        expect(board!.teams).toHaveLength(Object.keys(oracle.teams).length);
        for (const t of board!.teams) {
            const o = oracle.teams[t.id];
            expect([t.players, t.back]).toEqual([o.in, o.back]);
            expect(t.touches).toBeCloseTo(o.usage_players!, 5);
            expect(t.dropbacks).toBeCloseTo(o.passing!, 5);
            expect(t.tackles).toBeCloseTo(o.usage_tackles!, 5);
        }
    });
    test('reads every division on both sides of the season, and the next one only once it has rosters', async () => {
        await prepareTransferClasses(request('/transfers?season=2025').astro);
        const rosters = () => feed.calls.filter((c) => c.table === 'rosters').map((c) => [c.query.season, c.query.division]).sort();
        expect(rosters()).toEqual([['2024', undefined], ['2025', 'fbs'], ['2026', undefined]]);
        feed.calls = [];
        await prepareTransferClasses(request('/transfers').astro).catch(() => null);
        expect(rosters()).toEqual([['2025', undefined], ['2026', 'fbs']]);
    });
    test('an all-star team is no transfer, a player on two rosters is judged by each, a team row is no player', () => {
        const none = { touches: [], dropbacks: [], tackles: [] };
        const on = (...rows: [number, number][]) => rows.map(([athlete_id, team_id]) => ({ athlete_id: String(athlete_id), team_id }));
        const c = transferClasses(2025, [{ team_id: 1, name: 'One' }, { team_id: 2, name: 'Two' }],
            { before: on([10, 1], [11, 3144], [12, 9], [13, 1]), now: on([10, 1], [10, 2], [11, 1], [12, 1], [13, 3144]), next: on([12, 9]) },
            { before: none, now: { ...none, touches: [{ player: -1, team: 1, value: 50 }, { player: 10, team: 1, value: 30 }, { player: 12, team: 1, value: 10 }] } })!;
        expect(c.players).toBe(2);
        expect(c.next).toEqual({ back: 0, moved: 1, gone: 1 });
        expect(c.teams.map((t) => [t.id, t.players, t.used, t.touches])).toEqual([[1, 1, 1, 0.25], [2, 1, 0, null]]);
    });
    test('sorting: a team without the share goes last, an unknown sort is the first', () => {
        const team = (id: number, touches: number | null, players = 4, back = 1) => ({ id, name: String(id), players, used: 1, touches, dropbacks: null, tackles: null, back });
        expect(sortClasses([team(1, null), team(2, 0), team(3, 0.5)], 'touches').map((t) => t.id)).toEqual([3, 2, 1]);
        expect(sortClasses([team(1, 0, 10, 5), team(2, 0, 2, 2)], 'back').map((t) => t.id)).toEqual([2, 1]);
        expect(backShare(team(1, 0, 10, 5))).toBe(0.5);
        expect(classSorts(2022, true)).toEqual(['players', 'touches', 'dropbacks', 'back']);
        expect(classSorts(2026, false)).toEqual(['players', 'touches', 'dropbacks', 'tackles']);
        expect(classSort('tackles', classSorts(2022, true))).toBe('players');
    });
});

describe('the page', () => {
    test('season changes retain available comparisons and headers link to that season', async () => {
        for (const sort of ['touches', 'tackles', 'back']) {
            const path = '/transfers?season=2025&sort=' + sort;
            const page = await html(await prepareTransferClasses(request(path).astro), path);
            const picker = page.split('id="transfers-season"')[1].split('</select>')[0].replaceAll('&amp;', '&');
            expect(picker).toContain('season=2024&sort=' + sort);
            if (sort === 'tackles') expect(picker).not.toContain('season=2022&sort=tackles');
            if (sort === 'back') expect(picker).not.toContain('/transfers?sort=back');
            expect(page.match(/aria-sort="descending"/g)).toHaveLength(1);
            expect(page).toContain('sort=touches#transfers-teams');
            expect(page).toContain('scope="row"');
        }
    });
    test('names teams and no player, says what a share leaves out, and is held', async () => {
        const { astro, cache } = request('/transfers?season=2025&sort=touches');
        const page = await html(await prepareTransferClasses(astro), '/transfers?season=2025&sort=touches');
        expect(page.match(/<tr data-team=/g)).toHaveLength(12);
        const text = shown(page);
        expect(text).toContain('71% 5 of 7');
        expect(text).toContain('Linemen and specialists count as transfers');
        expect(text).toContain('Came Back in 2026');
        // the share and its count keep their space
        expect(text).not.toMatch(/%\d/);
        expect(text).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
        expect(page.slice(page.indexOf('data-flag="cfb-transfer-classes"'), page.lastIndexOf('</table>'))).not.toContain('/players/');
        expect(page).toMatch(/<option value="\/transfers\?season=2025&(amp;|#38;)?sort=touches" selected/);
        expect(held(cache)).toBe(true);
    });
    test.each([['fail', 'rosters:2024', 'unavailable'], ['fail', 'usage_tackles:2025', 'unavailable'], ['empty', 'rosters:2026', 'unavailable'], ['empty', 'team_summaries:2025', 'empty']] as const)('%s %s is %s and not held', async (how, table, notice) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed[how] = [table];
        const { astro, cache } = request('/transfers?season=2025');
        const page = await html(await prepareTransferClasses(astro), '/transfers');
        expect(page).toContain(`id="transfers-${notice}"`);
        if (notice === 'unavailable') expect(page).toContain('href="/transfers?season=2025">Retry the 2025 transfer board');
        expect(held(cache)).toBe(false);
        expect(shown(page)).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
    });
});

test('once Plus opened, a reader without it gets the totals and five teams', async () => {
    const r = request('/transfers?season=2025&sort=tackles');
    r.astro.locals = { ...PLUS_OPEN };
    const h = await html(await prepareTransferClasses(r.astro), '/transfers?season=2025&sort=tackles');
    const whole = await html(await prepareTransferClasses(request('/transfers?season=2025').astro), '/transfers?season=2025');
    checkFreePart(h, whole, 'classes-plus', 'transfers-teams');
    expect(held(r.cache)).toBe(true);
});
