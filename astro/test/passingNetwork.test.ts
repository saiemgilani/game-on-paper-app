// Who sets up whom ('bball-networks') on every assisted basket and block of Oklahoma City's and Duke's real 2025-26 games (fixtures/README.md: passing-networks-2026.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/passing-networks-2026.json.gz', import.meta.url))).toString());
const PLAYERS = JSON.parse(readFileSync(new URL('./fixtures/nba/season_players_2026_api.json', import.meta.url)).toString());
const rowsOf = (t: { columns: string[]; rows: unknown[][] }): any[] => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
const PLAYS = { nba: { assists: rowsOf(F.nba.assists), blocks: rowsOf(F.nba.blocks) }, mbb: { assists: rowsOf(F.mbb.assists), blocks: rowsOf(F.mbb.blocks) } };
const sdv = vi.hoisted(() => ({ rows: vi.fn(), players: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: (...a: unknown[]) => sdv.players(...a) }));
import { blockLines, GRID_PLAYERS, inGames, passingNetwork } from '../src/utils/passingNetwork';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

const OKC = 25, DUKE = 150;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => {
    sdv.players.mockReset().mockResolvedValue(PLAYERS);
    sdv.rows.mockReset().mockImplementation(async (src: { schema: string }, table: string, q: Record<string, string>) => {
        const lg = src.schema === 'mbb' ? 'mbb' : 'nba';
        if (table === 'schedule') return F[lg].schedule.filter((g: any) => (q.home_id ? String(g.home_id) === q.home_id : String(g.away_id) === q.away_id));
        if (table === 'player_crosswalk') return F.nba.crosswalk;
        const ids = q.game_id__in && new Set(q.game_id__in.split(','));
        return (q.assist_player_id__isnull ? PLAYS[lg].assists : PLAYS[lg].blocks).filter((r) => (ids ? ids.has(String(r.game_id)) : String(r.team_id) === q.team_id));
    });
});
const PAGES = { nba: () => import('../src/pages/nba/teams/networks.astro'), mbb: () => import('../src/pages/mbb/teams/networks.astro') };
const page = async (l: keyof typeof PAGES, query = '', flags = bballOnly('bball-networks')) =>
    container.renderToResponse((await PAGES[l]()).default, { request: new Request(`https://gameonpaper.com/${l}/teams/networks${query}`), locals: { preview: true, flagOverrides: flags } as any });
const text = async (l: keyof typeof PAGES, query: string) => withoutRoot(await (await page(l, query)).text());

test('every assist is in one pair, given once and taken once', () => {
    for (const [plays, team] of [[PLAYS.nba, OKC], [PLAYS.mbb, DUKE]] as const) {
        const n = passingNetwork(plays.assists, plays.blocks, team);
        const counted = plays.assists.filter((r) => r.score_value > 1 && r.assist_player_id > 0 && r.shooter_player_id > 0 && r.assist_player_id !== r.shooter_player_id);
        expect(n.assists).toBe(counted.length);
        for (const k of ['given', 'taken'] as const) expect(n.people.reduce((t, p) => t + p[k], 0)).toBe(n.assists);
        expect(n.pairs.reduce((t, p) => t + p.pts, 0)).toBe(counted.reduce((t, r) => t + r.score_value, 0));
        for (const p of n.pairs) expect(p.pts).toBe(2 * p.n + p.threes);
        // a block belongs to the other side of the shooter's team
        const both = n.blocks.concat(n.blocked).reduce((t, p) => t + p.n, 0);
        expect(both).toBe(plays.blocks.filter((r) => r.block_player_id > 0 && r.shooter_player_id > 0).length);
    }
});
test('the two J. Williamses are two people, and Holmgren leads the blocks', () => {
    const n = passingNetwork(inGames(PLAYS.nba.assists, 'regular'), inGames(PLAYS.nba.blocks, 'regular'), OKC);
    expect(n.games).toBe(82);
    expect(n.people.filter((p) => /^Jaylin Williams$|^Jalen Williams$/.test(p.name))).toHaveLength(2);
    expect(n.people[0].name).toBe('Shai Gilgeous-Alexander');
    expect(blockLines(n.blocks)[0].player.name).toBe('Chet Holmgren');
    expect(blockLines(n.blocks).reduce((t, l) => t + l.n, 0)).toBe(n.blocks.reduce((t, p) => t + p.n, 0));
});
test('the pages: a square a pair, the table under it, the blocks both ways, and playoffs on their own', async () => {
    const html = await text('nba', '?team=1610612760&season=2026'), grid = html.split('id="networks-grid"')[1].split('</table>')[0];
    expect(grid.match(/data-passer="/g)).toHaveLength(GRID_PLAYERS);
    expect(grid.match(/<rect /g)).toHaveLength(GRID_PLAYERS * (GRID_PLAYERS - 1));
    expect(grid).toMatch(/Jay\w*\.? Williams/);
    const top = passingNetwork(inGames(PLAYS.nba.assists, 'regular'), [], OKC).pairs[0];
    expect(grid).toContain(`aria-label="${top.from.name} to ${top.to.name}: ${top.n}"`);
    expect(html.split('id="networks-pairs"')[1].split('</table>')[0].match(/data-pair="/g)).toHaveLength(15);
    for (const id of ['networks-more', 'networks-blocks', 'networks-blocked']) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('/nba/players/1628983'); // the page id of ESPN's 4278073
    const playoffs = await text('nba', '?team=1610612760&season=2026&games=playoffs');
    expect(playoffs).toContain(' in 15 games.');
    const college = await text('mbb', '?team=150&season=2026');
    expect(college).toContain(' in 38 games.');
    expect(college).not.toContain('id="networks-games"');
    for (const h of [html, playoffs, college]) expect(h).not.toMatch(/>[^<]*(NaN|undefined)[^<]*<|aria-label="[^"]*undefined/);
});
test("the team's own plays are read by season and team, its blocks by game id, and a full read is an error and not a short count", async () => {
    await page('nba', '?team=1610612760&season=2026');
    const reads = sdv.rows.mock.calls.filter((c) => c[1] === 'pbp').map((c) => c[2]), byGame = reads.filter((q) => q.game_id__in);
    expect(byGame.length).toBeGreaterThan(0);
    for (const q of byGame) { expect(q.game_id__in.split(',').length).toBeLessThanOrEqual(100); expect(q.assist_player_id__isnull).toBeUndefined(); }
    const own = reads.filter((q) => !q.game_id__in);
    expect(own).toHaveLength(2);
    for (const q of own) expect(q).toMatchObject({ season: '2026', team_id: '25' });
    sdv.rows.mockImplementation(async (_s: unknown, table: string) => (table === 'schedule' ? F.nba.schedule : table === 'pbp' ? new Array(10_000).fill(PLAYS.nba.assists[0]) : []));
    expect((await page('nba', '?team=1610612760&season=2026')).status).toBe(503);
});
test('a Data API that refuses a list filter costs the page only the blocks by the team, said and uncached', async () => {
    const answer = sdv.rows.getMockImplementation()!, whole = await text('nba', '?team=1610612760&season=2026');
    expect(whole).not.toContain('networks-no-blocks');
    sdv.rows.mockImplementation(async (...a: any[]) => { if (a[2].game_id__in) throw new Error("unknown filter operator 'in' on 'game_id'"); return answer(...a); });
    const r = await page('nba', '?team=1610612760&season=2026'), html = withoutRoot(await r.text());
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control') ?? '').toMatch(/no-store|no-cache|^$/);
    expect(html).toContain('id="networks-no-blocks"');
    expect(html).not.toContain('id="networks-blocks"');
    const part = (h: string, id: string) => h.split(`id="${id}"`)[1].split('</table>')[0];
    for (const id of ['networks-grid', 'networks-pairs', 'networks-blocked']) expect(part(html, id)).toBe(part(whole, id));
});
test('no team, no read; no passers is said; no player links keeps the page, uncached; a failed read is a 503; off, no page', async () => {
    expect(await text('nba', '')).toContain('id="networks-pick"');
    await expect(page('nba', '?team=1610612760', bballOnly())).rejects.toThrow('/404'); // the container can't serve the rewrite target
    expect(sdv.rows).not.toHaveBeenCalled();
    sdv.players.mockRejectedValue(new Error('503'));
    const plain = await page('nba', '?team=1610612760&season=2026'), html = await plain.text();
    expect(plain.headers.get('cache-control') ?? '').toMatch(/no-store|no-cache|^$/);
    expect(html).toContain('id="networks-grid"');
    expect(html.split('id="networks-grid"')[1]).not.toContain('/nba/players/');
    sdv.players.mockResolvedValue(PLAYERS);
    sdv.rows.mockResolvedValue([]);
    expect(await text('nba', '?team=1610612760&season=2026')).toContain('id="networks-none"');
    sdv.rows.mockRejectedValue(new Error('503'));
    expect((await page('nba', '?team=1610612760&season=2026')).status).toBe(503);
});
