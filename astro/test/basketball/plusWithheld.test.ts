/**
 * The basketball sections can open before Plus does (owner 2026-12-29). Until 'gop-plus' is on, what Plus will sell is left out
 * for an ordinary visitor: no numbers, no Plus card, no link, and the site's 404 at its own address (features.ts isPlusWithheld,
 * utils/plus.ts isPlusPageWithheld). A preview viewer and an admin keep all of it. Boards are the real producer rows of
 * impactPlus.test.ts (fixtures/README.md: leaderboards-v2-2026.json.gz).
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('astro:env/server', () => ({ getSecret: () => 'test' }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('../helpers/memKV')).memEnv }));

type Row = Record<string, any>;
const FX = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/leaderboards-v2-2026.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;
const reads: string[] = [];
const serve = (schema: string, table: string) => {
    reads.push(`${schema}:${table}`);
    const rows = ({ 'nba:player_impact': FX.nbaImpact, 'mbb:team_season_rates': FX.mbbRates } as Record<string, Row[]>)[`${schema}:${table}`];
    if (!rows) throw new Error(`no capture for ${schema}:${table}`);
    return rows;
};
vi.mock('../../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/sdv')>()),
    retrieveRows: async (lg: string, table: string) => serve(lg, table),
    retrieveRowsFrom: async (src: { schema: string }, table: string) => serve(src.schema.replace('_stats', ''), table),
}));
vi.mock('../../src/resources/nbaShots', async (orig) => ({ ...(await orig<typeof import('../../src/resources/nbaShots')>()), retrieveSeasonPlayerRows: async () => FX.nbaNames }));

import Header from '../../src/components/Header.astro';
import BasketballLeaderboardsRoute from '../../src/components/routes/BasketballLeaderboardsRoute.astro';
import { onRequest } from '../../src/middleware';
import { prepareLeaderboards } from '../../src/routes/basketball/leaderboards';
import { BBALL_PLUS_FLAGS, FLAGS, isFeatureEnabled, isPlusClosed, isPlusWithheld } from '../../src/utils/features';
import type { BasketballLeague } from '../../src/utils/league';
import { bballOnly } from '../helpers/flags';
import { isPlusPageWithheld } from '../../src/utils/plus';
import { predictionTrackerEnabled, predictionTrackerPublic } from '../../src/utils/predictions';

const PLUS = { plus: { tier: 'plus', expires: '2099-01-01T00:00:00Z', email: 'p@example.com' } } as any;
// the sections open, Plus not: what the launch turns on that these tests touch
const OPEN = ['nba', 'wnba', 'mbb', 'wbb', 'bball-leaderboards-v2', 'bball-draft-board', 'bball-playoff-scorers'];
const was = { ...FLAGS };
beforeEach(() => { reads.length = 0; for (const f of OPEN) FLAGS[f] = 'on'; FLAGS['gop-plus'] = 'preview'; });
afterEach(() => { for (const f of Object.keys(was)) FLAGS[f] = was[f]; });
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

/** Plus pages with a section's own flag open, and the free pages beside them. */
const SOLD = ['/nba/leaderboards?board=lineups', '/mbb/leaderboards?board=lineups', '/mbb/leaderboards?board=impact', '/wbb/leaderboards?board=impact', '/nba/leaderboards?impact=current',
    '/nba/leaderboards?board=impact&impact=current', '/mbb/draft?view=seasons', '/wbb/draft?season=2025&view=seasons', '/nba/series/scorers?view=windows'];
const FREE = ['/nba/leaderboards', '/nba/leaderboards?board=impact', '/nba/leaderboards?board=teams&group=flow', '/mbb/leaderboards', '/mbb/leaderboards?board=teams', '/mbb/draft', '/mbb/draft?view=board',
    '/nba/series/scorers', '/nba/scatter', '/nfl/leaderboards?board=lineups'];

describe('who the layer is withheld from', () => {
    test('a visitor before the launch; never a preview viewer, an admin or a Plus viewer, and nobody after it', () => {
        expect([isPlusWithheld(undefined), isPlusWithheld({}), isPlusWithheld({ preview: false })]).toEqual([true, true, true]);
        expect([isPlusWithheld({ preview: true }), isPlusWithheld({ adminPlus: true }), isPlusWithheld(PLUS)]).toEqual([false, false, false]);
        const launched = { flagOverrides: { 'gop-plus': true } };
        expect(isPlusWithheld(launched)).toBe(false);
        expect([isPlusClosed({}), isPlusClosed({ preview: true }), isPlusClosed(launched), isPlusClosed({ ...launched, preview: true }), isPlusClosed({ ...launched, ...PLUS })]).toEqual([true, false, true, true, false]);
    });
    test("an 'on' Plus flag is off for a visitor, on for preview, an admin's override and Plus; other flags are untouched", () => {
        for (const f of BBALL_PLUS_FLAGS) {
            FLAGS[f] = 'on';
            expect(isFeatureEnabled(f, {}), f).toBe(false);
            expect(isFeatureEnabled(f, { preview: true }), f).toBe(true);
            expect(isFeatureEnabled(f, { flagOverrides: { [f]: true } }), f).toBe(true);
            expect(isFeatureEnabled(f, { flagOverrides: { 'gop-plus': true }, ...PLUS }), f).toBe(true);
        }
        expect(isFeatureEnabled('bball-leaderboards-v2', {})).toBe(true);
    });
});

test("the evidence build's switch is where scripts/lighthouse-compare.mjs looks for it", () => {
    const line = 'const WITHHOLD_PLUS: boolean = true;';
    expect(readFileSync(new URL('../../src/features/flags/resolve.ts', import.meta.url), 'utf8')).toContain(line);
    expect(readFileSync(new URL('../../scripts/lighthouse-compare.mjs', import.meta.url), 'utf8')).toContain(`'${line}'`);
});

describe('the pages Plus will sell', () => {
    test('withheld from a visitor, and only those', () => {
        for (const p of SOLD) { expect(isPlusPageWithheld(p, {}), p).toBe(true); expect(isPlusPageWithheld(p, { preview: true }), p).toBe(false); }
        for (const p of FREE) expect(isPlusPageWithheld(p, {}), p).toBe(false);
        // launched: the Plus gate's business (isPlusGatedPage), not this one's
        for (const p of SOLD) expect(isPlusPageWithheld(p, { flagOverrides: { 'gop-plus': true } }), p).toBe(false);
    });
    test("a visitor gets the site's 404 at their address (pages/404.astro, never cached); the free pages render", async () => {
        const go = async (path: string) => {
            const seen: (string | undefined)[] = [];
            const url = new URL(`https://gameonpaper.com${path}`);
            const ctx = { url, request: new Request(url), locals: {}, cookies: { get: () => undefined }, clientAddress: '127.0.0.1' } as any;
            const res = await (onRequest as any)(ctx, async (to?: string) => { seen.push(to); return new Response('page', { headers: { 'Cache-Control': 'public, max-age=60' } }); }) as Response;
            return { to: seen[0], status: res.status };
        };
        for (const p of SOLD) { const r = await go(p); expect(r.to, p).toBe('/404'); }
        for (const p of FREE) { const r = await go(p); expect(r.to, p).toBeUndefined(); }
    });
});

describe('the Header', () => {
    const links = async (league: BasketballLeague, locals: Record<string, unknown> = {}) => {
        const html = await container.renderToString(Header, { request: new Request(`https://gameonpaper.com/${league}`), locals: { league, ...locals } as any });
        return new Map([...html.matchAll(/<a href="([^"]*)"[^>]*class="dropdown-item"[^>]*>([^<]*)</g), ...html.matchAll(/<a class="dropdown-item" href="([^"]*)"[^>]*>([^<]*)</g)].map((m) => [m[1].replace(/&amp;/g, '&'), m[2]]));
    };
    test('a visitor has no entry for a Plus page, and the impact board is named for BPM', async () => {
        const nba = await links('nba');
        expect(nba.get('/nba/leaderboards?board=impact')).toBe('Impact (BPM)');
        expect(nba.get('/nba/leaderboards?board=teams&group=ratings')).toBe('Team Ratings');
        expect([...nba.keys()].filter((h) => isPlusPageWithheld(h, {}) || h.includes('lineups'))).toEqual([]);
        const mbb = await links('mbb');
        expect(mbb.has('/mbb/leaderboards?board=impact')).toBe(false);
        expect(mbb.has('/mbb/leaderboards?board=teams&group=ratings')).toBe(true);
        expect([...nba.values(), ...mbb.values()].join()).not.toContain('Plus');
    });
    test('a preview viewer keeps every entry', async () => {
        const nba = await links('nba', { preview: true });
        expect(nba.get('/nba/leaderboards?board=impact')).toBe('Impact (RAPM, SPM, BPM)');
        expect(nba.has('/nba/leaderboards?board=lineups')).toBe(true);
        expect((await links('mbb', { preview: true })).has('/mbb/leaderboards?board=impact')).toBe(true);
    });
});

describe('the leaderboards', () => {
    const board = async (lg: BasketballLeague, query = '') => {
        // the board's own options (conference, class, spread chart) are their tests' business
        const flagOverrides = { ...bballOnly('bball-leaderboards-v2'), 'leaderboard-class-filter': false };
        const A = { params: {}, url: new URL(`https://gameonpaper.com/${lg}/leaderboards${query}`), locals: { flagOverrides }, cache: { set: vi.fn() }, response: { headers: new Headers() } } as any;
        const data = await prepareLeaderboards(A, lg);
        return { data, html: await container.renderToString(BasketballLeaderboardsRoute, { props: { data }, locals: { league: lg, flagOverrides } as any }) };
    };
    const boards = (html: string) => [...(html.match(/<select id="lb-board"[\s\S]*?<\/select>/)?.[0] ?? '').matchAll(/<option[^>]*>([^<]*)</g)].map((m) => m[1]);
    test("the NBA's: BPM alone, no word of Plus, and no board a visitor cannot open", async () => {
        const { data, html } = await board('nba');
        expect(data.spec.cols.map((c) => c.key)).toEqual(['gp', 'min', 'off_poss', 'def_poss', 'obpm', 'dbpm', 'bpm']);
        expect(boards(html)).toEqual(['Impact (BPM)', 'Teams', 'Recent Form']);
        expect(html).not.toContain('id="lb-impact"');
        const page = html.slice(html.indexOf('id="leaderboards"'));
        expect(page).not.toMatch(/GoP Plus|\(Plus\)|RAPM|pricing/);
        expect(html.match(/<meta name="description" content="([^"]*)"/)?.[1]).not.toMatch(/RAPM|WAR|lineups/);
    });
    test('college opens on the teams board, and reads nothing else', async () => {
        const { data, html } = await board('mbb', '?season=2026');
        expect(data.controls.board).toBe('teams');
        expect(boards(html)).toEqual(['Teams', 'Recent Form']);
        expect(new Set(reads)).toEqual(new Set(['mbb:team_season_rates']));
    });
});

describe('the sitemap', () => {
    test('lists the open pages of each league, and none a visitor cannot open', async () => {
        for (const f of ['bball-playoff-picture', 'bball-best-games', 'bball-conferences', 'bball-bracketology', 'bball-daily', 'bball-nba-cup']) FLAGS[f] = 'on';
        const { GET } = await import('../../src/pages/sitemap.xml');
        const xml = await ((GET as any)({}) as Response).text();
        const urls = [...xml.matchAll(/<loc>https:\/\/gameonpaper\.com(\/(?:w?nba|[mw]bb)(?:\/[^<]*)?)<\/loc>/g)].map((m) => m[1]);
        expect(urls).toEqual(expect.arrayContaining(['/nba', '/nba/standings', '/nba/leaderboards', '/nba/daily', '/wnba/standings', '/mbb/conferences', '/mbb/bracketology', '/wbb/best-games']));
        expect(urls.filter((u) => u.includes('?') || isPlusPageWithheld(u, {}) || /\/(lineups|shots|cup|standings|daily)$/.test(u))).toEqual(['/nba/daily', '/nba/standings', '/wnba/daily', '/wnba/standings']);
        expect(new Set(urls).size).toBe(urls.length);
    });
});

describe("basketball's prediction pages", () => {
    test("open with their own log while football's tracker is still in preview", () => {
        FLAGS['prediction-tracker'] = 'preview'; FLAGS['bball-prediction-log'] = 'on'; FLAGS['bball-pregame-projection'] = 'on';
        for (const lg of ['nba', 'wnba', 'mbb', 'wbb'] as const) { expect(predictionTrackerEnabled(lg, {}), lg).toBe(true); expect(predictionTrackerPublic(lg, {}), lg).toBe(true); }
        for (const lg of ['cfb', 'nfl'] as const) { expect(predictionTrackerEnabled(lg, {}), lg).toBe(false); expect(predictionTrackerPublic(lg, {}), lg).toBe(false); }
        // never where the pregame number itself is hidden
        FLAGS['bball-pregame-projection'] = 'preview';
        expect(predictionTrackerEnabled('nba', {})).toBe(false);
    });
});
