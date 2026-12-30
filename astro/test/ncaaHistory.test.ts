// NCAA tournament history ('bball-ncaa-history', ACC-2026-0536) on real tournaments: the men's 1985, 2021 and 2026 brackets, the women's
// 1984 (32 teams), 1987 (40) and 2026, and every title game (fixtures/README.md: ncaa-tournament-games.json.gz).
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/ncaa-tournament-games.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', () => ({ retrieveRowsFrom: sdv.from, retrieveRows: async () => { throw new Error('unexpected read'); } }));

import { prepareNcaaHistory } from '../src/routes/basketball/ncaaHistory';
import { ncaaBracket, overtimeLabel, type NcaaGameRow } from '../src/utils/ncaaTournament';
import { bballOnly } from './helpers/flags';

type L = 'mbb' | 'wbb';
const rows = (league: L, season: number): NcaaGameRow[] => FIX[league].filter((r: NcaaGameRow) => r.season === season);

describe('the bracket', () => {
    const KEYS: [L, number, number, number][] = [['mbb', 1985, 63, 8], ['mbb', 2021, 63, 8], ['mbb', 2026, 63, 8], ['wbb', 1984, 31, 4], ['wbb', 1987, 39, 8], ['wbb', 2026, 63, 8]];
    test.each(KEYS)('%s %i: every game has its own place, and a winner is in the game its place feeds', (league, season, games, places) => {
        const b = ncaaBracket(rows(league, season));
        expect(b.regions).toHaveLength(4);
        expect(b.regions.map((r) => r.places)).toEqual([places, places, places, places]);
        const all = [...b.regions.flatMap((r) => r.rounds), ...b.finals].flatMap((r) => r.games);
        expect(all).toHaveLength(games);
        const winner = (g: { sides: { id: number; won: boolean }[] }) => g.sides.find((s) => s.won)!.id;
        const feeds = (from: { slot: number; sides: any }[], to: { slot: number; sides: any }[]) => {
            for (const g of from) {
                const next = to.find((n) => n.slot === Math.ceil(g.slot / 2))!;
                expect(next.sides[(g.slot - 1) % 2].id).toBe(winner(g)); // the upper game's winner is the upper team
            }
        };
        for (const r of b.regions) {
            r.rounds.forEach((round, i) => {
                expect(new Set(round.games.map((g) => g.slot)).size).toBe(round.games.length);
                expect(Math.max(...round.games.map((g) => g.slot))).toBeLessThanOrEqual(places / 2 ** i);
                if (i > 0) feeds(r.rounds[i - 1].games, round.games);
            });
        }
        b.regions.forEach((r, i) => expect(b.finals[0].games[Math.floor(i / 2)].sides[i % 2].id).toBe(winner(r.rounds.at(-1)!.games[0])));
        feeds(b.finals[0].games, b.finals[1].games);
    });
    test('a 40-team field leaves the top seeds out of the first round', () => {
        const [first, second] = ncaaBracket(rows('wbb', 1987)).regions[0].rounds;
        expect(first.games.map((g) => g.slot)).toEqual([2, 7]);
        expect(second.games.map((g) => g.sides.map((s) => s.seed))).toEqual([[1, 9], [5, 4], [6, 3], [7, 2]]);
    });
    test('overtime reads as the box score has it', () => expect([0, 1, 2].map(overtimeLabel)).toEqual([null, 'OT', '2OT']));
});

describe("the page, 'bball-ncaa-history'", () => {
    let container: AstroContainer;
    let down = false;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        down = false;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sdv.from.mockReset().mockImplementation(async (source: { schema: L }, table: string, q: Record<string, string>) => {
            if (table !== 'ncaa_tournament_games') return [];
            if (down) throw new Error('down');
            const kept = (FIX[source.schema] as NcaaGameRow[]).filter((r) => (!q.season || String(r.season) === q.season) && (!q.teams_left || String(r.teams_left) === q.teams_left));
            return q.order === '-season' ? [...kept].sort((a, b) => b.season - a.season) : kept;
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const flags = (...f: string[]) => ({ preview: true, flagOverrides: bballOnly('bball-series', ...f) });
    const get = async (league: L, path: string, locals: Record<string, unknown> = flags('bball-ncaa-history')) => {
        const { default: Page } = await import(/* @vite-ignore */ `../src/pages/${league}/tournaments/${path.startsWith('/ncaa') ? 'ncaa' : 'index'}.astro`);
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/tournaments${path}`), locals: locals as unknown as App.Locals });
        return { status: res.status, html: await res.text() };
    };
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

    test('off: the site 404 with no read, and the Tournaments page has no link', async () => {
        const astro: any = { locals: { preview: false }, url: new URL('https://gameonpaper.com/mbb/tournaments/ncaa'), response: { headers: new Headers() }, cache: { set: vi.fn() } };
        expect(await prepareNcaaHistory(astro, 'mbb')).toEqual({ notFound: true });
        expect(sdv.from).not.toHaveBeenCalled();
        expect((await get('mbb', '?season=2026', flags())).html).not.toContain('/tournaments/ncaa');
        expect((await get('mbb', '?season=2026')).html).toContain('href="/mbb/tournaments/ncaa?season=2026"');
    });
    test('the bare page is the newest tournament, and a season keeps its own link', async () => {
        const { html, status } = await get('mbb', '/ncaa');
        expect(status).toBe(200);
        expect(html.match(/data-ncaa-game="/g)).toHaveLength(63);
        expect(html.match(/href="\/mbb\/game\/\d+"/g)).toHaveLength(63);
        expect(text(html)).toContain('No. 1 seed Michigan won the title, 69-63 over UConn.');
        expect(html).toMatch(/<link rel="canonical" href="[^"]*\/mbb\/tournaments\/ncaa"/);
        expect(html.split('</head>')[0]).not.toContain('Michigan');
        expect(html.match(/data-final="/g)).toHaveLength(41);
    });
    test("an admin's request-only flags stay on the links between the pages", async () => {
        const q = '&admin_view=preview&flags=bball-ncaa-history%3Aon', kept = /admin_view=preview&#38;flags=bball-ncaa-history%3Aon|admin_view=preview&(amp;)?flags=bball-ncaa-history%3Aon/;
        const link = (html: string, start: string) => html.match(new RegExp(`href="(${start}[^"]*)"`))![1];
        expect(link((await get('mbb', `?season=2026${q}`)).html, '/mbb/tournaments/ncaa')).toMatch(kept);
        const { html } = await get('mbb', `/ncaa?season=2026${q}`);
        for (const start of ['/mbb/tournaments/ncaa\\?season=1985', '/mbb/tournaments\\?season=2026', '/mbb/game/', '/mbb/team/']) expect(link(html, start), start).toMatch(kept);
    });
    test('1985: seeds and scores, with no game page to link and no overtime where there was none', async () => {
        const { html } = await get('mbb', '/ncaa?season=1985');
        expect(text(html)).toContain('No. 8 seed Villanova won the title, 66-64 over Georgetown.');
        expect(html).not.toMatch(/href="\/mbb\/game\//);
        expect(text(html.split('data-ncaa-game="2-1"')[1].split('</li>')[0])).toMatch(/1 Georgetown 64 8 Villanova won 66$/);
    });
    test('2021: the game that was not played says so', async () => {
        const { html } = await get('mbb', '/ncaa?season=2021');
        expect(html.match(/No contest/g)).toHaveLength(1);
        expect(html.match(/href="\/mbb\/game\/\d+"/g)).toHaveLength(62);
    });
    test('2020 was canceled, and a season with no tournament shows the newest', async () => {
        expect(text((await get('wbb', '/ncaa?season=2020')).html)).toContain('The 2020 tournament was canceled.');
        expect((await get('wbb', '/ncaa?season=1975')).html).toContain("2026 Women's NCAA Tournament");
        expect((await get('wbb', '/ncaa?season=1984')).html).toContain("1984 Women's NCAA Tournament");
    });
    test('a failed read is the 503', async () => {
        down = true;
        expect((await get('mbb', '/ncaa')).status).toBe(503);
    });
});
