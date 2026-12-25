// The college conference board ('bball-conferences', ACC-2026-0506) on the real 2025-26 men's season: every team's rating, its
// conference and the 3,373 conference games (fixtures/README.md: conferences-mbb-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/conferences-mbb-2026.json.gz', import.meta.url))).toString());
const GAMES = FIX.schedule.map(([, home_id, away_id, home_score, away_score, status_type_completed]: any[]) => ({ home_id, away_id, home_score, away_score, status_type_completed }));
const sdv = vi.hoisted(() => ({ rows: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.rows(...a), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { conferenceBoard, standings } from '../src/utils/conferenceStrength';
import { navMenu, BASKETBALL_NAV } from '../src/basketball/config';
import { bballOnly } from './helpers/flags';

const BOARD = conferenceBoard(FIX.team_strength, FIX.team_group_seasons, FIX.group_seasons, GAMES);
const conf = (id: string) => BOARD.find((c) => c.id === id)!;

describe('conferenceBoard', () => {
    test('every rated team is in exactly one conference, and the board is the averages, strongest first', () => {
        expect(BOARD).toHaveLength(31);
        expect(BOARD.flatMap((c) => c.teams)).toHaveLength(365);
        for (const c of BOARD) {
            expect(c.average).toBeCloseTo(c.teams.reduce((s, t) => s + t.net, 0) / c.teams.length, 10);
            expect(c.top).toBeGreaterThan(c.average);
            expect(c.bottom).toBeLessThan(c.average);
        }
        expect(BOARD.map((c) => c.rank)).toEqual(BOARD.map((_, i) => i + 1));
        expect(BOARD.reduce((n, c) => n + c.top50, 0)).toBe(50);
        // the 2025-26 season's five power conferences lead it
        expect(BOARD.slice(0, 5).map((c) => c.name).sort()).toEqual(['ACC', 'Big 12', 'Big East', 'Big Ten', 'SEC']);
    });
    test("conference games balance: as many wins as losses, and the margins cancel; a canceled 0-0 game is no game", () => {
        for (const c of BOARD) {
            expect(c.teams.reduce((n, t) => n + t.confWins - t.confLosses, 0), c.name).toBe(0);
            expect(c.teams.reduce((n, t) => n + (t.confMargin ?? 0) * (t.confWins + t.confLosses), 0), c.name).toBeCloseTo(0, 6);
        }
        expect(BOARD.reduce((n, c) => n + c.teams.reduce((k, t) => k + t.confWins, 0), 0)).toBe(GAMES.filter((g: any) => g.status_type_completed).length);
        // the Big Ten plays 20
        expect(conf('mbb:big-ten').teams.every((t) => t.confWins + t.confLosses === 20)).toBe(true);
    });
    test('standings go by conference record, then conference margin', () => {
        const big = standings(conf('mbb:big-ten'));
        let ties = 0;
        for (let i = 1; i < big.length; i++) {
            expect(big[i - 1].confWins).toBeGreaterThanOrEqual(big[i].confWins);
            if (big[i - 1].confWins === big[i].confWins) { ties++; expect(big[i - 1].confMargin!).toBeGreaterThan(big[i].confMargin!); }
        }
        expect(ties).toBeGreaterThan(3);
        expect(big[0]).toMatchObject({ id: 130, confWins: 19, confLosses: 1 }); // Michigan won the league
        // by rating the three 15-5 teams would read Illinois, Michigan State, Nebraska
        expect(big.filter((t) => t.confWins === 15).map((t) => t.id)).toEqual([356, 158, 127]);
    });
    test('before any conference game: dashes, not zeros', () => {
        const early = conferenceBoard(FIX.team_strength, FIX.team_group_seasons, FIX.group_seasons, []);
        expect(early[0].teams[0].confMargin).toBeNull();
        expect(standings(early[0]).map((t) => t.id)).toEqual(early[0].teams.map((t) => t.id));
    });
});

describe('/mbb/conferences', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        sdv.rows.mockReset(); sdv.from.mockReset();
        sdv.rows.mockImplementation(async (_l: string, table: string) => FIX[table]);
        sdv.from.mockResolvedValue(GAMES);
    });
    const page = async (query = '', on = true) => {
        const { default: Page } = await import('../src/pages/mbb/conferences.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/mbb/conferences${query}`), locals: { preview: true, flagOverrides: bballOnly(...(on ? ['bball-conferences'] : [])) } as any });
    };
    test('the board: a row and a dot for every team; the conference reads leave the tournament out', async () => {
        const html = await (await page('?season=2026')).text();
        expect(html.match(/data-conference="/g)).toHaveLength(31);
        expect(html.match(/rounded-circle p-1 bg-secondary/g)).toHaveLength(365);
        expect(html).not.toContain('id="conference-standings"');
        // what a dot is, and the team at each end of the scale: the leftmost and the rightmost dot
        expect(html).toContain('Each dot is a team at its adjusted net rating');
        const at = (left: string) => html.match(new RegExp(`style="left: ${left}%" title="([^"]+)"`))![1];
        // each end's text as read: the short name below lg, the full one from lg
        const ends = [...html.split('id="conference-dot-ends"')[1].split('</div>')[0]
            .matchAll(/<span class="text-nowrap"[^>]*><span class="d-lg-none"[^>]*>([^<]+)<\/span><span class="d-none d-lg-inline"[^>]*>([^<]+)<\/span>([^<]+)<\/span>/g)];
        expect(ends.map((m) => m[2] + m[3])).toEqual([at('0'), at('100')]);
        expect(ends.map((m) => m[1])).toEqual(['MVSU', 'MICH']);
        expect(ends[1][3]).toMatch(/^: \+\d/);
        expect(sdv.from.mock.calls[0][2]).toMatchObject({ season: '2026', conference_competition: 'true', type_abbreviation: 'STD' });
    });
    test('?conference= adds its standings; one the season lacks is the board alone', async () => {
        const html = await (await page('?season=2026&conference=mbb:big-ten')).text();
        const rows = html.split('id="conference-standings"')[1].split('</section>')[0];
        expect(rows.match(/data-team="/g)).toHaveLength(18);
        expect(rows.split('data-team="130"')[1].split('</tr>')[0]).toMatch(/^[^]*?<td[^>]*>19-1<\/td>\s*<td[^>]*>\+15\.1<\/td>\s*<td[^>]*>37-3<\/td>/);
        expect(await (await page('?season=2026&conference=nope')).text()).not.toContain('id="conference-standings"');
    });
    test('a failed read is the 503; the menu links the page only for college with the flag on', async () => {
        sdv.from.mockRejectedValue(new Error('503'));
        expect((await page('?season=2026')).status).toBe(503);
        const links = (lg: 'nba' | 'mbb', on: boolean) => navMenu(lg, BASKETBALL_NAV.season, (f) => on && f === 'bball-conferences', false).flatMap((s) => s.items.map((i) => i.path));
        expect([links('mbb', true), links('mbb', false), links('nba', true)]).toEqual([['/conferences'], [], []]);
    });
});
