// Teams Tonight ('bball-team-tonight', ACC-2026-0515) on the real NBA ratings of December 23, 2026 and the injury list of December 24
// (fixtures/README.md: teams-tonight.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/teams-tonight.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ update: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/currentImpact', async (orig) => ({ ...(await orig<typeof import('../src/resources/currentImpact')>()), retrieveImpactUpdate: (...a: unknown[]) => sdv.update(...a) }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { teamRating, teamsTonight } from '../src/utils/teamTonight';
import { bballOnly } from './helpers/flags';

const board = (injuries = F.injuries) => teamsTonight(F.now, F.minutes, injuries, F.ids);
const ON = bballOnly('bball-team-tonight', 'bball-current-impact');

describe('the rating', () => {
    test('minutes scale to 240 with nobody over 38, and the capped players\' share goes to the rest', () => {
        const p = (id: number, minutes: number, net: number) => ({ id, name: '', minutes, net });
        // eight even players: 30 each, so the rating is five times their average
        expect(teamRating([...Array(8)].map((_, i) => p(i, 20, i < 4 ? 2 : 0)))).toBeCloseTo(5, 9);
        // the 40-minute player is held to 38 and the other seven share 202
        expect(teamRating([p(0, 40, 1), ...[1, 2, 3, 4, 5, 6, 7].map((i) => p(i, 20, 0))])).toBeCloseTo(38 / 48, 9);
        expect(teamRating([...Array(6)].map((_, i) => p(i, 30, 1)))).toBeNull();
    });
});

describe('the board', () => {
    test('30 teams, strongest tonight first; nobody out leaves every rating alone', () => {
        const lines = board();
        expect(lines).toHaveLength(30);
        for (let i = 1; i < 30; i++) expect(lines[i - 1].tonight).toBeGreaterThanOrEqual(lines[i].tonight);
        for (const l of lines) if (!l.out.length) expect(l.change).toBe(0);
        for (const l of board([])) { expect(l.change).toBe(0); expect(l.rank).toBe(l.fullRank); }
    });
    test('every Out player with games this season is on one team\'s list, and nobody else', () => {
        const ids = new Map(F.ids.map((r: any) => [String(r.espn_athlete_id), Number(r.nba_player_id)]));
        const played = new Map(F.minutes.map((r: any) => [r.player_id, r]));
        const want = F.injuries.filter((r: any) => r.status === 'Out').map((r: any) => ids.get(String(r.athlete_id))).filter((id: any) => id && (played.get(id) as any)?.gp >= 3).sort();
        expect(board().flatMap((l) => l.out.map((p) => p.id)).sort()).toEqual(want);
        expect(want.length).toBeGreaterThan(50);
    });
    test('one player out: the change is that player\'s cost, and a Day-To-Day player still counts', () => {
        const [first] = board().filter((l) => l.out.length === 1);
        expect(first.change).toBeCloseTo(-first.out[0].cost, 9);
        // a suspension is the list's third status (15 of its 9,605 rows this season)
        const suspended = board(F.injuries.map((r: any) => (r.status === 'Out' ? { ...r, status: 'Suspension' } : r)));
        expect(suspended.map((l) => l.tonight)).toEqual(board().map((l) => l.tonight));
        const doubt = board(F.injuries.map((r: any) => ({ ...r, status: 'Day-To-Day' })));
        expect(doubt.every((l) => l.change === 0)).toBe(true);
        expect(doubt.reduce((n, l) => n + l.unsure.length, 0)).toBeGreaterThan(50);
    });
});

describe('/nba/teams/tonight', () => {
    let container: AstroContainer;
    const TABLES: Record<string, string> = { player_stats_advanced: 'minutes', espn_injuries: 'injuries', player_crosswalk: 'ids' };
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        vi.useFakeTimers({ now: new Date('2026-12-24T15:00:00Z'), toFake: ['Date'] });
        sdv.update.mockReset().mockResolvedValue({ asOf: '2026-12-23', previous: '2026-12-22', now: F.now, before: [], players: [] });
        sdv.from.mockReset().mockImplementation(async (_s: unknown, table: string) => F[TABLES[table]]);
    });
    afterEach(() => { vi.useRealTimers(); });
    const page = async (flagOverrides: Record<string, boolean> = ON) => {
        const { default: Page } = await import('../src/pages/nba/teams/tonight.astro');
        return container.renderToResponse(Page, { request: new Request('https://gameonpaper.com/nba/teams/tonight'), locals: { preview: true, flagOverrides } as any });
    };
    test('the board, the list\'s day, the absences', async () => {
        const html = await (await page()).text();
        expect(html.match(/data-team="/g)).toHaveLength(30);
        expect(html.match(/data-out="/g)).toHaveLength(15);
        expect(html).toContain('Injury list of December 24, 2026');
        expect(html).toContain('as of December 23, 2026');
        const injuries = sdv.from.mock.calls.find((c) => c[1] === 'espn_injuries')!;
        expect(injuries[2]).toMatchObject({ as_of_date__gte: '2026-12-21', as_of_date__lte: '2026-12-24' });
    });
    test('only the newest snapshot in the window counts; with none, the page says so', async () => {
        sdv.from.mockImplementation(async (_s: unknown, table: string) => (table === 'espn_injuries'
            ? [...F.injuries.map((r: any) => ({ ...r, as_of_date: '2026-12-22' })), { ...F.injuries[0], as_of_date: '2026-12-23', status: 'Day-To-Day' }] : F[TABLES[table]]));
        const html = await (await page()).text();
        expect(html).toContain('Injury list of December 23, 2026');
        expect(html).not.toContain('id="teams-tonight-absences"');
        sdv.from.mockImplementation(async (_s: unknown, table: string) => (table === 'espn_injuries' ? [] : F[TABLES[table]]));
        expect(await (await page()).text()).toContain('no injury list from the last few days');
    });
    test('without Plus once it launches, the card and no read; a failed read, the 503', async () => {
        const locked = await (await page({ ...ON, 'gop-plus': true })).text();
        expect(locked).not.toContain('data-team="');
        expect(sdv.update).not.toHaveBeenCalled();
        sdv.from.mockRejectedValue(new Error('503'));
        expect((await page()).status).toBe(503);
    });
});
