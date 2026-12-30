// ACC-2026-0118: with 'leaderboard-class-filter' off, the boards a class filter touches render byte for byte as main's,
// ?class=fr included (the parameter is never read). The snapshots in __class_filter_byte_identity__/ were written by
// main's code (4c1a33411), before the flag existed, from the same real rows (fixtures/README.md, class-filter-boards);
// this file imports nothing the change added, so it runs unchanged on both. The CFB board snapshots were rewritten by
// #567, when 'leaderboard-consistency' went public: the diff is its five columns, menu entries and glossary help. The
// board's 'weekly-leaders' Week select is absent here only because this file's fetch mock returns no week rows.
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });

type Row = Record<string, any>;
const FX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/class-filter-boards.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;
const TABLES: Record<string, Row[]> = {
    'mbb:shot_quality_season:2027': FX.mbbPoe2027, 'mbb:ncaa_rapm:2026': FX.mbbImpact2026,
};
const eq = (x: unknown, v: string) => x != null && (String(x) === v || (v.trim() !== '' && Number(x) === Number(v)));
function serve(schema: string, table: string, query: Record<string, string>): Row[] {
    const rows = TABLES[`${schema}:${table}:${query.season}`];
    if (!rows) throw new Error(`no capture for ${schema}:${table}:${query.season}`);
    const filters = Object.entries(query).filter(([k]) => !['season', 'select', 'order', 'limit', 'estimand'].includes(k));
    return rows.filter((r) => filters.every(([k, v]) => (k.endsWith('__gte') ? Number(r[k.slice(0, -5)]) >= Number(v) : eq(r[k], v)))).slice(0, Number(query.limit ?? 1000));
}
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: async (lg: string, table: string, query: Record<string, string>) => serve(lg, table, query),
    retrieveRowsFrom: async (src: { schema: string }, table: string, query: Record<string, string>) => serve(src.schema, table, query),
    retrievePlayerSummaries: async (_s: number, _c: string, _t: unknown, sortBy: string, ascending: boolean, limit: number) => {
        const n = (p: Row) => (p[sortBy] == null ? null : Number(p[sortBy]));
        return FX.cfbPassing2026.toSorted((a, b) => {
            const x = n(a), y = n(b);
            if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
            return ascending ? x - y : y - x;
        }).slice(0, limit);
    },
    retrieveSeasonConferences: async () => [],
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => FX.mbbRosters2027.map((r) => ({ person_id: Number(r.athlete_id), player_name: r.full_name })),
}));
vi.mock('../src/resources/weeklyLeaders', async (orig) => ({ ...(await orig<typeof import('../src/resources/weeklyLeaders')>()), retrieveWeeks: async () => [] }));

import { prepareLeaderboards } from '../src/routes/basketball/leaderboards';
import BasketballLeaderboardsRoute from '../src/components/routes/BasketballLeaderboardsRoute.astro';

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const BB = { 'bball-site-pages': false, 'bball-leaderboards-v2': true, 'bball-war-boards': true, 'leaderboard-class-filter': false, 'bball-metric-help': false, 'bball-spread-chart': false, 'bball-starred-players': false, 'bball-conferences': false, 'bball-save-image': false, 'bball-lineup-finder': false, 'bball-blended-rating': false, 'bball-team-history': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'bball-all-time': false, 'bball-college-coaches': false };
async function mbb(query: string) {
    const A = { params: {}, url: new URL(`https://gameonpaper.com/mbb/leaderboards${query}`), locals: { preview: true, flagOverrides: BB }, cache: { set: vi.fn() }, response: { headers: new Headers() } } as any;
    const data = await prepareLeaderboards(A, 'mbb');
    // the component reads its own flags too ('bball-metric-help'): the same overrides, so only the class flag is under test
    return container.renderToString(BasketballLeaderboardsRoute, { props: { data }, locals: renderLocals({ league: 'mbb', preview: true, flagOverrides: BB }) });
}
async function cfb(metric: string, query: string, locals: Record<string, unknown>) {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2026, category: 'passing', metric },
        request: new Request(`https://gameonpaper.com/year/2026/players/passing${query}`),
        locals: { league: 'cfb', ...locals } as any,
    });
}

describe("flag off: the boards are byte for byte main's, ?class=fr included", () => {
    test('MBB 2027 Points over expected, all players', async () => {
        await expect(normalize(await mbb('?season=2027&board=poe&qualified=all&class=fr'))).toMatchFileSnapshot('./__class_filter_byte_identity__/mbb-2027-poe-all.html');
    });
    test('MBB 2026 Impact, qualified', async () => {
        await expect(normalize(await mbb('?season=2026&class=fr'))).toMatchFileSnapshot('./__class_filter_byte_identity__/mbb-2026-impact.html');
    });
    for (const metric of ['EPAplay', 'dropbacks']) {
        test(`CFB 2026 passing ?sort=${metric}, anonymous viewer`, async () => {
            // 'metric-help-above' is public, so the public render turns it off by override (it moves every header's "?");
            // so is 'cfb-conference-ladder' (the college header's Conferences entry)
            await expect(normalize(await cfb(metric, `?sort=${metric}&class=fr`, { flagOverrides: { 'leaderboard-class-filter': false, 'metric-help-above': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } }))).toMatchFileSnapshot(`./__class_filter_byte_identity__/cfb-2026-passing-${metric}.html`);
        });
        test(`CFB 2026 passing ?sort=${metric}, preview viewer with the flag overridden off`, async () => {
            await expect(normalize(await cfb(metric, `?sort=${metric}&class=fr`, { preview: true, flagOverrides: { 'glossary-term-pages': false, 'print-export': false, 'leaderboards-v2': false, 'leaderboard-class-filter': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false, 'usage-leaderboard': false, 'football-count-grouping': false } }))).toMatchFileSnapshot(`./__class_filter_byte_identity__/preview-cfb-2026-passing-${metric}.html`);
        });
    }
});
