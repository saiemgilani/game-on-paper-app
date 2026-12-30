// ACC-2026-0227: a season's players ranked in each box score stat, behind 'bball-player-rank-table'. The rows
// (fixtures/README.md: player-ranks.json.gz) are every qualified player of the 2025-26 NBA and men's college seasons as
// sportsdataverse-py's `player_season_ranks` ranks them. Every Data API read here is mocked.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/player-ranks.json.gz', import.meta.url))).toString());
const json = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/mbb/dashboards/${name}.json`, import.meta.url)).toString());
const CONF = { teams: json('conferences_2026') as { team_id: string; conference_id: string }[], groups: json('conference_names_2026') };
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveConferenceRows: async () => { if (state.down === 'conferences') throw new Error('down'); return CONF; },
}));
const state = vi.hoisted(() => ({ down: '', newest: 2026 }));
import { listedSeasons } from '../src/basketball/config';
import { preparePlayerRanks } from '../src/routes/basketball/playerRanks';
import { byRank, RANK_VIEWS, rankScales } from '../src/utils/playerRanks';
import type { PlayerRankRow } from '../src/resources/playerSeasonRanks';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

type Lg = 'nba' | 'mbb';
const ROWS = Object.fromEntries((['nba', 'mbb'] as const).map((lg) => [lg, FIX[lg].rows.map((r: unknown[]) => Object.fromEntries(FIX[lg].columns.map((c: string, i: number) => [c, r[i]])))])) as Record<Lg, PlayerRankRow[]>;
const NAMES = Object.fromEntries((['nba', 'mbb'] as const).map((lg) => [lg, new Map<number, string>(FIX[lg].names)])) as Record<Lg, Map<number, string>>;
const id = (lg: Lg, name: string) => [...NAMES[lg]].find(([, n]) => n === name)![0];

describe('the ranks', () => {
    test.each([['nba', 'pts_pg'], ['nba', 'pts_per36'], ['nba', 'ts_pct'], ['mbb', 'pts_pg']] as const)("%s %s: the percentile equals the producer's own for every player", (lg, stat) => {
        const view = Object.values(RANK_VIEWS).find((v) => v.first === stat)!, scale = rankScales(ROWS[lg], view.stats).get(stat)!;
        const key = new Map<number, number | null>(FIX[lg].pct[stat]);
        for (const r of ROWS[lg]) { const rank = r[`${stat}_rank`]; if (rank === null) expect(key.get(r.athlete_id)).toBeNull(); else expect(scale.percentile(rank)).toBeCloseTo(key.get(r.athlete_id)!, 3); }
        expect(scale.n).toBe(ROWS[lg].filter((r) => r[`${stat}_rank`] !== null).length);
    });
    test('players level on a value share the first of their places, and a place is one more than the players ahead', () => {
        for (const lg of ['nba', 'mbb'] as const) {
            const scale = rankScales(ROWS[lg], RANK_VIEWS.game.stats).get('blk_pg')!;
            const values = ROWS[lg].map((r) => r.blk_pg as number);
            for (const r of ROWS[lg].slice(0, 200)) expect(scale.place(r.blk_pg_rank!)).toBe(1 + values.filter((v) => v > r.blk_pg!).length);
        }
    });
    test('turnovers rank from the fewest; a player without a rank is not listed', () => {
        const tov = byRank(ROWS.nba, 'tov_pg').map((r) => r.tov_pg!);
        expect(tov).toEqual([...tov].sort((a, b) => a - b));
        const ft = byRank(ROWS.nba, 'ft_pct');
        expect(ft.length).toBe(ROWS.nba.filter((r) => r.ft_pct_rank !== null).length);
        expect(ft.length).toBeLessThan(ROWS.nba.length);
    });
});

describe("the page, 'bball-player-rank-table'", () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        state.down = ''; state.newest = 2026;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sdv.from.mockReset().mockImplementation(async (source: { schema: string }, table: string, q: Record<string, string>) => {
            const lg = source.schema as Lg;
            if (table === state.down) throw new Error('down');
            if (table === 'player_season_ranks') {
                expect(q.qualified).toBe('true');
                if (Number(q.season) > state.newest) return [];
                const cols = q.select.split(',');
                return ROWS[lg].map((r) => Object.fromEntries(cols.map((c) => { if (!(c in r)) throw new Error(`no column ${c}`); return [c, r[c]]; })));
            }
            if (table === 'player_career_box') return [...NAMES[lg]].map(([athlete_id, athlete_display_name]) => ({ athlete_id, athlete_display_name }));
            if (table === 'player_crosswalk') return FIX.nba.crosswalk.map(([espn_athlete_id, nba_player_id]: number[]) => ({ espn_athlete_id, nba_player_id }));
            throw new Error(`unexpected read: ${table}`);
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const flags = (...f: string[]) => ({ preview: true, flagOverrides: bballOnly(...f) });
    const get = async (lg: string, query = '', locals: Record<string, unknown> = flags('bball-player-rank-table')) => {
        const { default: Page } = await import(/* @vite-ignore */ `../src/pages/${lg}/players/ranks.astro`);
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${lg}/players/ranks${query}`), locals: locals as unknown as App.Locals });
        return { status: res.status, html: withoutRoot(await res.text()), control: res.headers.get('cache-control') };
    };
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
    const row = (html: string, who: number) => text(html.split(`data-player="${who}">`)[1].split('</tr>')[0]);
    const order = (html: string) => [...html.matchAll(/data-player="(\d+)"/g)].map((m) => Number(m[1]));

    test('off: the site 404 with no read, in every league', async () => {
        for (const lg of ['nba', 'wnba', 'mbb', 'wbb'] as const) {
            const astro: any = { locals: { preview: false }, url: new URL(`https://gameonpaper.com/${lg}/players/ranks`), response: { headers: new Headers() }, cache: { set: vi.fn() } };
            expect(await preparePlayerRanks(astro, lg)).toEqual({ notFound: true });
            await expect(get(lg, '?season=2026', flags())).rejects.toThrow('/404');
        }
        expect(sdv.from).not.toHaveBeenCalled();
    });
    test('NBA: points a game first, each number with its place, linked by the league id', async () => {
        const { html, status } = await get('nba', '?season=2026');
        expect(status).toBe(200);
        const luka = id('nba', 'Luka Doncic'), r = ROWS.nba.find((x) => x.athlete_id === luka)!;
        expect(order(html)).toHaveLength(100);
        expect(order(html)[0]).toBe(luka);
        expect(row(html, luka)).toMatch(new RegExp(`^Luka Doncic LAL ${r.games} ${r.pts_pg!.toFixed(1)} \\(1\\) `));
        expect(html).toContain(`/nba/players/${FIX.nba.crosswalk.find(([e]: number[]) => e === luka)[1]}`);
        expect(html).toContain('The top 100 of 280 players by points a game');
        expect(text(html.split('id="player-ranks"')[1].split('</table>')[0])).not.toMatch(/NaN|undefined|null/);
    });
    test('every view and sort lists the best first; an unknown sort is the view\'s own', async () => {
        for (const [view, v] of Object.entries(RANK_VIEWS)) for (const s of v.stats.filter((x) => x.ranked !== false)) {
            const ids = order((await get('nba', `?season=2026&view=${view}&sort=${s.key}`)).html);
            expect(ids[0], `${view} ${s.key}`).toBe(byRank(ROWS.nba, s.key)[0].athlete_id);
        }
        expect(order((await get('nba', '?season=2026&view=shooting&sort=fg3_pct')).html)[0]).toBe(byRank(ROWS.nba, 'ts_pct')[0].athlete_id);
    });
    test("three-point percentage is shown without a place", async () => {
        const { html } = await get('nba', '?season=2026&view=shooting');
        const top = byRank(ROWS.nba, 'ts_pct').find((r) => r.fg3_pct !== null)!;
        expect(row(html, top.athlete_id)).toMatch(new RegExp(`${(100 * top.fg3_pct!).toFixed(1)}%? (?!\\()`));
        expect(html).toContain('three-point percentage never has enough in one season');
        // two of the 280 have too few attempts for effective field goal or free throw percentage
        expect(html).toContain('its place among those with enough attempts, of the 280 players with at least 984 minutes.');
        expect((await get('nba', '?season=2026')).html).toContain('its place among the 280 players with at least 984 minutes.');
    });
    test("college: a conference keeps each player's national place, and players link by ESPN id", async () => {
        const all = (await get('mbb', '?season=2026')).html;
        expect(all).toContain('of 2,996 players');
        const slug = all.match(/conference=([a-z0-9-]+)[^"]*"[^>]*>ACC</)![1];
        const { html } = await get('mbb', `?season=2026&conference=${slug}`);
        const acc = new Set(CONF.teams.filter((t) => t.conference_id === CONF.teams.find((x) => Number(x.team_id) === 150)!.conference_id).map((t) => Number(t.team_id)));
        const mine = byRank(ROWS.mbb.filter((r) => acc.has(Number(r.team_id))), 'pts_pg');
        expect(order(html)).toEqual(mine.slice(0, 100).map((r) => r.athlete_id));
        const best = mine[0], place = 1 + ROWS.mbb.filter((r) => r.pts_pg! > best.pts_pg!).length;
        expect(place).toBeGreaterThan(1);
        expect(row(html, best.athlete_id)).toContain(`${best.pts_pg!.toFixed(1)} (${place})`);
        expect(html).toContain(`/mbb/players/${best.athlete_id}`);
        expect(sdv.from.mock.calls.some(([, t]) => t === 'player_crosswalk')).toBe(false);
    });
    test("before a season's first games the bare page shows the last one; an asked season stays put", async () => {
        const current = listedSeasons('nba').at(-1)!;
        state.newest = current - 1;
        expect(order((await get('nba')).html)).toHaveLength(100);
        const asked = await get('nba', `?season=${current}`);
        expect(asked.html).toContain('id="player-ranks-empty"');
        expect(asked.control).toContain('no-store');
    });
    test('a season whose box scores hold no minutes says why nobody is ranked', async () => {
        sdv.from.mockImplementation(async () => []);
        const empty = async (season: number) => text((await get('wnba', `?season=${season}`)).html.split('id="player-ranks-empty">')[1].split('</p>')[0]);
        expect(await empty(2002)).toBe("ESPN's 2002 box scores don't list minutes, so nobody can be ranked.");
        expect(await empty(2003)).toBe('No ranked players for 2003.');
        expect((await get('wnba', '?season=2002')).html).toContain('selected>2002</option>');
    });
    test('a failed read: the ranks or the names take the page down as unavailable; the links or conferences only go missing, uncached', async () => {
        for (const table of ['player_season_ranks', 'player_career_box']) {
            state.down = table;
            expect((await get('nba', '?season=2026')).status, table).toBe(503);
        }
        state.down = 'player_crosswalk';
        const plain = await get('nba', '?season=2026');
        expect(plain.status).toBe(200);
        expect(plain.html).not.toMatch(/href="\/nba\/players\/\d+/);
        expect(plain.control).toContain('no-store');
        state.down = 'conferences';
        const mbb = await get('mbb', '?season=2026');
        expect(mbb.html).not.toContain('id="ranks-conference"');
        expect(mbb.control).toContain('no-store');
    });
});
