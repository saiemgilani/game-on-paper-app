// The blended player rating ('bball-blended-rating', ACC-2026-0497) on the shipped files: the ratings of sportsdataverse-py's
// tools/models/cbb_blended_rating for 2025-26 and 2026-27 through December 23, 2026 (python/tools/build_blended_rating.py).
import './helpers/basketballPreview';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { basketball } from '../src/basketball/config';
import { prepareBlendedRating, RATING_SORTS, rankPlayers, type BlendedRatingParams, type RatingLeague } from '../src/routes/basketball/blendedRating';
import mens from '../src/static/mbb-blended-rating.json';
import womens from '../src/static/wbb-blended-rating.json';
import { bballOnly } from './helpers/flags';

// the page reads no table; the leaderboards' own reads fail here, which leaves their menu
vi.stubGlobal('fetch', async () => { throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); });

const on = () => ({ preview: true, flagOverrides: bballOnly('bball-blended-rating') });
const astro = (search = '', locals: Record<string, unknown> = on(), league: RatingLeague = 'mbb'): any => ({ locals, url: new URL(`https://gameonpaper.com/${league}/players/rating${search}`), response: { headers: new Headers() }, cache: { set: vi.fn() } });
const prepare = async (search = '', league: RatingLeague = 'mbb') => (await prepareBlendedRating(astro(search, on(), league), league)) as BlendedRatingParams;
type Seasons = Record<string, { through: string; rows: [number | null, string, number, string | null, number, number, number, number][] }>;
const seasons = mens.seasons as unknown as Seasons;

describe('the saved ratings', () => {
    // [league, file, each season's last day, rated players, players without an ESPN id and players without a class (the NCAA's roster
    // prints '---' for them, or has no such player)]
    test.each([
        ['mbb', mens, [['2026', '2026-04-06', 3054, 1, 0], ['2027', '2026-12-23', 1243, 0, 0]]],
        ['wbb', womens, [['2026', '2026-04-05', 2942, 5, 13], ['2027', '2026-12-23', 1316, 6, 9]]],
    ] as const)('%s: every row is one rated player on a team the site knows, and the rating is offense plus defense', (league, file, expected) => {
        expect(file.columns).toEqual(['id', 'name', 'team', 'class', 'minutes', 'offense', 'defense', 'rating']);
        const all = file.seasons as unknown as Seasons;
        expect(Object.entries(all).map(([s, v]) => [s, v.through, v.rows.length, v.rows.filter((r) => r[0] === null).length, v.rows.filter((r) => r[3] === null).length])).toEqual(expected);
        const teams = basketball(league).teams;
        for (const [season, { rows }] of Object.entries(all)) {
            const ids = rows.flatMap((r) => r[0] ?? []);
            expect(new Set(ids).size, season).toBe(ids.length);
            for (const [, name, team, cls, minutes, offense, defense, rating] of rows) {
                expect(teams.inSeason(team, Number(season)) ?? teams.byEspnId(team), `${season} ${name} ${team}`).toBeDefined();
                expect(['fr', 'so', 'jr', 'sr', null], name).toContain(cls);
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
    test('the women\'s page reads the women\'s file', async () => {
        const r = await prepare('', 'wbb');
        expect([r.league, r.season, r.rows.length, r.matched, r.through]).toEqual(['wbb', 2027, 100, 1316, '2026-12-23']);
        expect(r.rows.slice(0, 3).map((p) => p.name)).toEqual(['Sarah Strong', 'Joyce Edwards', 'MiLaysia Fulwiley']);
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
    const get = async (search = '', league: RatingLeague = 'mbb') => {
        const { default: Page } = league === 'mbb' ? await import('../src/pages/mbb/players/rating.astro') : await import('../src/pages/wbb/players/rating.astro');
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/players/rating${search}`), locals: on() as unknown as App.Locals });
        return { status: res.status, html: await res.text() };
    };
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

    test('off: the site 404, never cached', async () => {
        for (const league of ['mbb', 'wbb'] as const) {
            const a = astro('', { preview: false }, league);
            expect(await prepareBlendedRating(a, league), league).toEqual({ notFound: true });
            expect(a.cache.set, league).toHaveBeenCalledWith(false);
            expect(a.response.headers.get('cache-control'), league).toBe('no-store');
        }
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
    test('the women\'s rows, filters and words are the women\'s', async () => {
        const { status, html } = await get('?season=2026&team=41', 'wbb');
        expect(status).toBe(200);
        const row = html.split('data-player="5239592"')[1].split('</tr>')[0];
        expect(row).toContain('href="/wbb/players/5239592?season=2026"');
        expect(row).toContain('href="/wbb/team/41?season=2026"');
        expect(text(`<tr${row}`)).toBe('1 Sarah Strong So 1,041 +24.7 +12.8 +11.8');
        expect(html).toContain('href="/wbb/players/rating?season=2026&amp;team=41&amp;sort=defense"');
        expect(text(html)).toContain('among the 2,942 players with at least 1,000 possessions');
        expect(html).toContain('Every rated Division I women');
        expect(html).not.toContain('/mbb/players/rating');
    });
    test('the links keep the other filters, and the note says what the rating does not improve', async () => {
        const { html } = await get('?season=2026&class=fr&sort=offense');
        expect(html).toContain('href="/mbb/players/rating?season=2026&amp;class=fr&amp;sort=defense"');
        expect(html).toContain('value="/mbb/players/rating?class=fr&amp;sort=offense"'); // the newest season has no ?season=
        expect(text(html)).toContain("It is no better at picking a game's final margin.");
        expect(text(html)).toContain('among the 3,054 players with at least 1,000 possessions');
        expect(text(html)).toContain('without minutes');
    });
    test('each college league\'s leaderboards link its own page with the flag on, and not without it', async () => {
        const { default: Leaderboards } = await import('../src/components/routes/BasketballLeaderboardsRoute.astro');
        const { prepareLeaderboards } = await import('../src/routes/basketball/leaderboards');
        const board = async (league: 'mbb' | 'wbb' | 'nba', ...flags: string[]) => {
            const locals = { preview: true, league, flagOverrides: { ...bballOnly('bball-leaderboards-v2' as never), ...Object.fromEntries(flags.map((f) => [f, true])) } };
            const A: any = { ...astro('', locals), url: new URL(`https://gameonpaper.com/${league}/leaderboards`) };
            const data = await prepareLeaderboards(A, league);
            return container.renderToString(Leaderboards, { props: { data: data as any }, locals: locals as unknown as App.Locals });
        };
        for (const league of ['mbb', 'wbb'] as const) {
            expect(await board(league, 'bball-blended-rating')).toContain(`<option value="/${league}/players/rating" data-flag="bball-blended-rating">Blended rating</option>`);
            expect(await board(league)).not.toContain('players/rating');
        }
        expect(await board('nba', 'bball-blended-rating')).not.toContain('players/rating');
    });
    test('a filter that leaves nobody says so', async () => {
        const teams = await prepare('?season=2027');
        const lone = teams.teams.find((t) => !(seasons['2027'].rows.some((r) => r[2] === t.id && r[3] === 'fr')))!;
        const { html } = await get(`?season=2027&team=${lone.id}&class=fr`);
        expect(html).toContain('id="blended-rating-empty"');
        expect(html).not.toContain('id="blended-rating"');
    });
});
