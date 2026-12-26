// The blended player rating ('bball-blended-rating', ACC-2026-0497) on the shipped file: the ratings of sportsdataverse-py's
// tools/models/cbb_blended_rating for 2025-26 and 2026-27 through December 23, 2026 (python/tools/build_blended_rating.py).
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { basketball } from '../src/basketball/config';
import { prepareBlendedRating, RATING_SORTS, rankPlayers, type BlendedRatingParams } from '../src/routes/basketball/blendedRating';
import file from '../src/static/mbb-blended-rating.json';
import { bballOnly } from './helpers/flags';

// the page reads no table; the leaderboards' own reads fail here, which leaves their menu
vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); });

const on = () => ({ preview: true, flagOverrides: bballOnly('bball-blended-rating') });
const astro = (search = '', locals: Record<string, unknown> = on()): any => ({ locals, url: new URL(`https://gameonpaper.com/mbb/players/rating${search}`), response: { headers: new Headers() }, cache: { set: vi.fn() } });
const prepare = async (search = '') => (await prepareBlendedRating(astro(search))) as BlendedRatingParams;
const seasons = file.seasons as unknown as Record<string, { through: string; rows: [number | null, string, number, string | null, number, number, number, number][] }>;

describe('the saved ratings', () => {
    test('every row is one rated player on a team the site knows, and the rating is offense plus defense', () => {
        expect(file.columns).toEqual(['id', 'name', 'team', 'class', 'minutes', 'offense', 'defense', 'rating']);
        expect(Object.entries(seasons).map(([s, v]) => [s, v.through, v.rows.length])).toEqual([['2026', '2026-04-06', 3054], ['2027', '2026-12-23', 1243]]);
        const teams = basketball('mbb').teams;
        for (const [season, { rows }] of Object.entries(seasons)) {
            const ids = rows.flatMap((r) => r[0] ?? []);
            expect(new Set(ids).size, season).toBe(ids.length);
            expect(rows.length - ids.length, season).toBeLessThanOrEqual(1);
            for (const [, name, team, cls, minutes, offense, defense, rating] of rows) {
                expect(teams.inSeason(team, Number(season)) ?? teams.byEspnId(team), `${season} ${name} ${team}`).toBeDefined();
                expect(['fr', 'so', 'jr', 'sr'], name).toContain(cls);
                expect(minutes, name).toBeGreaterThan(200);
                expect(Math.abs(offense + defense - rating), name).toBeLessThan(0.0151); // each is rounded to 0.01
            }
        }
    });
    test('ranks: 1 is the best, equal values share a rank and the next one skips', () => {
        const ranked = rankPlayers([[1, 'A', 2, 'fr', 300, 1, 2, 3], [2, 'B', 2, 'fr', 300, 2, 1, 3], [3, 'C', 2, 'fr', 300, 0, 0, 0]]);
        expect(ranked.map((p) => [p.ranks.rating, p.ranks.offense, p.ranks.defense])).toEqual([[1, 2, 1], [1, 1, 2], [3, 3, 3]]);
    });
});

describe('the filters', () => {
    test('the bare page is the newest season, best rating first, 100 rows of every rated player', async () => {
        const r = await prepare();
        expect([r.season, r.sort, r.rows.length, r.matched, r.rated, r.through]).toEqual([2027, 'rating', 100, 1243, 1243, '2026-12-23']);
        expect(r.rows.slice(0, 3).map((p) => p.name)).toEqual(['Motiejus Krivas', 'Joseph Tugler', 'Tyler Tanner']);
        expect(r.rows.map((p) => p.ranks.rating)).toEqual(r.rows.map((_, i) => 1 + r.rows.findIndex((p) => p.rating === r.rows[i].rating)));
    });
    test('each sort is best first, and a class or team keeps the ranks among every rated player', async () => {
        for (const sort of RATING_SORTS) {
            const { rows } = await prepare(`?season=2026&class=fr&sort=${sort}`);
            expect(rows.every((p, i) => p.class === 'fr' && (i === 0 || rows[i - 1][sort] >= p[sort])), sort).toBe(true);
            expect(rows.some((p, i) => p.ranks[sort] > i + 1), sort).toBe(true);
        }
        const houston = await prepare('?season=2026&team=248');
        expect(houston.rows.length).toBe(houston.matched);
        expect(houston.rows.map((p) => p.name)).toContain('Joseph Tugler');
        expect(houston.rows.every((p) => p.team === 248)).toBe(true);
    });
    test('a season, team, class or sort that is not listed is the default', async () => {
        const r = await prepare('?season=1999&team=0&class=xx&sort=name');
        expect([r.season, r.team, r.playerClass, r.sort, r.matched]).toEqual([2027, undefined, undefined, 'rating', 1243]);
    });
});

describe('the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const get = async (search = '') => {
        const { default: Page } = await import('../src/pages/mbb/players/rating.astro');
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/mbb/players/rating${search}`), locals: on() as unknown as App.Locals });
        return { status: res.status, html: await res.text() };
    };
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

    test('off: the site 404, never cached', async () => {
        const a = astro('', { preview: false });
        expect(await prepareBlendedRating(a)).toEqual({ notFound: true });
        expect(a.cache.set).toHaveBeenCalledWith(false);
        expect(a.response.headers.get('cache-control')).toBe('no-store');
    });
    test('a row links the player and the team, and shows signed values', async () => {
        const { status, html } = await get('?season=2026');
        expect(status).toBe(200);
        expect(html.match(/data-player="/g)).toHaveLength(100);
        const row = html.split('data-player="5106262"')[1].split('</tr>')[0];
        expect(row).toContain('href="/mbb/players/5106262?season=2026"');
        expect(row).toContain('href="/mbb/team/2599?season=2026"');
        expect(text(`<tr${row}`)).toBe('1 Zuby Ejiofor Sr 1,108 +15.2 +6.7 +8.5');
    });
    test('the links keep the other filters, and the note says what the rating does not improve', async () => {
        const { html } = await get('?season=2026&class=fr&sort=offense');
        expect(html).toContain('href="/mbb/players/rating?season=2026&amp;class=fr&amp;sort=defense"');
        expect(html).toContain('value="/mbb/players/rating?class=fr&amp;sort=offense"'); // the newest season has no ?season=
        expect(text(html)).toContain("It is no better at picking a game's final margin.");
        expect(text(html)).toContain('among the 3,054 players with at least 1,000 possessions');
        expect(text(html)).toContain('without minutes');
    });
    test('the men\'s leaderboards link it with the flag on, and nobody else does', async () => {
        const { default: Leaderboards } = await import('../src/components/routes/BasketballLeaderboardsRoute.astro');
        const { prepareLeaderboards } = await import('../src/routes/basketball/leaderboards');
        const board = async (league: 'mbb' | 'wbb', ...flags: string[]) => {
            const locals = { preview: true, league, flagOverrides: { ...bballOnly('bball-leaderboards-v2' as never), ...Object.fromEntries(flags.map((f) => [f, true])) } };
            const A: any = { ...astro('', locals), url: new URL(`https://gameonpaper.com/${league}/leaderboards`) };
            const data = await prepareLeaderboards(A, league);
            return container.renderToString(Leaderboards, { props: { data: data as any }, locals: locals as unknown as App.Locals });
        };
        const link = '<option value="/mbb/players/rating" data-flag="bball-blended-rating">Blended rating</option>';
        expect(await board('mbb', 'bball-blended-rating')).toContain(link);
        expect(await board('mbb')).not.toContain('players/rating');
        expect(await board('wbb', 'bball-blended-rating')).not.toContain('players/rating');
    });
    test('a filter that leaves nobody says so', async () => {
        const teams = await prepare('?season=2027');
        const lone = teams.teams.find((t) => !(seasons['2027'].rows.some((r) => r[2] === t.id && r[3] === 'fr')))!;
        const { html } = await get(`?season=2027&team=${lone.id}&class=fr`);
        expect(html).toContain('id="blended-rating-empty"');
        expect(html).not.toContain('id="blended-rating"');
    });
});
