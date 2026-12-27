// Every team before its season ('bball-preseason', ACC-2026-0316) on the real 2025-26 men's season: the whole outlook table and the season's
// final ratings (fixtures/README.md: preseason-mbb-2026.json.gz, conferences-mbb-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const read = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const OUTLOOK = read('preseason-mbb-2026.json.gz'), STRENGTH = read('conferences-mbb-2026.json.gz').team_strength;
const sdv = vi.hoisted(() => ({ rows: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.rows(...a), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { OUTLOOK_COLUMNS, PRESEASON_SORTS, preseasonBoard, sortPreseason } from '../src/utils/preseasonBoard';
import { bballOnly } from './helpers/flags';
import { withoutRoot } from './helpers/astroRoot';

const BOARD = preseasonBoard(OUTLOOK, STRENGTH);
const team = (id: number) => BOARD.find((l) => l.id === id)!;
const MICHIGAN = 130, DUKE = 150;

describe('preseasonBoard', () => {
    test('reads exactly the columns the table has', () => {
        expect(OUTLOOK_COLUMNS.split(',').sort()).toEqual(Object.keys(OUTLOOK[0]).sort());
    });
    test('every team has a place then and now, and the moves cancel out', () => {
        expect(BOARD).toHaveLength(365);
        for (const l of BOARD) {
            const row = OUTLOOK.find((r: any) => r.team_id === l.id), now = STRENGTH.find((s: any) => String(s.team_id) === String(l.id));
            expect(l.moved, String(l.id)).toBe(row.rating_rank - now.adj_net_rtg_rank);
            expect(l.lo).toBeLessThan(l.rating);
            expect(l.hi).toBeGreaterThan(l.rating);
            expect(l.winsLo).toBeLessThanOrEqual(l.winsHi);
        }
        expect(Math.abs(BOARD.reduce((n, l) => n + l.moved!, 0))).toBeLessThan(5);
    });
    test("Duke lost Cooper Flagg to no college team; a transfer in names the team left", () => {
        expect(team(DUKE).top.lost).toMatchObject({ name: 'Cooper Flagg', team: null });
        expect(team(MICHIGAN).top.in!.team).toBeTruthy();
        expect(BOARD.every((l) => l.top.back === null || l.top.back.team === null)).toBe(true);
    });
    test('each order is right, and a team without the number goes last', () => {
        const value = { rank: (l: any) => -l.rank, wins: (l: any) => l.wins, back: (l: any) => l.back, now: (l: any) => (l.now ? -l.now.rank : null), moved: (l: any) => l.moved };
        for (const key of PRESEASON_SORTS) {
            const values = sortPreseason(BOARD, key).map(value[key]), known = values.filter((v) => v !== null) as number[];
            expect(known, key).toEqual([...known].sort((a, b) => b - a));
            expect(values.slice(known.length).every((v) => v === null), key).toBe(true);
        }
        const early = preseasonBoard(OUTLOOK, []);
        expect(early.every((l) => l.now === null && l.moved === null)).toBe(true);
        expect(sortPreseason(early, 'now').map((l) => l.rank)).toEqual(sortPreseason(early, 'rank').map((l) => l.rank));
    });
});

describe('/<mbb|wbb>/teams/preseason', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        sdv.rows.mockReset(); sdv.from.mockReset();
        sdv.rows.mockResolvedValue(STRENGTH);
        sdv.from.mockResolvedValue(OUTLOOK);
    });
    const page = async (query = '', on = true) => {
        const { default: Page } = await import('../src/pages/mbb/teams/preseason.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/mbb/teams/preseason${query}`), locals: { preview: true, flagOverrides: bballOnly(...(on ? ['bball-preseason'] : [])) } as any });
    };
    const ids = (html: string) => [...html.matchAll(/data-team="(\d+)"/g)].map((m) => Number(m[1]));

    test('a row a team in the asked order, no broken number, and it says the rating does not know the roster', async () => {
        const html = await (await page('?season=2026')).text();
        expect(ids(html)).toEqual(sortPreseason(BOARD, 'rank').map((l) => l.id));
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined|Infinity/);
        expect(html).toContain('It does not know who transferred, signed or left');
        const duke = html.split(`data-team="${DUKE}"`)[1].split('</tr>')[0];
        expect(duke).toContain('Cooper Flagg');
        expect(duke).toContain('24%');
        expect(sdv.from.mock.calls[0].slice(0, 3)).toMatchObject([{ schema: 'mbb' }, 'preseason_outlook', { season: '2026', select: OUTLOOK_COLUMNS }]);
        expect(ids(await (await page('?season=2026&sort=moved')).text())).toEqual(sortPreseason(BOARD, 'moved').map((l) => l.id));
    });
    test('?conference= keeps its teams on the same scale; an unknown one shows every team', async () => {
        const conference = team(DUKE).conferenceId!, html = await (await page(`?season=2026&conference=${conference}`)).text();
        const members = BOARD.filter((l) => l.conferenceId === conference);
        expect(ids(html).sort()).toEqual(members.map((l) => l.id).sort());
        const strip = (h: string) => h.split(`data-team="${DUKE}"`)[1].match(/<circle cx="([\d.]+)"/)![1];
        expect(strip(html)).toBe(strip(await (await page('?season=2026')).text()));
        expect(ids(await (await page('?season=2026&conference=nope')).text())).toHaveLength(365);
    });
    test('the bare page is the newest season with an outlook; an asked season is never swapped', async () => {
        sdv.from.mockImplementation(async (_s: unknown, _t: string, q: { season: string }) => (q.season === '2026' ? OUTLOOK : []));
        const bare = await (await page()).text();
        expect(ids(bare)).toHaveLength(365);
        expect(bare).toMatch(/<h1[^>]*>Preseason Outlook, 2025-26</);
        expect(bare).toMatch(/<link rel="canonical" href="[^"]*\/mbb\/teams\/preseason\?season=2026"/);
        expect(sdv.from.mock.calls.map((c) => c[2].season)).toEqual(['2027', '2026']);
        expect(bare).toContain('<option value="/mbb/teams/preseason?season=2027"');
        expect(await (await page('?season=2027')).text()).toContain('id="preseason-empty"');
        for (const c of sdv.from.mock.calls) expect(c[5]).toBeGreaterThan(0); // a stalled read ends as the 503
        for (const c of sdv.rows.mock.calls) expect(c[6]).toBeGreaterThan(0);
    });
    test('before the first game: the roster columns are dashes and the page says why; once it starts, nothing is said', async () => {
        const waiting = OUTLOOK.map((r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, /^(back_min_pct|n_|top_)/.test(k) ? null : v])));
        sdv.from.mockResolvedValue(waiting); sdv.rows.mockResolvedValue([]);
        const html = await (await page('?season=2026')).text();
        expect(ids(html)).toHaveLength(365);
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined|Infinity/);
        expect(html).toContain('Those players fill in once the season starts');
        expect(html).not.toMatch(/Cooper Flagg|as played|Top players are/);
        sdv.from.mockResolvedValue(OUTLOOK);
        const started = await (await page('?season=2026')).text();
        expect(started).not.toContain('id="preseason-early"');
        expect(started).toContain('The record is the regular season on the schedule as played, without conference tournaments. Top players are');
    });
    test('before the season has ratings: dashes for today; no rows: says so; a failed read is the 503; off is the 404', async () => {
        sdv.rows.mockResolvedValue([]);
        const early = await (await page('?season=2026')).text();
        expect(ids(early)).toHaveLength(365);
        expect(withoutRoot(early)).not.toMatch(/NaN|undefined|Infinity/);
        sdv.from.mockResolvedValue([]);
        const none = await (await page('?season=2026')).text();
        expect(none).toContain('id="preseason-empty"');
        expect(withoutRoot(none)).not.toMatch(/NaN|undefined|Infinity/);
        sdv.from.mockRejectedValue(new Error('404'));
        expect((await page('?season=2026')).status).toBe(503);
        sdv.from.mockClear();
        const off = await page('?season=2026', false).catch(() => null);
        expect(sdv.from).not.toHaveBeenCalled();
        expect(off === null || off.status !== 200 || !(await off.text()).includes('id="preseason"')).toBe(true);
    });
});
