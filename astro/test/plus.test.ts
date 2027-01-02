/**
 * Game on Paper Plus ('gop-plus', preview): the entitlement (a `plus` row in Pro's entitlement model; every Pro tier
 * includes Plus; a Plus row opens nothing under /pro), the /plus namespace gate, the CSV exports, the saved teams,
 * the fourth-down decision history, the Plus pricing card and the flag-off render. In-memory KV; the processor's
 * payload is a committed fixture (fixtures/game-401729745.json.gz); nothing reaches a network.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

const secrets = vi.hoisted((): Record<string, string> => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret', PYTHON_HTTP_TOKEN: 'test', SDV_AUTH_TOKEN: 'test' }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const GAME_ID = '401729745';
const EMPTY_ID = '401000001';
const FOURTH_DOWN_FIXTURE = vi.hoisted(() => [
    { game_id: 401, week: 1, seasonType: 2, game_play_number: 50, period: 2, 'clock.displayValue': '1:10', 'start.distance': 3, 'start.yardsToEndzone': 38,
      'start.pos_score_diff': 0, def_pos_team_id: 99, 'start.def_pos_team.name': 'Opponent U', text: 'Punt for 38 yards', fourth_down_recommendation: 'go',
      go_wp: 0.62, fg_wp: 0.55, punt_wp: 0.58, punt: true },
    { game_id: 401, week: 1, seasonType: 2, game_play_number: 70, period: 4, 'clock.displayValue': '9:00', 'start.distance': 1, 'start.yardsToEndzone': 2,
      'start.pos_score_diff': 7, def_pos_team_id: 99, 'start.def_pos_team.name': 'Opponent U', text: 'QB sneak for 1 yard, TOUCHDOWN', fourth_down_recommendation: 'go',
      go_wp: 0.95, fg_wp: 0.93, punt_wp: null, rush: true },
]);
// four rows of the Data API's nfl/team_tendencies, season 2025, as served 2026-12-07 (the board's columns only);
// Denver sorts first by name and last by go rate, so the board's order is the go-rate sort, not the alphabetical one
const NFL_BOARD_FIXTURE = vi.hoisted(() => [
    { pos_team_id: 12, pos_team: 'Kansas City Chiefs', fourth_decisions: 123, go_rate: 0.2601626016260163, fourth_agreement_rate: 0.6991869918699187,
      go_rate_when_model_says_go: 0.463768115942029, fourth_wp_left_per_decision: 0.5369654322020023, fourth_wp_left: 66.04674816084629 },
    { pos_team_id: 17, pos_team: 'New England Patriots', fourth_decisions: 136, go_rate: 0.20588235294117646, fourth_agreement_rate: 0.7132352941176471,
      go_rate_when_model_says_go: 0.4153846153846154, fourth_wp_left_per_decision: 0.36786900435977693, fourth_wp_left: 50.030184592929665 },
    { pos_team_id: 21, pos_team: 'Philadelphia Eagles', fourth_decisions: 128, go_rate: 0.1953125, fourth_agreement_rate: 0.75,
      go_rate_when_model_says_go: 0.43636363636363634, fourth_wp_left_per_decision: 0.29413585045226986, fourth_wp_left: 37.64938885789054 },
    { pos_team_id: 7, pos_team: 'Denver Broncos', fourth_decisions: 140, go_rate: 0.15714285714285714, fourth_agreement_rate: 0.6,
      go_rate_when_model_says_go: 0.24242424242424243, fourth_wp_left_per_decision: 0.5799059930291901, fourth_wp_left: 81.18683902408661 },
]);
// three made-up FBS rows in the college board's shape ('cfb-plus-fourth-downs', resources/sdv.ts retrieveCfbFourthDowns:
// team_summaries keys plus team_tendencies columns; the real 2025 rows are test/fixtures/cfb-fourth-downs-tendencies-2025.json);
// Alabama sorts first by name and second by go rate, and Auburn, with no graded decision, is off the board
const CFB_BOARD_FIXTURE = vi.hoisted(() => [
    { team_id: 333, pos_team_id: 333, pos_team: 'Alabama', conference: 'SEC', fourth_decisions: 75, go_rate: 0.2, fourth_agreement_rate: 0.6533333333333333,
      go_rate_when_model_says_go: 0.4642857142857143, fourth_wp_left_per_decision: 0.4421, fourth_wp_left: 33.1575 },
    { team_id: 2483, pos_team_id: 2483, pos_team: 'Oregon', conference: 'Big Ten', fourth_decisions: 64, go_rate: 0.296875, fourth_agreement_rate: 0.75,
      go_rate_when_model_says_go: 0.6551724137931034, fourth_wp_left_per_decision: 0.3012, fourth_wp_left: 19.2768 },
    { team_id: 2, pos_team_id: 2, pos_team: 'Auburn', conference: 'SEC', fourth_decisions: 0, go_rate: null, fourth_agreement_rate: null,
      go_rate_when_model_says_go: null, fourth_wp_left_per_decision: null, fourth_wp_left: 0 },
]);
const sdvCalls = vi.hoisted(() => [] as unknown[][]);
const PAYLOAD = gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString();
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // the NFL rows keep only the keys and the requested columns, as the Data API's select does, so a board column the
    // page forgets to request renders empty and fails the board's cell checks
    retrieveTeamTendencies: async ({ season, league = 'cfb', columns = [] }: { season: number; league?: string; columns?: string[] }) => (
        sdvCalls.push(['team_tendencies', season, league]), league === 'nfl'
            ? (season === 2025 ? NFL_BOARD_FIXTURE.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => ['pos_team_id', 'pos_team', ...columns].includes(k)))) : [])
            : season === 2014 ? [] : [{ pos_team_id: 2, pos_team: 'Auburn' }, { pos_team_id: 12, pos_team: 'Arizona' }, { pos_team_id: 333, pos_team: 'Alabama' }]),
    retrieveCfbFourthDowns: async (season: number) => (sdvCalls.push(['cfb_fourth_downs', season]), season === 2025 ? CFB_BOARD_FIXTURE : []),
    retrieveTeamFourthDowns: async (season: number, team: string, league = 'cfb') => {
        sdvCalls.push(['fourth_downs', season, team, league]);
        return season === 2025 && team === (league === 'nfl' ? '12' : '333') ? FOURTH_DOWN_FIXTURE : null;
    },
}));
// the export asks the way the game page asks (routes/game.ts retrieveProcessedGameAsPage): ESPN's header, then the processor
// a recent final by default (the game page processes it); tests swap in other states and put this back
const FINAL_COMP = vi.hoisted(() => ({ date: new Date(Date.now() - 3_600_000).toISOString(), status: { type: { completed: true, name: 'STATUS_FINAL' } } }));
const espn = vi.hoisted(() => ({ comp: null as any }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => ({ page: espn.comp ? { gamepackageJSON: { header: { competitions: [espn.comp] } } } : null, regressed: false }),
}));
const procCalls = vi.hoisted(() => [] as unknown[][]);
const sdvFetches = vi.hoisted(() => [] as string[]);
// on only inside the retrieveTeamFourthDowns test: elsewhere a Data API fetch is still an unexpected one
const sdvStub = vi.hoisted(() => ({ on: false }));
vi.mock('../src/resources/python', async (orig) => {
    const m = await orig<typeof import('../src/resources/python')>();
    return { ...m, retrieveProcessedGame: (...a: Parameters<typeof m.retrieveProcessedGame>) => { procCalls.push(a); return m.retrieveProcessedGame(...a); } };
});
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        // the Data API (the real retrieveTeamFourthDowns): record the URL, answer an empty page
        if (sdvStub.on && String(url).startsWith('https://data.sportsdataverse.org/')) {
            sdvFetches.push(String(url));
            return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        // EMPTY_ID: the same game processed with no plays yet (a real export path that yields no file)
        if (String(url).includes(`/cfb/${EMPTY_ID}/process`)) {
            const empty = { ...JSON.parse(PAYLOAD), plays: [], scoringPlays: [] };
            return new Response(JSON.stringify(empty), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (!String(url).includes(`/cfb/${GAME_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(PAYLOAD, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));

import { memEnv, PRO_BUCKET, SESSION } from './helpers/memKV';
import { isPlusGatedPage, onRequest } from '../src/middleware';
import { skipsCache } from '../src/utils/cacheKey';
import { FLAGS, isFeatureEnabled, isFlagLive } from '../src/utils/features';
import { TERMS_VERSION } from '../src/utils/legalPages';
import { ADMIN_COOKIE, mintAdminCookie } from '../src/utils/adminSession';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { activeEntitlement, activeStoredEntitlement, hasPlus, mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { csvCell, toCsv } from '../src/utils/csv';
import { builderTeamAxis, isPlusBuilderMetric } from '../src/utils/chartBuilder';
import { CHART_PRESETS, presetUrl } from '../src/utils/chartPresets';
import { METRIC_YEAR, SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS } from '../src/utils/constants';
import { BOX_CSV_COLUMNS, playerSectionLocked, boxCsv, isPlusTeamBoardPath, PLUS_NFL_TEAM_BOARDS, PLUS_TEAM_BOARDS, parseSavedTeams, PLAYS_CSV_COLUMNS, playsCsv, plusCardItems, plusGatedPageNames, plusNextValue, plusPrices, plusReturnPath, PLUS_NEXT_COOKIE, SAVED_TEAMS_MAX, signInLanding } from '../src/utils/plus';
import { flaggedTeamCategories } from '../src/routes/leaderboards';
import { shouldInvertSortForMetric } from '../src/utils/misc';
import { clearPlusViewerMemo, createLoginToken, proSignInResponse, redeemLoginSession } from '../src/resources/pro';
import { claimExport, exportQuotaKey, PLUS_EXPORTS_PER_DAY, readSavedState, readSavedTeams, refundExport, writeSavedTeams } from '../src/resources/plus';
import { processorRead } from '../src/routes/game';
import { retrieveProcessedGame } from '../src/resources/python';
import { applyFilters, parseFilters, toDecision, totals, type FourthDownRow } from '../src/utils/fourthDownHistory';

const DAY = 86_400_000;
const soon = () => new Date(Date.now() + 30 * DAY).toISOString();
const plusRow = () => ({ tier: 'plus', expires: soon() });
const proRow = () => ({ tier: 'analyst', expires: soon() });

beforeEach(async () => {
    espn.comp = FINAL_COMP;
    SESSION.m.clear();
    clearPlusViewerMemo();  // a fresh isolate: each test writes KV directly, which the per-isolate copy cannot see
    PRO_BUCKET.m.clear();
    PRO_BUCKET.lag = 0;
    await SESSION.put('pro:ent:fan@example.com', JSON.stringify(plusRow()));
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(proRow()));
    await SESSION.put('pro:ent:lapsed@example.com', JSON.stringify({ tier: 'plus', expires: new Date(Date.now() - DAY).toISOString() }));
});
// The gate's redirect contract is pinned with 'plus-teasers' off (a preview cookie would turn it on); the teaser has its
// own tests below and in plusTeasers.render.test.ts
beforeEach(() => { FLAGS['plus-teasers'] = 'off'; });
afterEach(() => { FLAGS['pro'] = 'preview'; FLAGS['gop-plus'] = 'preview'; FLAGS['plus-teasers'] = 'preview'; FLAGS['chart-builder-players'] = 'preview'; FLAGS['bball-site-pages'] = 'preview'; FLAGS['nfl-site-pricing'] = 'preview'; });

async function run(path: string, opts: { preview?: boolean; email?: string; method?: string; admin?: boolean } = {}) {
    const cookies = [
        opts.preview ? `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}` : null,
        opts.email ? `${PRO_COOKIE}=${await mintProCookie(opts.email, 'pro-secret')}` : null,
        opts.admin ? `${ADMIN_COOKIE}=${await mintAdminCookie('test-secret')}` : null,
    ].filter(Boolean).join('; ');
    const locals: Record<string, any> = {};
    let rewrittenTo: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { method: opts.method ?? 'GET', headers: cookies ? { cookie: cookies } : {} }),
        locals,
        cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
    return { res, locals, rewrittenTo };
}

// where a gated board sends a reader without Plus: the league's copy of /pricing (ACC-2026-0390), the site's for
// college football and for basketball while 'bball-site-pages' is off
const plusCardFor = (path: string, bballCopies = true) => {
    const lg = /^\/(nfl|nba|wnba|mbb|wbb)\//.exec(path)?.[1];
    return !lg || (lg !== 'nfl' && !bballCopies) ? '/pricing#plus' : `/${lg}/pricing#plus`;
};

describe('per-subscriber billing pages stay out of the cache', () => {
    test('/account (any trailing slash) and /billing/* are no-store even when public; /pricing is not', async () => {
        for (const path of ['/account', '/account/', '/billing/portal', '/billing/checkout']) {
            expect((await run(path, { email: 'fan@example.com' })).res.headers.get('cache-control'), path).toBe('no-store');
        }
        expect((await run('/accounts')).res.headers.get('cache-control')).toBeNull();
    });

    test('sign-in, account, billing and /plus pages are kept out of search results; what a buyer reads first is not', async () => {
        FLAGS['gop-plus'] = 'on';
        FLAGS['pro'] = 'on';
        const robots = async (path: string) => (await run(path, { email: 'coach@example.edu' })).res.headers.get('x-robots-tag');
        for (const path of ['/pro/login', '/pro/auth', '/account', '/account/email', '/billing/portal', '/plus', '/plus/fourth-downs']) expect(await robots(path), path).toBe('noindex');
        for (const path of ['/pricing', '/pro/methodology', '/year/2025/teams/drive-efficiency', '/']) expect(await robots(path), path).toBeNull();
    });
});

describe('the entitlement', () => {
    test('a plus row is a stored entitlement with Plus, never a Pro entitlement', () => {
        const row = plusRow();
        expect(activeStoredEntitlement(row)).toMatchObject({ tier: 'plus' });
        expect(activeEntitlement(row)).toBeNull();
        expect(hasPlus(activeStoredEntitlement(row))).toBe(true);
        // every Pro tier includes Plus
        for (const tier of ['analyst', 'pro', 'program', 'agency']) {
            expect(hasPlus(activeStoredEntitlement({ tier, expires: soon() })), tier).toBe(true);
            expect(activeEntitlement({ tier, expires: soon() }), tier).toMatchObject({ tier });
        }
        // unknown, expired or malformed rows are nothing
        expect(activeStoredEntitlement({ tier: 'platinum', expires: soon() })).toBeNull();
        expect(activeStoredEntitlement({ tier: 'plus', expires: new Date(Date.now() - 1).toISOString() })).toBeNull();
        expect(activeStoredEntitlement({ tier: 'plus' })).toBeNull();
        expect(hasPlus(null)).toBe(false);
    });
});

describe("the basketball copies of the site's pages ('bball-site-pages', utils/sitePages.ts)", () => {
    const COPIES = ['/nba/glossary', '/wnba/about', '/mbb/data-sources', '/wbb/changelog', '/nba/changelog/2026-10-28'];
    test('the flag off: every copy is the 404, even for a preview viewer; on, the copies open', async () => {
        FLAGS['bball-site-pages'] = 'off';
        for (const p of [...COPIES, '/nba/pricing']) expect((await run(p, { preview: true })).rewrittenTo, p).toBe('/404');
        FLAGS['bball-site-pages'] = 'preview';
        for (const p of COPIES) expect((await run(p, { preview: true })).rewrittenTo, p).toBeUndefined();
        for (const p of COPIES) expect((await run(p)).rewrittenTo, p).toBe('/404'); // no preview cookie
    });
});

describe("the NFL's copy of /pricing ('nfl-site-pricing', utils/sitePages.ts)", () => {
    test('the flag off: /nfl/pricing is the 404 even in preview, and an NFL board sends a reader to /pricing; on, its copy', async () => {
        FLAGS['nfl-site-pricing'] = 'off';
        expect((await run('/nfl/pricing', { preview: true })).rewrittenTo).toBe('/404');
        const board = '/nfl/year/2025/teams/turnover-luck';
        expect((await run(board, { preview: true })).res.headers.get('Location')).toBe('/pricing#plus');
        // the NFL's glossary and about copies do not wait on it
        expect((await run('/nfl/glossary', { preview: true })).rewrittenTo).toBeUndefined();
        FLAGS['nfl-site-pricing'] = 'preview';
        expect((await run('/nfl/pricing', { preview: true })).rewrittenTo).toBeUndefined();
        expect((await run(board, { preview: true })).res.headers.get('Location')).toBe('/nfl/pricing#plus');
        expect((await run('/nfl/pricing')).rewrittenTo).toBe('/404'); // no preview cookie
    });

    test("an admin who opened the copy with ?flags= keeps the overrides on the redirect; the site's /pricing is unchanged", async () => {
        const board = '/nfl/year/2025/teams/turnover-luck?admin_view=live&flags=gop-plus:on,nfl:on,nfl-turnover-luck:on';
        const r = await run(`${board},nfl-site-pricing:on`, { admin: true });
        const copy = r.res.headers.get('Location')!;
        expect(copy.startsWith('/nfl/pricing?')).toBe(true);
        expect(copy).toContain('admin_view=live');
        expect(copy).toContain('nfl-site-pricing%3Aon');
        expect(copy.endsWith('#plus')).toBe(true);
        expect((await run(board, { admin: true })).res.headers.get('Location')).toBe('/pricing#plus');
    });
});

describe('the /plus gate', () => {
    test("flag off: /plus/** is the site's 404 even for a subscriber, and Pro's gate is unchanged", async () => {
        for (const p of ['/plus', '/plus/fourth-downs', '/plus/api/teams', `/plus/export/cfb/${GAME_ID}/plays.csv`]) {
            expect((await run(p, { email: 'fan@example.com' })).rewrittenTo, p).toBe('/404');
        }
        // a league's copy of /pricing (utils/sitePages.ts) answers to the same gate
        for (const p of ['/pricing', '/nfl/pricing', '/nba/pricing', '/pro/login']) expect((await run(p)).rewrittenTo, p).toBe('/404');
    });

    test('a Plus row opens /plus, with locals.plus resolved and no-store', async () => {
        const { res, locals, rewrittenTo } = await run('/plus', { preview: true, email: 'fan@example.com' });
        expect(rewrittenTo).toBeUndefined();
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(locals.plus).toMatchObject({ email: 'fan@example.com', tier: 'plus' });
    });

    test('a Pro row includes Plus', async () => {
        const { locals, rewrittenTo } = await run('/plus/fourth-downs', { preview: true, email: 'coach@example.edu' });
        expect(rewrittenTo).toBeUndefined();
        expect(locals.plus).toMatchObject({ tier: 'analyst' });
    });

    test('a Plus row opens nothing under /pro (no entitlement bypass)', async () => {
        for (const p of ['/pro', '/pro/players/1', '/pro/compare']) {
            const { res, locals } = await run(p, { preview: true, email: 'fan@example.com' });
            expect(res.status, p).toBe(302);
            expect(res.headers.get('Location'), p).toBe('/pricing');
            expect(locals.pro, p).toBeNull();
        }
        for (const p of ['/pro/export', '/pro/file/pro/2026/players/1.pdf']) {
            expect((await run(p, { preview: true, email: 'fan@example.com' })).res.status, p).toBe(403);
        }
    });

    test('no entitlement: pages and downloads go to the Plus card, the API answers 401; nothing is cacheable', async () => {
        for (const email of [undefined, 'lapsed@example.com', 'nobody@example.com']) {
            for (const p of ['/plus', '/plus/fourth-downs', `/plus/export/cfb/${GAME_ID}/plays.csv`]) {
                const { res, locals } = await run(p, { preview: true, email });
                expect(res.status, `${p} ${email}`).toBe(302);
                expect(res.headers.get('Location'), p).toBe(plusCardFor(p));
                expect(res.headers.get('Cache-Control'), p).toBe('no-store');
                expect(locals.plus ?? null, p).toBeNull();
            }
            const api = await run('/plus/api/teams', { preview: true, email });
            expect(api.res.status).toBe(401);
            expect(api.res.headers.get('Cache-Control')).toBe('no-store');
        }
        // a forged cookie for a subscriber's address is no entitlement
        const forged = await mintProCookie('fan@example.com', 'wrong-secret');
        const ctx: any = {
            request: new Request('https://gameonpaper.com/plus/api/teams', { headers: { cookie: `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}; ${PRO_COOKIE}=${forged}` } }),
            locals: {}, cache: { set: () => {} }, redirect: () => new Response(null),
        };
        expect((await (onRequest as any)(ctx, async () => new Response('ok'))).status).toBe(401);
    });

    test("'gop-plus' opens /pricing and the shared sign-in while 'pro' is off, and nothing else under /pro", async () => {
        FLAGS['pro'] = 'off';
        for (const p of ['/pricing', '/nfl/pricing', '/nba/pricing', '/pro/login', '/pro/auth', '/pro/logout', '/pro/google', '/pro/google/callback']) {
            expect((await run(p, { preview: true })).rewrittenTo, p).toBeUndefined();
        }
        for (const p of ['/pro', '/pro/methodology', '/pro/players/1']) {
            expect((await run(p, { preview: true, email: 'coach@example.edu' })).rewrittenTo, p).toBe('/404');
        }
        FLAGS['gop-plus'] = 'off';
        for (const p of ['/pricing', '/nfl/pricing', '/nba/pricing', '/pro/login', '/pro/google', '/pro/google/callback']) expect((await run(p, { preview: true })).rewrittenTo, p).toBe('/404');
    });

    test("basketball Season Search (ACC-2026-0360): the site's 404 unless its league and 'bball-season-search' are on", async () => {
        // no preview: the league namespace and the flag are both off
        expect((await run('/nba/search/seasons?pts=2000')).rewrittenTo).toBe('/404');
        const was = FLAGS['bball-season-search'];
        try {
            FLAGS['bball-season-search'] = 'off';
            expect((await run('/wbb/search/seasons', { preview: true })).rewrittenTo).toBe('/404');
        } finally { FLAGS['bball-season-search'] = was; }
        // both on for a preview viewer: a Plus page, so the gate answers (to the Plus card, uncached) instead of the 404
        const gated = await run('/wbb/search/seasons', { preview: true });
        expect(gated.res.status).toBe(302);
        expect(gated.res.headers.get('Location')).toBe(plusCardFor('/wbb/search/seasons'));
        expect(gated.res.headers.get('Cache-Control')).toBe('no-store');
    });

    test("the basketball all-time boards (ACC-2026-0360): the site's 404 unless their league and 'bball-all-time' are on; then a Plus page as football's", async () => {
        // no preview: the league namespace and the flag are both off
        expect((await run('/nba/all-time/players/pts')).rewrittenTo).toBe('/404');
        const was = FLAGS['bball-all-time'];
        try {
            FLAGS['bball-all-time'] = 'off';
            for (const p of ['/wbb/all-time/players/pts_pg', '/nba/all-time', '/wnba/all-time/players/nope']) {
                expect((await run(p, { preview: true })).rewrittenTo, p).toBe('/404');
            }
        } finally { FLAGS['bball-all-time'] = was; }
        // both on for a preview viewer: the gate answers as on football's all-time boards (to the Plus card, uncached; the
        // teaser has its own test below), and a subscriber gets the page
        for (const p of ['/wbb/all-time/players/pts_pg', '/all-time/players/passing']) {
            const gated = await run(p, { preview: true });
            expect(gated.res.status, p).toBe(302);
            expect(gated.res.headers.get('Location'), p).toBe(plusCardFor(p));
            expect(gated.res.headers.get('Cache-Control'), p).toBe('no-store');
            const fan = await run(p, { preview: true, email: 'fan@example.com' });
            expect(fan.rewrittenTo, p).toBeUndefined();
            expect(fan.locals.plus, p).toMatchObject({ email: 'fan@example.com' });
        }
    });

    test('Team Leaders gates paid metrics, resolves subscribers on free seasons and keeps downloads private', async () => {
        FLAGS['plus-teasers'] = 'preview';
        for (const prefix of ['', '/nfl']) {
            const free = prefix + '/leaders/teams?season=2025&sort=play_stuffed_off_rush';
            const paid = prefix + '/leaders/teams?season=2025&sort=line_yards_off_rush';
            expect((await run(free, { preview: true })).res.status).toBe(200);
            for (const email of ['fan@example.com', 'coach@example.edu']) {
                for (const path of [paid, free]) {
                    const result = await run(path, { preview: true, email });
                    expect(result.locals.plus?.email).toBe(email);
                    expect(result.res.headers.get('Cache-Control')).toContain('no-store');
                }
            }
            for (const email of [undefined, 'lapsed@example.com']) {
                const result = await run(paid, { preview: true, email });
                expect(result.res.status).toBe(302);
                expect(result.locals.plusTeaser).toBeFalsy();
                expect((await run('/plus/export/' + (prefix ? 'nfl' : 'cfb') + '/team-seasons.csv', { preview: true, email })).res.status).not.toBe(200);
            }
        }
    });

    test('a public page pays no KV read and gets no locals.plus', async () => {
        expect((await run('/', { preview: true, email: 'fan@example.com' })).locals.plus).toBeUndefined();
    });
});

describe('the public pages Plus gates', () => {
    const GATED = ['/year/2025/teams/drive-efficiency', '/year/2025/teams/deserved-wins', '/year/2025/teams/position-defense/',
        '/search/seasons', '/nfl/search/seasons', '/all-time/players/passing', '/nfl/all-time/players/rushing'];
    const FREE = ['/year/2025/teams/offensive', '/year/2025/teams', '/year/2025/players/passing', '/plays'];

    test('the paths: three college team boards, the stat search and the all-time boards; nothing else', () => {
        for (const p of GATED) expect(isPlusGatedPage(p), p).toBe(true);
        for (const p of FREE) expect(isPlusGatedPage(p), p).toBe(false);
        // the NFL twins are Plus boards too (owner 2026-12-10); an NFL slug the NFL has no Plus board for is not
        expect(isPlusTeamBoardPath('/nfl/year/2025/teams/deserved-wins')).toBe(true);
        expect(isPlusTeamBoardPath('/nfl/year/2025/teams/offensive')).toBe(false);
    });

    test('the leaders boards (ACC-2026-0450): all-time and programs are Plus; one season, careers and a view that does not exist are free', () => {
        const gated = (url: string, locals: Record<string, unknown> = { preview: true }) => {
            const u = new URL(url, 'https://x.y');
            return isPlusGatedPage(u.pathname, locals, u.searchParams);
        };
        const PLUS = ['/leaders/teams', '/leaders/teams/', '/leaders/teams?sort=success_off_rush', '/leaders/teams?view=programs', '/leaders/teams?view=programs&season=2025',
            '/leaders/special-teams', '/leaders/special-teams?view=punting', '/coaches/pace?view=seasons', '/coaches/splits?view=seasons&sort=epa_per_rush'];
        // a season the page does not list falls back to its all-time board: 1999, and college punting before 2005
        const FALLBACK = ['/leaders/teams?season=1999', '/leaders/teams?season=x', '/leaders/special-teams?view=punting&season=2004'];
        const FREE_VIEWS = ['/leaders/teams?season=2025', '/leaders/special-teams?season=2004', '/leaders/special-teams?view=punting&season=2025', '/coaches/pace', '/coaches/splits',
            '/year/2025/coaches/splits', '/coaches/pace?view=careers', '/coaches/situations?view=seasons', '/coaches/toString?view=seasons', '/coaches/nope?view=seasons'];
        for (const p of ['', '/nfl']) {
            for (const url of [...PLUS, ...FALLBACK]) expect(gated(p + url), p + url).toBe(true);
            for (const url of FREE_VIEWS) expect(gated(p + url), p + url).toBe(false);
            // its flag off, each is a 404 or the free careers board
            for (const url of PLUS) expect(gated(p + url, { preview: true, flagOverrides: { 'team-leaders': false, 'special-teams-leaders': false, 'coach-all-time': false } }), p + url).toBe(false);
        }
        expect(gated('/nfl/leaders/teams', { preview: true, flagOverrides: { nfl: false } })).toBe(false);
    });

    test('the NFL boards: gated only with their own flag on; the public NFL categories and a CFB slug stay free', () => {
        const NFL = ['/nfl/year/2025/teams/turnover-luck', '/nfl/year/2025/teams/situational/'];
        const on = { flagOverrides: { 'nfl-turnover-luck': true, 'nfl-situational': true } };
        const off = { flagOverrides: { 'nfl-turnover-luck': false, 'nfl-situational': false } };
        for (const p of NFL) {
            expect(isPlusTeamBoardPath(p), p).toBe(true);
            expect(isPlusGatedPage(p, on), p).toBe(true);
            // flag off, the route is the site's 404 for everyone: Plus never sells a page that does not render
            expect(isPlusGatedPage(p, off), p).toBe(false);
        }
        for (const p of ['/nfl/year/2025/teams/luck', '/nfl/year/2025/teams/offensive', '/nfl/year/2025/teams/deserved-wins', '/year/2025/teams/turnover-luck']) {
            expect(isPlusGatedPage(p, on), p).toBe(false);
        }
        expect(plusGatedPageNames((f) => f in on.flagOverrides || FLAGS[f as keyof typeof FLAGS] === 'on'))
            .toContain('the Turnover Luck and Situational NFL team boards');
        expect(plusGatedPageNames((f) => f in off.flagOverrides ? false : FLAGS[f as keyof typeof FLAGS] === 'on').join(' ')).not.toContain('NFL team');
        // the boards on but the NFL site off: their route is a 404, so neither the gate nor the Plus copy sells them
        const nflOff = { flagOverrides: { ...on.flagOverrides, nfl: false } };
        for (const p of NFL) expect(isPlusGatedPage(p, nflOff), p).toBe(false);
        expect(plusGatedPageNames((f) => f in nflOff.flagOverrides ? nflOff.flagOverrides[f as keyof typeof nflOff.flagOverrides] : FLAGS[f as keyof typeof FLAGS] === 'on').join(' ')).not.toContain('NFL team');
    });

    test('the NFL twins of the college Plus boards: gated with their own flags on, named in the Plus copy and on /plus', () => {
        const flags = { 'nfl-defense-vs-position': true, 'nfl-deserved-wins': true, 'nfl-drive-efficiency': true };
        const on = { flagOverrides: flags };
        for (const c of ['position-defense', 'deserved-wins', 'drive-efficiency']) {
            expect(isPlusGatedPage(`/nfl/year/2025/teams/${c}`, on), c).toBe(true);
            expect(isPlusGatedPage(`/nfl/year/2025/teams/${c}`, { flagOverrides: {} }), c).toBe(false);
        }
        // the 2008 floor: before it the route is a 404, so Plus does not gate (or sell) it
        expect(isPlusGatedPage('/nfl/year/2007/teams/deserved-wins', on)).toBe(false);
        const names = plusGatedPageNames((f) => f in flags || FLAGS[f as keyof typeof FLAGS] === 'on').join(' ');
        for (const n of ['Position Defense', 'Deserved Wins', 'Drive Efficiency']) expect(names).toContain(n);
        // /plus lists the same NFL boards the copy names, from the one list
        const page = readFileSync(new URL('../src/pages/plus/index.astro', import.meta.url), 'utf8');
        expect(page).toContain('PLUS_NFL_TEAM_BOARDS.map((slug) => [slug, PLUS_NFL_TEAM_BOARD_NAMES[slug]]');
    });

    test('the college Turnover Luck board: gated only with its own flag on, and a flagged category of college only', () => {
        const p = '/year/2025/teams/turnover-luck';
        const on = { flagOverrides: { 'cfb-turnover-luck': true } };
        expect(isPlusTeamBoardPath(p)).toBe(true);
        expect(isPlusGatedPage(p, on)).toBe(true);
        expect(isPlusGatedPage(p, { flagOverrides: { 'cfb-turnover-luck': false } })).toBe(false);
        expect(flaggedTeamCategories('cfb', on as any)).toContain('turnover-luck');
        expect(flaggedTeamCategories('cfb', { flagOverrides: { 'cfb-turnover-luck': false } } as any)).not.toContain('turnover-luck');
        // the college flag does not open the NFL board, nor the NFL flag the college one
        expect(flaggedTeamCategories('nfl', { flagOverrides: { 'cfb-turnover-luck': true, 'nfl-turnover-luck': false } } as any)).not.toContain('turnover-luck');
        expect(isPlusGatedPage(p, { flagOverrides: { 'cfb-turnover-luck': false, 'nfl-turnover-luck': true } })).toBe(false);
        expect(plusGatedPageNames((f) => f in on.flagOverrides || FLAGS[f as keyof typeof FLAGS] === 'on').join(' ')).toMatch(/Turnover Luck college team boards?/);
    });

    test('the NFL boards are flagged categories of the nfl only, and sort with the better end first', () => {
        const locals = { flagOverrides: { 'nfl-turnover-luck': true, 'nfl-situational': true } } as any;
        expect(flaggedTeamCategories('nfl', locals)).toEqual(['turnover-luck', 'situational']);
        expect(flaggedTeamCategories('nfl', { flagOverrides: { 'nfl-turnover-luck': false, 'nfl-situational': false } } as any)).toEqual([]);
        expect(flaggedTeamCategories('cfb', locals)).not.toContain('turnover-luck');
        // ascending (lowest first) exactly where the producer's rank 1 is the lowest value
        const asc = (c: string, m: string) => shouldInvertSortForMetric(c, m);
        expect(['turnovers_off', 'expected_turnovers_off'].every((m) => asc('turnover-luck', m))).toBe(true);
        expect(['turnovers_def', 'turnover_margin', 'turnover_luck', 'turnover_luck_def'].some((m) => asc('turnover-luck', m))).toBe(false);
        expect(['early_down_EPA_def', 'third_down_success_def', 'red_zone_success_def', 'third_down_distance_off'].every((m) => asc('situational', m))).toBe(true);
        expect(['early_down_EPA_off', 'third_down_success_off', 'red_zone_success_off', 'third_down_distance_def'].some((m) => asc('situational', m))).toBe(false);
    });

    test("while 'gop-plus' is off for the viewer: the pages are today's, free and cacheable", async () => {
        for (const p of GATED) {
            const { res, locals, rewrittenTo } = await run(p);
            expect(rewrittenTo, p).toBeUndefined();
            expect(res.headers.get('Cache-Control'), p).toBeNull();
            expect(locals.plus, p).toBeUndefined();
        }
    });

    test('on: no entitlement goes to the Plus card, uncached; Plus or any Pro tier opens the page, uncached', async () => {
        for (const email of [undefined, 'lapsed@example.com']) {
            for (const p of GATED) {
                const { res } = await run(p, { preview: true, email });
                expect(res.status, `${p} ${email}`).toBe(302);
                expect(res.headers.get('Location'), p).toBe(plusCardFor(p));
                expect(res.headers.get('Cache-Control'), p).toBe('no-store');
            }
        }
        for (const email of ['fan@example.com', 'coach@example.edu']) {
            for (const p of GATED) {
                const { res, locals, rewrittenTo } = await run(p, { preview: true, email });
                expect(rewrittenTo, `${p} ${email}`).toBeUndefined();
                expect(locals.plus, p).toMatchObject({ email });
                expect(res.headers.get('Cache-Control'), p).toBe('no-store');
            }
        }
        // promoted to everyone: the same gate without the preview cookie
        FLAGS['gop-plus'] = 'on';
        expect((await run(GATED[1])).res.headers.get('Location')).toBe('/pricing#plus');
        expect((await run(GATED[1], { email: 'fan@example.com' })).rewrittenTo).toBeUndefined();
    });

    test("once on for everyone, the gated pages skip Workers Caching: a copy cached while they were free can't be served past the gate", () => {
        const req = (p: string) => new Request(`https://gameonpaper.com${p}`);
        // preview: free for the public, so they stay in the cache like any page
        for (const p of GATED) expect(skipsCache(req(p)), p).toBe(false);
        FLAGS['gop-plus'] = 'on';
        for (const p of GATED) expect(skipsCache(req(p)), p).toBe(true);
        expect(skipsCache(req('/charts/builder?season=2025&x=line_yards_off&y=adj_def_epa')), 'a Plus stat on a builder axis').toBe(true);
        for (const p of [...FREE, '/', '/game/401729745', '/charts/builder', '/charts/builder?x=EPAplay_off&y=success_def']) expect(skipsCache(req(p)), p).toBe(false);
        expect(skipsCache(new Request(`https://gameonpaper.com${GATED[0]}`, { method: 'HEAD' })), 'HEAD').toBe(true);
        // the NFL boards once their own flags are public too
        const was = { tl: FLAGS['nfl-turnover-luck'], sit: FLAGS['nfl-situational'], nfl: FLAGS['nfl'] };
        try {
            FLAGS['nfl-turnover-luck'] = 'on'; FLAGS['nfl-situational'] = 'on'; FLAGS['nfl'] = 'on';
            for (const p of ['/nfl/year/2025/teams/turnover-luck', '/nfl/year/2025/teams/situational/', '/nfl/charts/builder?x=opportunity_rate_off&y=success_def'])
                expect(skipsCache(req(p)), p).toBe(true);
        } finally { FLAGS['nfl-turnover-luck'] = was.tl; FLAGS['nfl-situational'] = was.sit; FLAGS['nfl'] = was.nfl; }
        // only reads: a POST is never sent around the cache by this rule
        expect(skipsCache(new Request(`https://gameonpaper.com${GATED[0]}`, { method: 'POST', body: 'x' }))).toBe(false);
    });

    test('on: the NFL Plus boards go through the same gate, trailing slash included', async () => {
        const NFL = ['/nfl/year/2025/teams/turnover-luck', '/nfl/year/2025/teams/situational/'];
        for (const p of NFL) {
            const anon = (await run(p, { preview: true })).res;
            expect(anon.status, p).toBe(302);
            expect(anon.headers.get('Location'), p).toBe(plusCardFor(p));
            expect(anon.headers.get('Cache-Control'), p).toBe('no-store');
            const fan = await run(p, { preview: true, email: 'fan@example.com' });
            expect(fan.rewrittenTo, p).toBeUndefined();
            expect(fan.res.headers.get('Cache-Control'), p).toBe('no-store');
        }
    });

    test("on: an NFL Next Gen Stats week board is a Plus page; the season board stays free ('nfl-ngs', ACC-2026-0181)", async () => {
        for (const p of ['/nfl/year/2025/ngs/receiving?week=3', '/nfl/year/2019/ngs/rushing/?week=20&sort=efficiency']) {
            const anon = (await run(p, { preview: true })).res;
            expect(anon.status, p).toBe(302);
            expect(anon.headers.get('Location'), p).toBe(plusCardFor(p));
            const fan = await run(p, { preview: true, email: 'fan@example.com' });
            expect(fan.rewrittenTo, p).toBeUndefined();
            expect(fan.res.headers.get('Cache-Control'), p).toBe('no-store');
        }
        // the season board, a week outside 1-22, a season before NGS, and a board NGS does not have: never a sale
        for (const p of ['/nfl/year/2025/ngs/passing', '/nfl/year/2025/ngs/passing?week=0', '/nfl/year/2025/ngs/passing?week=x',
            '/nfl/year/2025/ngs/passing?week=23', '/nfl/year/2019/ngs/passing?week=22', '/nfl/year/2015/ngs/passing?week=3', '/nfl/year/2025/ngs/defense?week=3']) {
            const anon = await run(p, { preview: true });
            expect(anon.res.status, p).not.toBe(302);
            expect(anon.rewrittenTo, p).toBeUndefined();
        }
        const on = { flagOverrides: { 'nfl-ngs': true } };
        expect(isPlusGatedPage('/nfl/year/2025/ngs/passing', on, new URLSearchParams('week=3'))).toBe(true);
        // flag off, or the NFL site off: the route is the 404 for everyone, so Plus does not sell it
        expect(isPlusGatedPage('/nfl/year/2025/ngs/passing', { flagOverrides: { 'nfl-ngs': false } }, new URLSearchParams('week=3'))).toBe(false);
        expect(isPlusGatedPage('/nfl/year/2025/ngs/passing', { flagOverrides: { 'nfl-ngs': true, nfl: false } }, new URLSearchParams('week=3'))).toBe(false);
        expect(plusGatedPageNames((f) => f === 'nfl-ngs' || FLAGS[f as keyof typeof FLAGS] === 'on')).toContain('the weekly NFL Next Gen Stats boards');
        expect(plusGatedPageNames((f) => f !== 'nfl-ngs' && FLAGS[f as keyof typeof FLAGS] === 'on')).not.toContain('the weekly NFL Next Gen Stats boards');
        // with 'gop-plus' and 'nfl-ngs' on for everyone the week board leaves Workers Caching; the season board does not
        const was = { ngs: FLAGS['nfl-ngs'], nfl: FLAGS['nfl'] };
        FLAGS['gop-plus'] = 'on'; FLAGS['nfl-ngs'] = 'on'; FLAGS['nfl'] = 'on';
        try {
            expect(skipsCache(new Request('https://gameonpaper.com/nfl/year/2025/ngs/receiving?week=3'))).toBe(true);
            expect(skipsCache(new Request('https://gameonpaper.com/nfl/year/2025/ngs/receiving'))).toBe(false);
        } finally { FLAGS['nfl-ngs'] = was.ngs; FLAGS['nfl'] = was.nfl; }
    });

    test("a page its own flag does not render is its route's 404 for everyone, never a sale", async () => {
        FLAGS['gop-plus'] = 'on';
        const was = { ss: FLAGS['stat-search'], dw: FLAGS['cfb-deserved-wins'] };
        try {
            FLAGS['stat-search'] = 'off';
            expect((await run('/search/seasons')).rewrittenTo).toBe('/404');
            FLAGS['cfb-deserved-wins'] = 'off';
            // the board's route renders the 404 itself (routes/leaderboards.ts): the gate lets it through, uncached as before
            const off = await run('/year/2025/teams/deserved-wins');
            expect(off.res.status).toBe(200);
            expect(off.res.headers.get('Location')).toBeNull();
            // before the board's first season (Position Defense: 2014) likewise
            const early = await run('/year/2013/teams/position-defense');
            expect(early.res.headers.get('Location')).toBeNull();
            expect((await run('/year/2014/teams/position-defense')).res.headers.get('Location')).toBe('/pricing#plus');
        } finally { FLAGS['stat-search'] = was.ss; FLAGS['cfb-deserved-wins'] = was.dw; }
    });

    test("on: the game finder of every league is a Plus page ('game-finder', ACC-2026-0355); flag off, the route's 404, never a sale", async () => {
        const FINDERS = ['/games/find', '/nfl/games/find?pass_yds=300', '/nba/games/find/', '/wnba/games/find?unit=coach&pts=90', '/mbb/games/find', '/wbb/games/find'];
        for (const p of FINDERS) {
            const anon = (await run(p, { preview: true })).res;
            expect(anon.status, p).toBe(302);
            expect(anon.headers.get('Location'), p).toBe(plusCardFor(p));
            expect(anon.headers.get('Cache-Control'), p).toBe('no-store');
            // Plus ('fan') and a Pro tier ('coach') both open it, uncached
            for (const email of ['fan@example.com', 'coach@example.edu']) {
                const ok = await run(p, { preview: true, email });
                expect(ok.rewrittenTo, `${p} ${email}`).toBeUndefined();
                expect(ok.locals.plus, `${p} ${email}`).toMatchObject({ email });
                expect(ok.res.headers.get('Cache-Control'), p).toBe('no-store');
            }
        }
        // 'gop-plus' off for the viewer: today's page, free (the route's own flag decides it renders)
        for (const p of FINDERS) expect((await run(p)).res.status, p).not.toBe(302);
        // the flag off, or a prefixed league's site off: the route's 404, so neither the gate nor the Plus copy sells it
        expect(isPlusGatedPage('/nfl/games/find', { flagOverrides: { 'game-finder': false, nfl: true } })).toBe(false);
        expect(isPlusGatedPage('/nba/games/find', { flagOverrides: { 'game-finder': true, nba: false } })).toBe(false);
        expect(isPlusGatedPage('/games/find', { flagOverrides: { 'game-finder': true } })).toBe(true);
        for (const p of ['/games', '/nfl/games/finder', '/game/find']) expect(isPlusGatedPage(p, { flagOverrides: { 'game-finder': true } }), p).toBe(false);
        expect(plusGatedPageNames((f) => f === 'game-finder')).toContain('the game finder');
        expect(plusGatedPageNames((f) => f !== 'game-finder' && FLAGS[f as keyof typeof FLAGS] === 'on')).not.toContain('the game finder');
        const was = FLAGS['game-finder'];
        FLAGS['game-finder'] = 'off';
        try {
            const off = await run('/nfl/games/find', { preview: true });
            expect(off.res.headers.get('Location')).toBeNull();
        } finally { FLAGS['game-finder'] = was; }
    });

    test('a failed entitlement read goes to the Plus card, never a 500', async () => {
        FLAGS['gop-plus'] = 'on';
        const get = SESSION.get.bind(SESSION);
        // only the entitlement row fails: the cookie's own session read must still pass, so this reaches the gate's read
        SESSION.get = (async (k: string, ...rest: any[]) => { if (k.startsWith('pro:ent:')) throw new Error('KV down'); return (get as any)(k, ...rest); }) as any;
        try {
            const { res } = await run('/year/2025/teams/deserved-wins', { email: 'fan@example.com' });
            expect(res.status).toBe(302);
            expect(res.headers.get('Location')).toBe('/pricing#plus');
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        } finally { SESSION.get = get; }
    });

    test("the chart builder: a Plus stat on either axis, or Players mode, is gated; every other chart is free", async () => {
        expect(isPlusBuilderMetric('line_yards_off_rush')).toBe(true);
        expect(isPlusBuilderMetric('available_yards_pct_margin')).toBe(true);
        expect(isPlusBuilderMetric('early_down_EPA_def')).toBe(true);
        expect(isPlusBuilderMetric('nonExplosiveEpaPerPlay_off_pass')).toBe(true);
        // a Plus stat's rank orders teams by it: Plus too
        expect(isPlusBuilderMetric('line_yards_off_rank')).toBe(true);
        expect(isPlusBuilderMetric('havoc_def_pass_rank')).toBe(true);
        expect(isPlusBuilderMetric('yards_off_rank')).toBe(false);
        // the six bases on every side and split the builder offers, 33 columns, and the 27 of ACC-2026-0712
        const columns = SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS.filter((c) => !c.endsWith('_rank') && isPlusBuilderMetric(c));
        expect(columns).toHaveLength(60);
        const added = Object.groupBy(columns.filter((c) => isPlusBuilderMetric(c) && /^(EPAdrive|EPAgame|red_zone|start_position|(off|def)_strength)/.test(c)), (c) => c.replace(/_(off|def|margin).*$/, '').replace(/^(off|def)_/, ''));
        expect(Object.fromEntries(Object.entries(added).map(([k, v]) => [k, v!.length]))).toEqual({ EPAdrive: 9, EPAgame: 9, red_zone_success: 6, start_position: 1, strength_faced: 2 });
        for (const m of ['start_position_margin_rank', 'off_strength_faced_rank', 'EPAdrive_off_pass_rank']) expect(isPlusBuilderMetric(m), m).toBe(true);
        for (const m of ['start_position_off', 'start_position_def_rank', 'yardsdrive_off', 'yardsgame_off', 'TEPA_off']) expect(isPlusBuilderMetric(m), m).toBe(false);
        for (const m of ['yards_off', 'EPAplay_off', 'total_available_yards_off', 'adj_off_epa', 'success_def_pass']) expect(isPlusBuilderMetric(m), m).toBe(false);
        // the two ready-made charts Saiem put in Plus: the pair is, each stat with another isn't
        const pairs = CHART_PRESETS.filter((c) => c.plus);
        expect(pairs).toHaveLength(2);
        const gated = ['/charts/builder?season=2025&x=line_yards_off&y=adj_def_epa', '/charts/builder?x=EPAplay_off&y=opportunity_rate_def_rank', '/charts/builder?x=EPAplay_off&y=havoc_def_pass',
            '/charts/builder?x=EPAdrive_off&y=success_def', '/nfl/charts/builder?x=success_off&y=start_position_margin', '/charts/builder?x=adj_off_epa&y=def_strength_faced',
            '/nfl/charts/builder?x=opportunity_rate_off&y=success_def', '/charts/builder?entity=player&category=passing&season=2025',
            ...pairs.flatMap((c) => [presetUrl('cfb', 2025, c), presetUrl('nfl', 2025, { ...c, x: c.y, y: c.x })])];
        const free = ['/charts/builder', '/charts/builder?season=2025&x=EPAplay_off&y=success_def', '/nfl/charts/builder?x=adj_off_epa&y=adj_def_epa',
            ...pairs.flatMap((c) => [`/charts/builder?x=${c.x}&y=success_def`, `/charts/builder?x=success_def&y=${c.y}`])];
        for (const p of gated) {
            const { res } = await run(p, { preview: true });
            expect(res.status, p).toBe(302);
            expect(res.headers.get('Location'), p).toBe(plusCardFor(p));
            expect((await run(p, { preview: true, email: 'fan@example.com' })).rewrittenTo, p).toBeUndefined();
        }
        for (const p of free) expect((await run(p, { preview: true })).res.headers.get('Location'), p).toBeNull();
        // flag off for the viewer: every chart is today's, cacheable
        for (const p of gated) expect((await run(p)).res.headers.get('Cache-Control'), p).toBeNull();
        // the ready-made list off: its pairs are ordinary charts
        const presets = FLAGS['chart-presets'];
        try {
            FLAGS['chart-presets'] = 'off';
            for (const c of pairs) expect((await run(presetUrl('cfb', 2025, c), { preview: true })).res.headers.get('Location'), c.label).toBeNull();
        } finally { FLAGS['chart-presets'] = presets; }
        // Players mode is gated only where its flags render it; off, the route draws teams, so only the axes count
        FLAGS['gop-plus'] = 'on';
        const was = FLAGS['chart-builder-players'];
        try {
            FLAGS['chart-builder-players'] = 'off';
            expect((await run('/charts/builder?entity=player&category=passing')).res.headers.get('Location')).toBeNull();
        } finally { FLAGS['chart-builder-players'] = was; }
    });

    test('the builder plots only the metrics its dropdowns offer, so a Plus board column typed into ?x= is not free', () => {
        // the boards' derived columns are not in the dropdown; typed into the URL they fall back to the default axis
        const derived = ['luck_wins', 'luck_z', 'deserved_wins', 'pts_per_drive_off', 'fei_net', 'qb_epa_per_play_allowed',
            'turnover_luck', 'turnover_luck_def', 'expected_turnovers_off', 'expected_turnover_margin'];
        for (const m of derived) expect(builderTeamAxis(m, 'adj_off_epa'), m).toBe('adj_off_epa');
        // every Plus board column the builder does plot is a dropdown stat the owner left free, or a gated Plus stat
        const freeInBuilder = ['drivesgame_off', 'def_strength_faced', 'off_strength_faced', 'turnovers_off', 'turnovers_def', 'turnover_margin',
            'third_down_success_off', 'third_down_success_def', 'third_down_distance_off', 'third_down_distance_def', 'red_zone_success_off', 'red_zone_success_def'];
        for (const board of [...PLUS_TEAM_BOARDS, ...PLUS_NFL_TEAM_BOARDS]) {
            for (const c of Object.keys(SDV_TEAM_METRIC_CATEGORIES[board])) {
                if (builderTeamAxis(c, '') === c) expect(isPlusBuilderMetric(c) || freeInBuilder.includes(c), `${board} ${c}`).toBe(true);
            }
        }
        for (const m of ['adj_off_epa', 'EPAplay_off', 'line_yards_off']) expect(builderTeamAxis(m, 'x'), m).toBe(m);
        for (const m of [null, '', 'adj_off_epa_rank', 'no_such_column']) expect(builderTeamAxis(m, 'adj_def_epa'), String(m)).toBe('adj_def_epa');
    });

    test("promoted: a subscriber's render never enters Workers Caching (the guard, not the preview cookie)", async () => {
        FLAGS['gop-plus'] = 'on';
        FLAGS['chart-builder-players'] = 'on'; // player charts are Plus-gated once the flag is on
        const promoted = async (p: string) => {
            const set = vi.fn();
            const ctx: any = {
                request: new Request(`https://gameonpaper.com${p}`, { headers: { cookie: `${PRO_COOKIE}=${await mintProCookie('fan@example.com', 'pro-secret')}` } }),
                locals: {}, cache: { set }, redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
            };
            const res: Response = await (onRequest as any)(ctx, async () => new Response('ok', { headers: { 'content-type': 'text/html' } }));
            return { set, res, ctx };
        };
        // the builder's gate reads the query: a Plus chart is uncached, a free chart keeps its cache
        for (const p of ['/charts/builder?x=line_yards_off&y=adj_def_epa', '/nfl/charts/builder?entity=player&category=passing']) {
            const { set, res } = await promoted(p);
            expect(set, p).toHaveBeenCalledWith(false);
            expect(res.headers.get('Cache-Control'), p).toBe('no-store');
        }
        for (const p of ['/charts/builder', '/charts/builder?x=EPAplay_off&y=success_def']) {
            const { set, res } = await promoted(p);
            expect(set, p).not.toHaveBeenCalledWith(false);
            expect(res.headers.get('Cache-Control'), p).toBeNull();
        }
        for (const p of GATED) {
            const set = vi.fn();
            const ctx: any = {
                request: new Request(`https://gameonpaper.com${p}`, { headers: { cookie: `${PRO_COOKIE}=${await mintProCookie('fan@example.com', 'pro-secret')}` } }),
                locals: {}, cache: { set }, redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
            };
            const res: Response = await (onRequest as any)(ctx, async () => new Response('ok', { headers: { 'content-type': 'text/html' } }));
            expect(ctx.locals.preview ?? false, p).toBe(false);
            expect(set, p).toHaveBeenCalledWith(false);
            expect(res.headers.get('Cache-Control'), p).toBe('no-store');
        }
    });
});

describe('CSV', () => {
    test('formula injection: a text cell that starts with = + - @ tab or CR is quoted as text; numbers keep their sign', () => {
        expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`);
        expect(csvCell('+1')).toBe("'+1");
        expect(csvCell('-2 yard loss')).toBe("'-2 yard loss");
        expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
        expect(csvCell('  =1+1')).toBe("'  =1+1");
        expect(csvCell('\tx')).toBe("'\tx");
        expect(csvCell('\rx')).toBe(`"'\rx"`);
        expect(csvCell(-3.5)).toBe('-3.5');
        expect(csvCell('a, "b"')).toBe('"a, ""b"""');
        expect(csvCell(null)).toBe('');
        expect(csvCell(NaN)).toBe('');
        expect(toCsv([['a', 'b'], [1, '=x']])).toBe("a,b\r\n1,'=x\r\n");
    });

    test('the plays CSV is the page\'s play list: one row per play, its columns, fourth-down inputs on fourth downs only', async () => {
        const game = await retrieveProcessedGame(GAME_ID, 30, 'cfb');
        const lines = playsCsv(game, GAME_ID).trimEnd().split('\r\n');
        expect(lines[0]).toBe(PLAYS_CSV_COLUMNS.join(','));
        expect(lines.length - 1).toBe(game.plays.length);
        const header = lines[0].split(',');
        const col = (name: string) => header.indexOf(name);
        const first = game.plays[0] as any;
        const firstCells = lines[1].split(',');
        expect(firstCells[col('game_id')]).toBe(GAME_ID);
        expect(firstCells[col('play_number')]).toBe(String(first.game_play_number));
        const fourth = (game.plays as any[]).findIndex((p) => p.start?.down == 4 && p.fourth_down_recommendation);
        expect(fourth).toBeGreaterThanOrEqual(0);
        // a quoted description can hold commas, so read the fourth-down columns off the end of the row
        const tail = lines[fourth + 1].split(',').slice(-4);
        expect(tail[0]).toBe(String((game.plays[fourth] as any).fourth_down_recommendation));
        const notFourth = (game.plays as any[]).findIndex((p) => p.start?.down != 4);
        expect(lines[notFourth + 1].split(',').slice(-4)).toEqual(['', '', '', '']);
    });

    test('a play description that looks like a formula leaves as text', () => {
        const game: any = { id: 1, plays: [{ game_play_number: 1, period: 1, clock: { displayValue: '15:00' }, homeTeamId: 1, awayTeamId: 2,
            homeTeamAbbrev: 'AAA', awayTeamAbbrev: 'BBB', start: { pos_team: { id: 1 }, down: 1, distance: 10, yardsToEndzone: 75 },
            type: { text: 'Rush' }, text: '=cmd|"/c calc"!A1', expectedPoints: {}, winProbability: {} }] };
        expect(playsCsv(game, '1')).toContain(`"'=cmd|""/c calc""!A1"`);
    });

    test('the box CSV is tidy: one row per section, team, player and stat', async () => {
        const game = await retrieveProcessedGame(GAME_ID, 30, 'cfb');
        const lines = boxCsv(game, GAME_ID).trimEnd().split('\r\n');
        expect(lines[0]).toBe(BOX_CSV_COLUMNS.join(','));
        const sections = new Set(lines.slice(1).map((l) => l.split(',')[1]));
        for (const s of ['team', 'pass', 'rush', 'receiver']) expect(sections.has(s), s).toBe(true);
        const passRow = lines.find((l) => l.split(',')[1] === 'pass' && l.includes(',Yds,'));
        expect(passRow?.split(',')[4]).toBeTruthy();  // a passer's name
        expect(lines.every((l) => l.split(',')[0] === GAME_ID || l === lines[0])).toBe(true);
    });

    test('the cap holds against a burst: parallel claims never take more slots than are left', async () => {
        const day = new Date('2026-11-28T12:00:00Z');
        await PRO_BUCKET.put(await exportQuotaKey('burst@example.com'), JSON.stringify({ day: '2026-11-28', n: PLUS_EXPORTS_PER_DAY - 3 }));
        PRO_BUCKET.lag = 5;  // every caller reads before any writes: the race a real bucket allows
        try {
            const results = await Promise.all(Array.from({ length: 12 }, () => claimExport('burst@example.com', day)));
            expect(results.filter((r) => r === 'ok').length).toBeLessThanOrEqual(3);
            expect(results.every((r) => r === 'ok' || r === 'over' || r === 'busy')).toBe(true);
        } finally { PRO_BUCKET.lag = 0; }
        expect((await (await PRO_BUCKET.get(await exportQuotaKey('burst@example.com')))!.json()).n).toBeLessThanOrEqual(PLUS_EXPORTS_PER_DAY);
    });

    test('a counter that cannot be taken is a retryable 429, never a file for free', async () => {
        const { GET } = await import('../src/pages/plus/export/[league]/[id]/[file].ts');
        const put = PRO_BUCKET.put.bind(PRO_BUCKET);
        (PRO_BUCKET as any).put = async () => null;  // every conditional put loses
        procCalls.length = 0;
        try {
            const res: Response = await (GET as any)({ params: { league: 'cfb', id: GAME_ID, file: 'plays.csv' }, locals: { plus: { email: 'fan@example.com', ...plusRow() } } });
            expect(res.status).toBe(429);
            expect(res.headers.get('Retry-After')).toBe('5');
        } finally { (PRO_BUCKET as any).put = put; }
        expect(procCalls).toEqual([]);
    });

    test('PLUS_EXPORT_RATE limits each subscriber before a quota slot or the processor; a limiter error fails open', async () => {
        const { GET } = await import('../src/pages/plus/export/[league]/[id]/[file].ts');
        const call = (email: string) => (GET as any)({ params: { league: 'cfb', id: GAME_ID, file: 'plays.csv' }, locals: { plus: { email, ...plusRow() } } });
        const keys: string[] = [];
        let left = 1;
        (memEnv as any).PLUS_EXPORT_RATE = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: left-- > 0 }; } };
        try {
            await PRO_BUCKET.delete(await exportQuotaKey('rate@example.com'));
            expect((await call('rate@example.com')).status).toBe(200);
            procCalls.length = 0;
            const limited: Response = await call('rate@example.com');
            expect(limited.status).toBe(429);
            expect(limited.headers.get('Retry-After')).toBe('10');
            expect(limited.headers.get('Cache-Control')).toBe('no-store');
            expect(procCalls).toEqual([]);
            expect((await (await PRO_BUCKET.get(await exportQuotaKey('rate@example.com')))!.json()).n).toBe(1);  // no slot taken
            expect(keys).toEqual(['plus-export:rate@example.com', 'plus-export:rate@example.com']);
            (memEnv as any).PLUS_EXPORT_RATE = { limit: async () => { throw new Error('binding down'); } };
            expect((await call('rate@example.com')).status).toBe(200);
        } finally { delete (memEnv as any).PLUS_EXPORT_RATE; }
    });

    test("a postponed or abandoned game is not processed, as on the game page", async () => {
        const { GET } = await import('../src/pages/plus/export/[league]/[id]/[file].ts');
        for (const name of ['STATUS_POSTPONED', 'STATUS_ABANDONED']) {
            espn.comp = { date: new Date(Date.now() - DAY).toISOString(), status: { type: { completed: false, name } } };
            procCalls.length = 0;
            try {
                expect((await (GET as any)({ params: { league: 'cfb', id: GAME_ID, file: 'plays.csv' }, locals: { plus: { email: 'fan@example.com', ...plusRow() } } })).status, name).toBe(404);
            } finally { espn.comp = FINAL_COMP; }
            expect(procCalls, name).toEqual([]);
        }
    });

    test("the export asks the processor the game page's way: its TTLs and the settled-final copy", async () => {
        const { GET } = await import('../src/pages/plus/export/[league]/[id]/[file].ts');
        const plus = { email: 'fan@example.com', ...plusRow() };
        const old = { date: new Date(Date.now() - 5 * DAY).toISOString(), status: { type: { completed: true, name: 'STATUS_FINAL' } } };
        espn.comp = old;
        procCalls.length = 0;
        try {
            expect((await (GET as any)({ params: { league: 'cfb', id: GAME_ID, file: 'plays.csv' }, locals: { plus } })).status).toBe(200);
        } finally { espn.comp = FINAL_COMP; }
        const read = processorRead(old);
        expect(read).toMatchObject({ notFoundTtl: 600, settled: true });
        expect(procCalls[0]).toEqual([GAME_ID, read.ttl, 'cfb', undefined, true, 600, true, false, 0]);
    });

    test('the export route: CSV for a subscriber, 404 for anything outside the list, never cacheable', async () => {
        const { GET } = await import('../src/pages/plus/export/[league]/[id]/[file].ts');
        const viewer = { email: 'fan@example.com', ...plusRow() };
        const call = (params: Record<string, string>, plus: unknown = viewer) => (GET as any)({ params, locals: { plus } });
        const ok: Response = await call({ league: 'cfb', id: GAME_ID, file: 'plays.csv' });
        expect(ok.status).toBe(200);
        expect(ok.headers.get('Content-Type')).toContain('text/csv');
        expect(ok.headers.get('Cache-Control')).toBe('no-store');
        expect(ok.headers.get('Content-Disposition')).toContain(`gop-cfb-${GAME_ID}-plays.csv`);
        expect((await ok.text()).startsWith(PLAYS_CSV_COLUMNS.join(','))).toBe(true);
        expect((await call({ league: 'cfb', id: GAME_ID, file: 'box.csv' })).status).toBe(200);
        for (const params of [{ league: 'nba', id: GAME_ID, file: 'plays.csv' }, { league: 'cfb', id: '../x', file: 'plays.csv' }, { league: 'cfb', id: GAME_ID, file: 'secret.csv' }]) {
            expect((await call(params)).status, JSON.stringify(params)).toBe(404);
        }
        expect((await call({ league: 'cfb', id: GAME_ID, file: 'plays.csv' }, null)).status).toBe(403);
        // a daily cap per subscriber, taken atomically (R2 conditional put) before the processor runs
        const day = new Date('2026-11-28T12:00:00Z');
        for (let i = 0; i < PLUS_EXPORTS_PER_DAY; i++) expect(await claimExport('heavy@example.com', day)).toBe('ok');
        expect(await claimExport('heavy@example.com', day)).toBe('over');
        expect(await claimExport('heavy@example.com', new Date('2026-11-29T00:00:01Z'))).toBe('ok');
        expect(await claimExport('other@example.com', day)).toBe('ok');
        const quota = async (email: string) => (await (await PRO_BUCKET.get(await exportQuotaKey(email)))?.json())?.n ?? 0;
        // a game the processor returns with no plays (a real export path, the processor runs) gives its slot back
        await PRO_BUCKET.delete(await exportQuotaKey('fan@example.com'));
        espn.comp = { date: new Date(Date.now() + DAY).toISOString(), status: { type: { completed: false, name: 'STATUS_SCHEDULED' } } };
        procCalls.length = 0;
        let empty: Response;
        try {
            empty = await call({ league: 'cfb', id: EMPTY_ID, file: 'plays.csv' });
        } finally { espn.comp = FINAL_COMP; }
        expect([404, 503]).toContain(empty.status);
        expect(procCalls).toHaveLength(1);  // a scheduled game is processed, as on the page (ESPN's status can lag)
        expect(await quota('fan@example.com')).toBe(0);
        // a slot claimed before midnight UTC is not refunded from the next day's counter
        await PRO_BUCKET.put(await exportQuotaKey('night@example.com'), JSON.stringify({ day: '2026-11-29', n: 1 }));
        await refundExport('night@example.com', new Date('2026-11-28T23:59:59Z'));
        expect(await quota('night@example.com')).toBe(1);
        await refundExport('night@example.com', new Date('2026-11-29T08:00:00Z'));
        expect(await quota('night@example.com')).toBe(0);
        // a built file keeps its slot
        espn.comp = { date: new Date(Date.now() - DAY).toISOString(), status: { type: { completed: true, name: 'STATUS_FINAL' } } };
        try { expect((await call({ league: 'cfb', id: GAME_ID, file: 'plays.csv' })).status).toBe(200); } finally { espn.comp = FINAL_COMP; }
        expect(await quota('fan@example.com')).toBe(1);
        // over the cap: 429, nothing processed
        await PRO_BUCKET.put(await exportQuotaKey('fan@example.com'), JSON.stringify({ day: new Date().toISOString().slice(0, 10), n: PLUS_EXPORTS_PER_DAY }));
        const capped: Response = await call({ league: 'cfb', id: GAME_ID, file: 'plays.csv' });
        expect(capped.status).toBe(429);
        expect(capped.headers.get('Cache-Control')).toBe('no-store');
        }, 60_000);  // a hundred claims and several processed games: slow under a full parallel run
});

describe('starred players (starred-players-sync, ACC-2026-0509)', () => {
    const route = async () => import('../src/pages/plus/api/players/[league].ts');
    const locals = (email: string | null, flagOverrides: Record<string, boolean> = {}) => ({
        plus: email && { email, ...plusRow() }, flagOverrides: { nba: true, mbb: true, 'bball-starred-players': true, 'starred-players-sync': true, ...flagOverrides } });
    const json = { 'content-type': 'application/json', origin: 'https://gameonpaper.com' };
    const put = async (league: string, body: string, who: any = locals('stars@example.com'), headers: Record<string, string> = json) => ((await route()).PUT as any)({
        params: { league }, locals: who, request: new Request(`https://gameonpaper.com/plus/api/players/${league}`, { method: 'PUT', body, headers }) }) as Response;
    const get = async (league: string, who: any = locals('stars@example.com')) => ((await route()).GET as any)({ params: { league }, locals: who }) as Response;

    test('each league keeps its own list, cleaned, under the address', async () => {
        expect(await (await get('nba')).json()).toEqual({ ok: true, ids: [], saved: false });
        expect(await (await put('nba', JSON.stringify({ add: ['1629008', 'x', '1629008', '2544'], drop: [] }))).json()).toEqual({ ok: true, ids: ['1629008', '2544'], saved: true });
        expect(await (await get('nba')).json()).toEqual({ ok: true, ids: ['1629008', '2544'], saved: true });
        expect((await (await get('mbb')).json() as { saved: boolean }).saved).toBe(false);
        expect((await (await get('nba', locals('other@example.com'))).json() as { ids: string[] }).ids).toEqual([]);
        expect(SESSION.m.get('plus:players:stars@example.com:nba')!.v).toBe('["1629008","2544"]');
        // a change touches only the players it names
        expect(await (await put('nba', '{"add":["201939"],"drop":["2544"]}')).json()).toEqual({ ok: true, ids: ['1629008', '201939'], saved: true });
        // cleared is a saved empty list, not "never kept"
        expect(await (await put('nba', '{"add":[],"drop":["1629008","201939"]}')).json()).toEqual({ ok: true, ids: [], saved: true });
        // the longest lists the page can send fit the body cap
        const full = Array.from({ length: 200 }, (_, i) => String(100000000000 + i));
        expect((await (await put('nba', JSON.stringify({ add: full, drop: full.map((id) => id.replace('1', '2')) }))).json() as { ids: string[] }).ids).toEqual(full);
    });
    test('refusals: no entitlement, another league, a flag off, another site, not JSON, no list, too large', async () => {
        expect((await get('nba', locals(null))).status).toBe(401);
        expect((await put('nba', '{"add":[],"drop":[]}', locals(null))).status).toBe(401);
        for (const l of ['nfl', 'constructor', '']) expect((await get(l)).status, l).toBe(404);
        for (const f of ['nba', 'bball-starred-players', 'starred-players-sync']) expect((await put('nba', '{"add":[],"drop":[]}', locals('stars@example.com', { [f]: false }))).status, f).toBe(404);
        expect((await put('nba', '{"add":[],"drop":[]}', undefined, { ...json, origin: 'https://evil.example' })).status).toBe(403);
        expect((await put('nba', '{"add":[],"drop":[]}', undefined, { origin: json.origin })).status).toBe(415);
        for (const b of ['{', 'null', '{}', '{"add":["1"]}', '{"add":"1","drop":[]}']) expect((await put('nba', b)).status, b).toBe(400);
        const big = await put('nba', JSON.stringify({ add: ['1'.repeat(9000)], drop: [] }));
        expect([big.status, big.headers.get('Cache-Control')]).toEqual([413, 'no-store']);
    });
});

describe('saved teams', () => {
    /** every SAVED_TEAM_LEAGUES league with no team (basketball's since ACC-2026-0360) */
    const NO_TEAMS = { cfb: [], nfl: [], nba: [], wnba: [], mbb: [], wbb: [] };
    test('parse: ids only, distinct, capped, per league; anything else dropped', () => {
        expect(parseSavedTeams({ cfb: ['333', 333, '57', 'x', '-1', '1'.repeat(9)], nfl: '12', extra: ['1'] })).toEqual({ ...NO_TEAMS, cfb: ['333', '57'] });
        expect(parseSavedTeams(null)).toEqual(NO_TEAMS);
        expect(parseSavedTeams({ cfb: Array.from({ length: 100 }, (_, i) => String(i)) }).cfb).toHaveLength(SAVED_TEAMS_MAX);
    });

    test('KV: one key per address, under its own prefix; two subscribers never share a list', async () => {
        await writeSavedTeams('a@example.com', { cfb: ['1'] });
        await writeSavedTeams('b@example.com', { cfb: ['2'] });
        expect((await readSavedTeams('a@example.com')).cfb).toEqual(['1']);
        expect((await readSavedTeams('b@example.com')).cfb).toEqual(['2']);
        expect([...SESSION.m.keys()].filter((k) => k.startsWith('plus:teams:')).sort()).toEqual(['plus:teams:a@example.com:cfb', 'plus:teams:b@example.com:cfb']);
        // one key per league: saving the NFL list never writes the college key (a stale read of it can't come back)
        await writeSavedTeams('a@example.com', { nfl: ['12'] });
        expect(SESSION.m.get('plus:teams:a@example.com:cfb')!.v).toBe('["1"]');
        const cfbKey = SESSION.m.get('plus:teams:a@example.com:cfb');
        await writeSavedTeams('a@example.com', { nfl: ['13'] });
        expect(SESSION.m.get('plus:teams:a@example.com:cfb')).toBe(cfbKey);  // untouched object: never re-put
        expect(await readSavedState('a@example.com')).toEqual({ teams: { ...NO_TEAMS, cfb: ['1'], nfl: ['13'] }, set: ['cfb', 'nfl'] });
        expect(await readSavedTeams('')).toEqual(NO_TEAMS);
    });

    test('the API: GET and PUT for a subscriber; a cross-site, non-JSON or oversized PUT is refused', async () => {
        const { GET, PUT } = await import('../src/pages/plus/api/teams.ts');
        const plus = { email: 'fan@example.com', ...plusRow() };
        const put = (body: string, headers: Record<string, string>) => (PUT as any)({
            request: new Request('https://gameonpaper.com/plus/api/teams', { method: 'PUT', body, headers }), locals: { plus } });
        const json = { 'content-type': 'application/json', origin: 'https://gameonpaper.com' };
        const saved = await put(JSON.stringify({ cfb: ['333', 'bad'], nfl: ['12'] }), json);
        expect(saved.status).toBe(200);
        expect(await saved.json()).toMatchObject({ teams: { cfb: ['333'], nfl: ['12'] }, set: ['cfb', 'nfl'] });
        // one league at a time: a college save never touches the NFL list another device saved
        expect((await (await put(JSON.stringify({ cfb: ['57'] }), json)).json()).teams).toEqual({ cfb: ['57'], nfl: ['12'] });
        expect((await (await put(JSON.stringify({ cfb: ['333'] }), json)).json()).teams).toEqual({ cfb: ['333'], nfl: ['12'] });
        expect((await put('{}', { ...json, 'content-length': '999999' })).status).toBe(413);
        // no content-length (a stream): the read stops at the cap
        const stream = new ReadableStream({ start(c) { for (let i = 0; i < 10; i++) c.enqueue(new TextEncoder().encode('x'.repeat(1000))); c.close(); } });
        const streamed: Response = await (PUT as any)({ request: new Request('https://gameonpaper.com/plus/api/teams', { method: 'PUT', body: stream, headers: json, duplex: 'half' } as any), locals: { plus } });
        expect(streamed.status).toBe(413);
        expect((await (await (GET as any)({ locals: { plus } })).json()).teams).toEqual({ cfb: ['333'], nfl: ['12'] });
        // ACC-2026-0360: a basketball list is read and written only while 'bball-my-teams' and its league flag are on
        const putAs = (locals: Record<string, unknown>, body: unknown) => (PUT as any)({
            request: new Request('https://gameonpaper.com/plus/api/teams', { method: 'PUT', body: JSON.stringify(body), headers: json }), locals: { plus, ...locals } });
        expect(await (await putAs({ preview: true }, { nba: ['13'] })).json()).toMatchObject({ teams: { ...NO_TEAMS, cfb: ['333'], nfl: ['12'], nba: ['13'] }, set: ['cfb', 'nfl', 'nba'] });
        expect(await (await putAs({}, { nba: ['5'] })).json()).toMatchObject({ teams: { cfb: ['333'], nfl: ['12'] }, set: ['cfb', 'nfl'] });
        expect(await (await putAs({ preview: true, flagOverrides: { 'bball-my-teams': false } }, { nba: ['5'] })).json()).toMatchObject({ set: ['cfb', 'nfl'] });
        expect((await readSavedTeams('fan@example.com')).nba).toEqual(['13']);
        expect((await (await (GET as any)({ locals: { plus, preview: true } })).json()).teams.nba).toEqual(['13']);
        expect((await put('{}', { ...json, origin: 'https://evil.example' })).status).toBe(403);
        expect((await put('{}', { 'content-type': 'application/json' })).status).toBe(403);
        expect((await put('cfb=1', { ...json, 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
        expect((await put('x'.repeat(5000), json)).status).toBe(413);
        expect((await put('{', json)).status).toBe(400);
        expect((await (GET as any)({ locals: {} })).status).toBe(401);
        // what was refused never reached the store
        expect((await readSavedTeams('fan@example.com')).cfb).toEqual(['333']);
    });

});

describe('the fourth-down history', () => {
    const base = { game_id: 1, week: 3, seasonType: 2, game_play_number: 10, period: 2, 'clock.displayValue': '5:00', 'start.distance': 2,
        'start.yardsToEndzone': 40, 'start.pos_score_diff': -3, def_pos_team_id: 9, 'start.def_pos_team.name': 'Opp', text: 'Punt',
        go_wp: 0.55, fg_wp: 0.40, punt_wp: 0.50 } as unknown as FourthDownRow;

    test('a call against the bot costs the WP gap in points; agreeing costs nothing; a no-play is no decision', () => {
        const punted = toDecision({ ...base, fourth_down_recommendation: 'go', punt: true } as FourthDownRow)!;
        expect(punted).toMatchObject({ rec: 'go', call: 'punt', agreed: false });
        expect(punted.wpCost).toBeCloseTo(5, 6);
        const went = toDecision({ ...base, fourth_down_recommendation: 'go', rush: true } as FourthDownRow)!;
        expect(went).toMatchObject({ agreed: true, wpCost: 0 });
        expect(toDecision({ ...base, fourth_down_recommendation: 'go', penalty_flag: true, penalty_no_play: true } as FourthDownRow)).toBeNull();
        expect(toDecision({ ...base, fourth_down_recommendation: null, punt: true } as FourthDownRow)).toBeNull();
        expect(toDecision({ ...base, fourth_down_recommendation: 'go', punt: true, punt_wp: null } as FourthDownRow)!.wpCost).toBeNull();
    });

    test('filters from the query (unknown values dropped), the cost sort and the totals', () => {
        const rows = [
            toDecision({ ...base, fourth_down_recommendation: 'go', punt: true } as FourthDownRow)!,
            toDecision({ ...base, game_play_number: 20, period: 4, 'start.yardsToEndzone': 10, 'start.distance': 1, fourth_down_recommendation: 'go', rush: true, text: 'QB sneak' } as FourthDownRow)!,
            toDecision({ ...base, game_play_number: 30, 'start.pos_score_diff': 7, fourth_down_recommendation: 'field_goal', punt: true, punt_wp: 0.30 } as FourthDownRow)!,
        ];
        const f = (q: string) => applyFilters(rows, parseFilters(new URLSearchParams(q)));
        expect(f('verdict=disagree')).toHaveLength(2);
        expect(f('zone=rz')).toHaveLength(1);
        expect(f('dist=1&quarter=4')[0].text).toBe('QB sneak');
        expect(f('score=leading')).toHaveLength(1);
        expect(f('q=SNEAK')).toHaveLength(1);
        expect(f('call=punt&rec=go')).toHaveLength(1);
        expect(f('call=<script>&zone=x')).toHaveLength(3);
        expect(f('sort=cost').map((r) => r.wpCost)).toEqual([10.000000000000002, 5.000000000000004, 0].map((v) => expect.closeTo(v, 6)));
        expect(totals(rows)).toMatchObject({ decisions: 3, agreed: 1, unknown: 0 });
        const noWp = toDecision({ ...base, fourth_down_recommendation: 'go', punt: true, punt_wp: null } as FourthDownRow)!;
        expect(totals([noWp])).toMatchObject({ decisions: 1, agreed: 0, wpLeft: 0, unknown: 1 });
        expect(totals(rows).wpLeft).toBeCloseTo(15, 6);
    });
});

describe('pages', () => {
    const render = async (file: string, url: string, locals: Record<string, unknown>) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import(/* @vite-ignore */ file);
        return container.renderToString(Page, { request: new Request(`https://gameonpaper.com${url}`), locals: locals as any });
    };

    test('pricing: the Plus card with a placeholder price and "Coming soon" when no payment link is set; off, no card', async () => {
        const on = await render('../src/pages/pricing.astro', '/pricing', { preview: true });
        const card = on.split('id="plus-card"')[1].split('</table>')[0];
        expect(card).toContain('Price to come');
        expect(card).toContain('Coming soon');
        // one line per plusCardItems entry (test/plusCard.test.ts pins what the entries say)
        const items = [...card.split('id="plus-includes"')[1].split('</ul>')[0].matchAll(/<li>([^<]*)<\/li>/g)]
            .map((m) => m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
        expect(items).toEqual(plusCardItems((f) => isFlagLive(f, { preview: true })).map((i) => i[0].toUpperCase() + i.slice(1)));
        expect(card).not.toMatch(/\$\d/);
        expect(card).not.toContain('Subscribe');
        expect(on).toContain('id="pricing-card"');  // Pro's plans still render beside it
        const off = await render('../src/pages/pricing.astro', '/pricing', { preview: true, flagOverrides: { 'gop-plus': false } });
        expect(off).not.toContain('id="plus"');
        expect(off).not.toContain('Price to come');
        // 'pro' off, 'gop-plus' on: the Plus card alone, no Pro plans and no link into /pro
        const plusOnly = await render('../src/pages/pricing.astro', '/pricing', { preview: true, flagOverrides: { pro: false } });
        expect(plusOnly).toContain('id="plus-card"');
        expect(plusOnly).not.toContain('id="pricing-card"');
        expect(plusOnly).not.toContain('href="/pro"');
    }, 60_000);

    test('pricing with Checkout open: the Plus card shows the lookup-key prices, $55/yr and $6/mo, each with Subscribe', async () => {
        Object.assign(secrets, { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
        try {
            const card = (await render('../src/pages/pricing.astro', '/pricing', { preview: true })).split('id="plus-card"')[1].split('</table>')[0];
            const cells = [...card.matchAll(/<span class="numeral">([^<]*)<\/span>/g)].map((m) => m[1]);
            expect(cells).toEqual(['$55/yr', '$6/mo']);
            // each button submits its lookup key as `plan` through the Checkout form, so the shown price and the plan travel together
            const buttons = [...card.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
            expect(buttons).toHaveLength(2);
            for (const [b, plan] of buttons.map((b, i) => [b, ['gop_plus_annual', 'gop_plus_monthly'][i]])) {
                expect(b).toContain('type="submit"');
                expect(b).toContain('form="plus-checkout"');
                expect(b).toContain('name="plan"');
                expect(b).toContain(`value="${plan}"`);
            }
        } finally {
            delete secrets.STRIPE_SECRET_KEY;
            delete secrets.STRIPE_WEBHOOK_SECRET;
        }
    }, 60_000);

    test('pricing with Checkout open: each checkout form has its renewal terms and a required box with the terms version', async () => {
        Object.assign(secrets, { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' });
        try {
            const html = await render('../src/pages/pricing.astro', '/pricing', { preview: true });
            const forms = ['plus-checkout', 'pro-checkout'].map((id) => html.split(`id="${id}"`)[1].split('</form>')[0]);
            for (const form of forms) {
                const box = form.match(/<input[^>]*name="terms"[^>]*>/g)!;
                expect(box).toHaveLength(1);
                expect(box[0]).toContain('type="checkbox"');
                expect(box[0]).toContain(`value="${TERMS_VERSION}"`);
                expect(box[0]).toMatch(/\srequired(\s|>|\/)/);
                expect(box[0]).not.toContain('checked');
                // the whole sentence, so nothing about disputes comes back in other words: the terms say it (test/legalPages.test.ts)
                const label = form.match(/<label[^>]*>\s*(<input[^>]*name="terms"[\s\S]*?)<\/label>/)![1].replace(/<input[^>]*>/, '').replace(/\s+/g, ' ').trim();
                expect(label).toBe('I agree to the <a href="/terms">Terms of Use</a> and the <a href="/privacy">Privacy Policy</a>.');
                expect(form).toContain('until you cancel');
                expect(form).not.toMatch(/dispute|court|class action|jury/i);
            }
            expect(forms[0]).toContain('within 14 days of paying for a full refund');
            expect(forms[1]).not.toContain('refund');  // Pro's rule is in its own terms, which have no page yet
            const back = await render('../src/pages/pricing.astro', '/pricing?billing=terms', { preview: true });
            expect(back).toContain('Tick the box to agree to the terms');
        } finally {
            delete secrets.STRIPE_SECRET_KEY;
            delete secrets.STRIPE_WEBHOOK_SECRET;
        }
        const closed = await render('../src/pages/pricing.astro', '/pricing', { preview: true });
        expect(closed).not.toContain('name="terms"');
    }, 60_000);

    test('while Checkout is closed the Plus card shows the env price text, and sells nothing', () => {
        expect(plusPrices(() => undefined)).toEqual({ monthly: null, annual: null });
        const env: Record<string, string> = { PLUS_PRICE_MONTHLY: ' $6/mo ', PLUS_PRICE_ANNUAL: ' ', PLUS_LINK_MONTHLY: 'https://buy.example/m' };
        expect(plusPrices((k) => env[k])).toEqual({ monthly: '$6/mo', annual: null });
    });

    test('sign-in lands where the viewer can go', () => {
        expect(signInLanding('pro', true, false)).toBe('/pro');        // flag off: as before
        expect(signInLanding('plus', true, true)).toBe('/plus');       // Plus only
        expect(signInLanding('analyst', true, true)).toBe('/pro');     // Pro, 'pro' on
        expect(signInLanding('analyst', false, true)).toBe('/plus');   // Pro, 'pro' off: /pro is the 404
    });

    test("the admin form posts with the page's ?flags= override, so the API offers what the form offered", async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Admin } = await import('../src/pages/admin/index.astro');
        const html = await container.renderToString(Admin, { request: new Request('https://gameonpaper.com/admin?flags=gop-plus:on'), locals: { adminAuthed: true, flagOverrides: { 'gop-plus': true } } as any });
        expect(html).toContain('action="/admin/api/pro-entitlement?flags=gop-plus%3Aon"');
        expect(html).toContain('<option value="plus">plus</option>');
        const plain = await container.renderToString(Admin, { request: new Request('https://gameonpaper.com/admin'), locals: { adminAuthed: true } as any });
        expect(plain).toContain('action="/admin/api/pro-entitlement"');
        expect(plain).not.toContain('<option value="plus">');
    }, 60_000);

    test('the admin form stores a Plus row as tier and expiry only', async () => {
        const { POST } = await import('../src/pages/admin/api/pro-entitlement.ts');
        const form = new FormData();
        for (const [k, v] of [['email', 'new@example.com'], ['tier', 'plus'], ['expires', '2027-01-31'], ['team', 'Somewhere'], ['addons', 'portal'], ['action', 'save']]) form.append(k, v);
        const res: Response = await (POST as any)({ request: new Request('https://gameonpaper.com/admin/api/pro-entitlement', { method: 'POST', body: form }), locals: { preview: true, adminAuthed: true } });
        expect(res.status).toBe(303);
        expect(JSON.parse((await SESSION.get('pro:ent:new@example.com')) as string)).toEqual({ tier: 'plus', expires: '2027-01-31T23:59:59Z' });
    });

    test('the My teams bar keeps its space but stays invisible until the script runs (no display utility, no layout shift)', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Bar } = await import('../src/components/schedule/MyTeamsFilter.astro');
        const html = await container.renderToString(Bar, { props: { league: 'cfb' } });
        const open = html.match(/<div id="my-teams"[^>]*>/)![0];
        expect(open).toContain('style="visibility: hidden"');
        expect(html).not.toContain('<!--');  // no developer comment ships in the scoreboard's HTML
        expect(open).not.toMatch(/class=/);
        expect(open).not.toMatch(/ hidden[ >]/);  // not display:none: showing it would shift the games below
        // the bar only: the dialog, its styles and its team list are built in the browser from the page
        expect(open).toBe('<div id="my-teams" data-league="cfb" style="visibility: hidden">');
        expect(html).not.toMatch(/<dialog|<style|my-teams-sheet/);
    }, 60_000);

    test('the subscriber page names the plan and refuses to render without locals.plus', async () => {
        const html = await render('../src/pages/plus/index.astro', '/plus', { preview: true, plus: { email: 'fan@example.com', ...plusRow() } });
        // signing out drops the Plus hint the Header's shield reads ('plus-gold-logo'), whatever the flags
        expect(html).toContain(`action="/pro/logout" class="ms-auto mb-0 d-flex align-items-center gap-2" onsubmit="try{localStorage.removeItem('gop:plus')}catch(e){}">`);
        expect(html).toContain('Your plan: Plus');
        expect(html).toContain('href="/plus/fourth-downs"');
        const pro = await render('../src/pages/plus/index.astro', '/plus', { preview: true, plus: { email: 'coach@example.edu', ...proRow() } });
        expect(pro).toContain('which includes Plus');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/plus/index.astro');
        const res = await container.renderToResponse(Page, { request: new Request('https://gameonpaper.com/plus'), locals: { preview: true } as any });
        expect(res.status).toBe(302);
    }, 60_000);

    test('the fourth-down history: the team select, the totals, one row per decision, the bot and the call', async () => {
        const plus = { email: 'fan@example.com', ...plusRow() };
        const blank = await render('../src/pages/plus/fourth-downs.astro', '/plus/fourth-downs?season=2025', { preview: true, plus });
        expect(blank).toContain('Pick a team and a season.');
        // an empty team list (a failed read) says so rather than offering an empty select
        expect(await render('../src/pages/plus/fourth-downs.astro', '/plus/fourth-downs?season=2014', { preview: true, plus })).toContain('could not be loaded');
        expect(blank).toContain('>Alabama</option>');
        const html = await render('../src/pages/plus/fourth-downs.astro', '/plus/fourth-downs?season=2025&team=333', { preview: true, plus });
        expect(html).toContain('2 decisions: 1 agreed with the bot (50%), and the rest left 4.0 points of win probability on the field.');
        const rows = html.split('id="fourth-down-table"')[1].split('</table>')[0].split('<tr').slice(2);
        expect(rows).toHaveLength(2);
        expect(rows[0]).toContain('4th & 3 at Opp 38');
        expect(rows[0]).toContain('Go for it');
        expect(rows[0]).toContain('Punt');
        expect(rows[0]).toContain('4.0%');
        expect(rows[0]).toContain('href="/game/401"');
        const sorted = await render('../src/pages/plus/fourth-downs.astro', '/plus/fourth-downs?season=2025&team=333&verdict=agree', { preview: true, plus });
        expect(sorted).toContain('1 decision, all agreed with the bot.');
        expect(sorted).not.toContain('left 0.0 points');
        // the team select never blocks a season change (no `required` on it)
        expect(blank).not.toMatch(/id="fd-team" name="team" required/);
        // an unknown team is no read, and a failed read says so
        expect(await render('../src/pages/plus/fourth-downs.astro', '/plus/fourth-downs?season=2025&team=999', { preview: true, plus })).toContain('Pick a team');
        expect(await render('../src/pages/plus/fourth-downs.astro', '/plus/fourth-downs?season=2024&team=333', { preview: true, plus })).toContain('could not be loaded');
    }, 60_000);

    test('fourth-down GET filters and team links retain preview and only authorized overrides', async () => {
        const plus = { email: 'fan@example.com', ...plusRow() };
        const route = '/preview/plus/fourth-downs?league=nfl&season=2025&admin_view=preview&flags=nfl-fourth-down%3Aon&source=espn';
        for (const adminAuthed of [false, true]) {
            const html = await render('../src/pages/plus/fourth-downs.astro', route, { preview: true, plus, adminAuthed });
            const form = html.split('<form method="get" action="/preview/plus/fourth-downs"')[1].split('</form>')[0];
            expect(form.includes('name="admin_view" value="preview"')).toBe(adminAuthed);
            expect(form.includes('name="flags" value="nfl-fourth-down:on"')).toBe(adminAuthed);
            expect(form).not.toContain('name="source"');
            const extra = adminAuthed ? '&amp;admin_view=preview&amp;flags=nfl-fourth-down%3Aon' : '';
            expect(html).toContain(`href="/preview/plus/fourth-downs?league=nfl&amp;season=2025&amp;team=12${extra}"`);
            const home = await render('../src/pages/plus/index.astro', route.replace('/fourth-downs', ''), { preview: true, plus, adminAuthed });
            expect(home).toContain(`href="/preview/plus/fourth-downs?league=nfl${extra}"`);
        }
    });

    test("'nfl-fourth-down': the NFL season board, an NFL team's decisions; off, ?league=nfl is the college page", async () => {
        const plus = { email: 'fan@example.com', ...plusRow() };
        const page = (url: string, locals: Record<string, unknown> = {}) => render('../src/pages/plus/fourth-downs.astro', url, { preview: true, plus, ...locals });
        sdvCalls.length = 0;
        const board = await page('/plus/fourth-downs?league=nfl&season=2025');
        expect(board).toContain('>NFL.');
        expect(board).toMatch(/aria-current="page"[^>]*>NFL</);
        // the league is a pair of links that drop the team and season (an id means another team in the other league)
        expect(board).toContain('href="/plus/fourth-downs?league=nfl"');
        expect(board).toContain('<input type="hidden" name="league" value="nfl">');
        expect(board).toContain('<option value="2002"');  // nfl/espn_pbp carries the bot's columns from 2002
        const rows = board.split('id="fourth-down-board"')[1].split('</table>')[0].split('<tr').slice(2);
        // highest go rate first: KC 26.0%, NE 20.6%, PHI 19.5%, DEN 15.7% (by name, Denver would lead)
        expect(rows.map((r) => r.match(/>([A-Z][a-z]+(?: [A-Z][a-z]+)+)</)?.[1])).toEqual(['Kansas City Chiefs', 'New England Patriots', 'Philadelphia Eagles', 'Denver Broncos']);
        expect(rows[0]).toContain('href="/plus/fourth-downs?league=nfl&amp;season=2025&amp;team=12"');
        for (const cell of ['>123<', '>26.0%<', '>69.9%<', '>46.4%<', '>0.54%<', '>66.0<']) expect(rows[0]).toContain(cell);
        expect(sdvCalls).toEqual([['team_tendencies', 2025, 'nfl']]);  // the board is one team_tendencies read, no pbp
        sdvCalls.length = 0;
        const team = await page('/plus/fourth-downs?league=nfl&season=2025&team=12');
        expect(sdvCalls).toEqual([['team_tendencies', 2025, 'nfl'], ['fourth_downs', 2025, '12', 'nfl']]);
        // both league links drop the team: neither carries team=12 into college (Arizona there)
        expect(team).toMatch(/<a\b[^>]*\bhref="\/plus\/fourth-downs"[^>]*>College<\/a>/);
        expect(team).toMatch(/<a\b[^>]*\bhref="\/plus\/fourth-downs\?league=nfl"[^>]*>NFL<\/a>/);
        expect(team).toContain('2 decisions: 1 agreed with the bot (50%)');
        expect(team).toContain('href="/nfl/game/401"');
        expect(team).toContain('https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/');
        expect(team).not.toContain('id="fourth-down-board"');
        // college is unchanged with the flag on: no board, the college team list, /game links
        const college = await page('/plus/fourth-downs?season=2025', { flagOverrides: { 'cfb-plus-fourth-downs': false } });
        expect(college).toContain('>College football.');
        expect(college).not.toContain('<input type="hidden" name="league"');
        expect(college).not.toContain('id="fourth-down-board"');
        expect(college).toContain('>Alabama</option>');
        const collegeTeam = await page('/plus/fourth-downs?season=2025&team=333');
        expect(collegeTeam).toMatch(/<a\b[^>]*\bhref="\/plus\/fourth-downs\?league=nfl"[^>]*>NFL<\/a>/);
        expect(collegeTeam).toMatch(/<a\b[^>]*\bhref="\/plus\/fourth-downs"[^>]*>College<\/a>/);
        // off ('nfl-fourth-down' or the NFL site): no league control, ?league=nfl is the college page and drops its team
        // (NFL 12, Kansas City, would be college 12, Arizona), no NFL read
        for (const off of [{ 'nfl-fourth-down': false, 'cfb-plus-fourth-downs': false }, { nfl: false, 'cfb-plus-fourth-downs': false }]) {
            sdvCalls.length = 0;
            const html = await page('/plus/fourth-downs?league=nfl&season=2025&team=12', { flagOverrides: off });
            expect(html).not.toContain('id="fd-league"');
            expect(html).toContain('>College football.');
            expect(html).not.toContain('id="fourth-down-board"');
            expect(html).toContain('<option value="" selected>Pick a team</option>');
            expect(html).not.toContain('id="fourth-down-totals"');
            // only the college team list: no NFL read of any table, and no pbp read for college 12
            expect(sdvCalls).toEqual([['team_tendencies', 2025, 'cfb']]);
        }
        const index = await render('../src/pages/plus/index.astro', '/plus', { preview: true, plus });
        expect(index).toContain('href="/plus/fourth-downs?league=nfl"');
        const indexOff = await render('../src/pages/plus/index.astro', '/plus', { preview: true, plus, flagOverrides: { 'nfl-fourth-down': false } });
        expect(indexOff).not.toContain('league=nfl');
        expect(indexOff).toContain('href="/plus/fourth-downs"');
    }, 60_000);

    test("'cfb-plus-fourth-downs': the college season board of FBS teams; off, the college page asks for a team as today", async () => {
        const plus = { email: 'fan@example.com', ...plusRow() };
        const page = (url: string, locals: Record<string, unknown> = {}) => render('../src/pages/plus/fourth-downs.astro', url, { preview: true, plus, ...locals });
        sdvCalls.length = 0;
        const board = await page('/plus/fourth-downs?season=2025');
        expect(board).toContain('>College football.');
        expect(board).toContain('data-flag="cfb-plus-fourth-downs"');
        expect(board).toContain('2025 season, FBS teams, every game counted (FCS opponents and the postseason included), highest go rate first');
        const rows = board.split('id="fourth-down-board"')[1].split('</table>')[0].split('<tr').slice(2);
        // highest go rate first (Oregon 29.7%, Alabama 20.0%); Auburn, with no decision, is off the board
        expect(rows.map((r) => r.match(/>([A-Z][a-z]+)</)?.[1])).toEqual(['Oregon', 'Alabama']);
        expect(rows[0]).toContain('href="/plus/fourth-downs?season=2025&amp;team=2483"');
        for (const cell of ['>64<', '>29.7%<', '>75.0%<', '>65.5%<', '>0.30%<', '>19.3<']) expect(rows[0]).toContain(cell);
        // the team list (every team, FCS included) and the FBS board: two reads, no pbp
        expect(sdvCalls).toEqual([['team_tendencies', 2025, 'cfb'], ['cfb_fourth_downs', 2025]]);
        // a board read that comes back empty says so, rather than looking like the flag-off page
        const failed = await page('/plus/fourth-downs?season=2024');
        expect(failed).not.toContain('id="fourth-down-board"');
        expect(failed).toContain('The season board could not be loaded.');
        // a team picked: its decisions, no board
        sdvCalls.length = 0;
        const team = await page('/plus/fourth-downs?season=2025&team=333');
        expect(team).not.toContain('id="fourth-down-board"');
        expect(sdvCalls).toEqual([['team_tendencies', 2025, 'cfb'], ['fourth_downs', 2025, '333', 'cfb']]);
        // off: no board and no board read, the page as today
        sdvCalls.length = 0;
        const off = await page('/plus/fourth-downs?season=2025', { flagOverrides: { 'cfb-plus-fourth-downs': false } });
        expect(off).not.toContain('id="fourth-down-board"');
        expect(off).not.toContain('cfb-plus-fourth-downs');
        expect(off).toContain('Pick a team and a season.');
        expect(sdvCalls).toEqual([['team_tendencies', 2025, 'cfb']]);
    }, 60_000);

    test('retrieveCfbFourthDowns: the FBS keys from cfb/team_summaries, the columns it ranks from cfb/team_tendencies', async () => {
        const real = await vi.importActual<typeof import('../src/resources/sdv')>('../src/resources/sdv');
        sdvFetches.length = 0;
        sdvStub.on = true;
        try {
            expect(await real.retrieveCfbFourthDowns(2025)).toEqual([]);
            const urls = sdvFetches.map((u) => new URL(u));
            const summaries = urls.find((u) => u.pathname === '/v1/cfb/team_summaries')!;
            const tendencies = urls.find((u) => u.pathname === '/v1/cfb/team_tendencies')!;
            expect(summaries.searchParams.get('season')).toBe('2025');
            expect(summaries.searchParams.get('select')!.split(',')).toEqual(expect.arrayContaining(['team_id', 'pos_team', 'conference', 'fbs_class']));
            expect(tendencies.searchParams.get('season')).toBe('2025');
            expect(tendencies.searchParams.get('select')!.split(',')).toEqual(expect.arrayContaining(['pos_team_id', ...real.CFB_FOURTH_DOWN_READS]));
            expect(Number(tendencies.searchParams.get('limit'))).toBeGreaterThanOrEqual(236);
        } finally { sdvStub.on = false; }
    }, 60_000);

    test("retrieveTeamFourthDowns: the NFL reads nfl/espn_pbp (nfl/pbp, the nflverse mirror, has no bot columns)", async () => {
        const real = await vi.importActual<typeof import('../src/resources/sdv')>('../src/resources/sdv');
        sdvFetches.length = 0;
        sdvStub.on = true;
        try {
            expect(await real.retrieveTeamFourthDowns(2025, 12, 'nfl')).toEqual([]);
            expect(await real.retrieveTeamFourthDowns(2025, 333, 'cfb')).toEqual([]);
            const [nfl, cfb] = sdvFetches.filter((u) => /\/(espn_)?pbp\?/.test(u)).map((u) => new URL(u));
            expect(nfl.pathname).toBe('/v1/nfl/espn_pbp');
            expect(cfb.pathname).toBe('/v1/cfb/pbp');
            for (const u of [nfl, cfb]) {
                expect(u.searchParams.get('start.down')).toBe('4');
                expect(u.searchParams.get('fourth_down_recommendation__isnull')).toBe('false');
                expect(u.searchParams.get('select')!.split(',')).toContain('fourth_down_recommendation');
            }
            expect(nfl.searchParams.get('pos_team_id')).toBe('12');
            // no preseason decisions (nfl/espn_pbp carries them for the season under way)
            expect([nfl, cfb].map((u) => u.searchParams.get('season_type__gte'))).toEqual(['2', null]);
            expect(await real.retrieveTeamFourthDowns(2025, 12, 'nba')).toBeNull();
        } finally { sdvStub.on = false; }
    }, 60_000);

    test('the game header: the Download CSV line for a processed football game; off, none', async () => {
        const game = await retrieveProcessedGame(GAME_ID, 30, 'cfb');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Header } = await import('../src/components/game/GameHeader.astro');
        const html = (locals: Record<string, unknown>) => container.renderToString(Header, { props: { game }, locals: { league: 'cfb', ...locals } as any });
        const on = await html({ preview: true });
        expect(on).toContain(`href="/plus/export/cfb/${GAME_ID}/plays.csv"`);
        expect(on).toContain(`href="/plus/export/cfb/${GAME_ID}/box.csv"`);
        expect(on).not.toContain('fan@example.com');  // the line is the same for every viewer
        // the line is the same for a subscriber and anyone else: the cached page cannot depend on the viewer
        const line = (h: string) => h.split('id="plus-export"')[1].split('</p>')[0];
        expect(line(await html({ preview: true, plus: { email: 'fan@example.com', ...plusRow() } }))).toBe(line(on));
        const off = await html({});
        expect(off).not.toContain('/plus/export/');
        expect(off).not.toContain('id="plus-export"');
    }, 60_000);
});

describe('the basketball depth layer (G-B, ACC-2026-0181)', () => {
    const on = (extra: Record<string, boolean> = {}) => ({ flagOverrides: { 'gop-plus': true, 'bball-war': true, nba: true, ...extra } });

    test('a depth flag is on only for a Plus viewer while gop-plus is on; every other flag is untouched', async () => {
        const { isFeatureEnabled, isFlagLive, BBALL_PLUS_FLAGS } = await import('../src/utils/features');
        expect(isFeatureEnabled('bball-war', on())).toBe(false);
        expect(isFlagLive('bball-war', on())).toBe(true);
        expect(isFeatureEnabled('bball-war', { ...on(), plus: { tier: 'plus' } })).toBe(true);
        expect(isFeatureEnabled('bball-war', on({ 'gop-plus': false }))).toBe(true); // gop-plus off: today's page
        expect(isFeatureEnabled('bball-war', { ...on({ 'bball-war': false }), plus: { tier: 'plus' } })).toBe(false); // its own flag still rules
        expect(isFeatureEnabled('nba', on())).toBe(true); // the league and the free sections stay free
        expect(BBALL_PLUS_FLAGS.size).toBe(32); // 'bball-wall-group' (ACC-2026-0716, 2027-01-02); 'bball-multi-year-impact', 'bball-league-minutes' and 'bball-garbage-free' (2026-12-31); 'bball-career-chart' and 'bball-win-profile' (2026-12-30); 'bball-projected-box' (ACC-2026-0426); 'bball-lineup-finder' and 'bball-player-table' (ACC-2026-0463, 0512); 'bball-bracketology-odds' (owner 2026-12-12, "Bracket free, odds Plus"); 'wnba-current-impact' (NM-0407); 'wnba-play-styles' (NM-0406)
        expect(BBALL_PLUS_FLAGS.has('wnba-play-styles'), 'the WNBA chip is Plus-gated like the NBA one').toBe(true);
        expect(BBALL_PLUS_FLAGS.has('game-finder'), 'the finder is a Plus page of its own, not a section').toBe(false);
        expect(BBALL_PLUS_FLAGS.has('wnba-current-impact')).toBe(true);
        expect(isFeatureEnabled('wnba-current-impact', on({ 'wnba-current-impact': true }))).toBe(false);
        expect(isFeatureEnabled('wnba-current-impact', { ...on({ 'wnba-current-impact': true }), plus: { tier: 'plus' } })).toBe(true);
        for (const f of BBALL_PLUS_FLAGS) expect(FLAGS[f as keyof typeof FLAGS], f).toBeDefined();
    });

    test('the depth pages of their own go to the Plus card; the free boards do not', async () => {
        const { isBasketballPlusPage, isBasketballPath } = await import('../src/utils/plus');
        const live = (flags: string[]) => (f: string) => flags.includes(f);
        const q = (s = '') => new URLSearchParams(s);
        expect(isBasketballPlusPage('/nba/shots', q(), live(['nba', 'bball-league-shots']))).toBe(true);
        expect(isBasketballPlusPage('/nba/players/multi-year', q(), live(['nba', 'bball-multi-year-impact']))).toBe(true);
        expect(isBasketballPlusPage('/nba/players/multi-year', q(), live(['nba'])), 'its flag off: the 404, never a sale').toBe(false);
        expect(isBasketballPlusPage('/nba/series/scorers', q('view=windows'), live(['nba', 'bball-playoff-scorers']))).toBe(true);
        expect(isBasketballPlusPage('/nba/series/scorers', q('season=2026'), live(['nba', 'bball-playoff-scorers'])), 'one postseason is free').toBe(false);
        expect(isBasketballPlusPage('/nba/series/scorers', q('view=windows'), live(['nba'])), 'off: its 404').toBe(false);
        expect(isBasketballPlusPage('/mbb/draft', q('view=seasons&season=2025'), live(['mbb', 'bball-draft-board']))).toBe(true);
        for (const free of ['', 'season=2025', 'view=board']) expect(isBasketballPlusPage('/wbb/draft', q(free), live(['wbb', 'bball-draft-board'])), `draft ${free}`).toBe(false);
        expect(isBasketballPlusPage('/mbb/draft', q('view=seasons'), live(['mbb'])), 'off: its 404').toBe(false);
        expect(isBasketballPlusPage('/wbb/games/find/', q(), live(['wbb', 'game-finder'])), 'the finder is isGameFinderPage').toBe(false);
        expect(isBasketballPlusPage('/mbb/leaderboards', q('board=value'), live(['mbb', 'bball-leaderboards-v2', 'bball-war-boards']))).toBe(true);
        expect(isBasketballPlusPage('/mbb/leaderboards', q('board=value'), live(['mbb', 'bball-war-boards'])), 'leaderboards off: its 404').toBe(false);
        expect(isBasketballPlusPage('/mbb/leaderboards', q('board=lineups'), live(['mbb', 'bball-leaderboards-v2']))).toBe(true);  // the board renders under the leaderboards flag
        // impact beyond BPM (owner 2026-12-11, NM-0374): the college board is RAPM alone, so Plus; a bare college URL is the
        // teams board without Plus, so free; the pros' board is free (BPM), its Season vs Current view (NBA only) Plus
        const v2 = (lg: string) => live([lg, 'bball-leaderboards-v2']);
        expect(isBasketballPlusPage('/mbb/leaderboards', q('board=impact'), live(['mbb', 'bball-leaderboards-v2', 'bball-war-boards', 'bball-lineups']))).toBe(true);
        expect(isBasketballPlusPage('/wbb/leaderboards', q('board=impact'), v2('wbb'))).toBe(true);
        expect(isBasketballPlusPage('/mbb/leaderboards', q(), v2('mbb')), 'a bare college URL: the teams board').toBe(false);
        expect(isBasketballPlusPage('/mbb/leaderboards', q('board=teams'), v2('mbb'))).toBe(false);
        expect(isBasketballPlusPage('/mbb/leaderboards', q('board=impact'), live(['mbb'])), 'leaderboards off: its 404').toBe(false);
        expect(isBasketballPlusPage('/nba/leaderboards', q(), v2('nba'))).toBe(false);
        expect(isBasketballPlusPage('/nba/leaderboards', q('board=impact'), v2('nba'))).toBe(false);
        expect(isBasketballPlusPage('/nba/leaderboards', q('impact=current'), v2('nba'))).toBe(true);
        expect(isBasketballPlusPage('/nba/leaderboards', q('board=impact&impact=current'), v2('nba'))).toBe(true);
        expect(isBasketballPlusPage('/nba/leaderboards', q('board=teams&impact=current'), v2('nba')), 'the view is the impact board\'s').toBe(false);
        expect(isBasketballPlusPage('/wnba/leaderboards', q('board=impact&impact=current'), v2('wnba')), 'the WNBA view is off').toBe(false);
        expect(isBasketballPlusPage('/wnba/leaderboards', q('impact=current'), live(['wnba', 'bball-leaderboards-v2', 'wnba-current-impact'])), 'NM-0407').toBe(true);
        const wnbaOn = { flagOverrides: { 'gop-plus': true, wnba: true, 'bball-leaderboards-v2': true, 'wnba-current-impact': true } };
        expect(isPlusGatedPage('/wnba/leaderboards', wnbaOn, q('impact=current')), 'the middleware gate').toBe(true);
        expect(isPlusGatedPage('/wnba/leaderboards', { flagOverrides: { ...wnbaOn.flagOverrides, 'wnba-current-impact': false } }, q('impact=current'))).toBe(false);
        expect(isBasketballPlusPage('/wnba/leaderboards', q('board=impact'), v2('wnba'))).toBe(false);
        expect(isBasketballPlusPage('/mbb/leaderboards', q(), live(['mbb', 'bball-war-boards']))).toBe(false);
        expect(isBasketballPlusPage('/nba/shots', q(), live(['bball-league-shots'])), 'league off: its 404').toBe(false);
        expect(isBasketballPlusPage('/nba/shots', q(), live(['nba'])), 'page flag off: its 404').toBe(false);
        expect(isPlusGatedPage('/nba/shots', { flagOverrides: { 'gop-plus': true, nba: true, 'bball-league-shots': true } })).toBe(true);
        // before Plus launches ('gop-plus' in preview), a preview viewer keeps today's page
        expect(isPlusGatedPage('/nba/shots', { preview: true, flagOverrides: { nba: true, 'bball-league-shots': true } })).toBe(false);
        expect(isBasketballPath('/nba')).toBe(true);
        expect(isBasketballPath('/nba/team/2')).toBe(true);
        expect(isBasketballPath('/nfl/year/2025')).toBe(false);
        expect(isBasketballPath('/nbax')).toBe(false);
        // the pricing card names only the live parts of the layer
        const { plusGatedPageNames } = await import('../src/utils/plus');
        const names = plusGatedPageNames((f) => ['nba', 'bball-shot-filters', 'bball-on-off'].includes(f));
        expect(names).toContain('basketball on/off and the shot finder');
        expect(plusGatedPageNames((f) => ['bball-on-off'].includes(f)).join()).not.toContain('basketball');  // no league live
    });

    test('once gop-plus is on, only a Plus viewer\'s basketball page skips the shared cache (utils/cacheKey.ts rendersForPlus)', async () => {
        const { rendersForPlus } = await import('../src/utils/cacheKey');
        const { plusViewer } = await import('../src/resources/pro');
        const isPlus = async (c: string) => !!(await plusViewer(c, 'pro-secret'));
        const req = async (path: string, email?: string) => new Request(`https://gameonpaper.com${path}`, { headers: email ? { cookie: `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}` } : {} });
        expect(await rendersForPlus(await req('/nba/team/2', 'fan@example.com'), isPlus), 'gop-plus preview').toBe(false);
        const before = FLAGS['gop-plus'];
        FLAGS['gop-plus'] = 'on';
        try {
            expect(await rendersForPlus(await req('/nba/team/2', 'fan@example.com'), isPlus)).toBe(true);
            expect(await rendersForPlus(await req('/nba/team/2', 'lapsed@example.com'), isPlus), 'lapsed: the cached free page').toBe(false);
            expect(await rendersForPlus(await req('/nba/team/2'), isPlus)).toBe(false);
            expect(await rendersForPlus(await req('/team/2', 'fan@example.com'), isPlus)).toBe(false);
            expect(skipsCache(await req('/nba/team/2', 'fan@example.com')), 'no longer decided without the entitlement').toBe(false);
        } finally { FLAGS['gop-plus'] = before; }
    });

    test('the middleware reads a signed-in visitor\'s entitlement on basketball pages, and a Plus render is no-store', async () => {
        const [plusState, nba] = [FLAGS['gop-plus'], FLAGS['nba']];
        FLAGS['gop-plus'] = 'on';
        FLAGS['nba'] = 'on';
        try {
            const plus = await run('/nba/team/2', { email: 'fan@example.com' });
            expect(plus.locals.plus).toMatchObject({ email: 'fan@example.com' });
            expect(plus.res.status).toBe(200);
            expect(plus.res.headers.get('Cache-Control')).toBe('no-store');
            for (const email of [undefined, 'lapsed@example.com', 'nobody@example.com']) {
                const free = await run('/nba/team/2', { email });
                expect(free.res.status, String(email)).toBe(200); // the free page, never a redirect
                expect(free.locals.plus ?? null, String(email)).toBeNull();
                expect(free.res.headers.get('Cache-Control'), String(email)).toBeNull();
            }
        } finally {
            FLAGS['gop-plus'] = plusState;
            FLAGS['nba'] = nba;
        }
    });
});

describe("the football player page's Passing Direction panel (S2, owner 2026-12-12: Plus with teaser)", () => {
    test('once gop-plus is on and the flag is live, the middleware reads a signed-in visitor\'s entitlement on player pages only', async () => {
        const [plusState, flag] = [FLAGS['gop-plus'], FLAGS['player-pass-direction']];
        FLAGS['gop-plus'] = 'on';
        FLAGS['player-pass-direction'] = 'on';
        try {
            for (const p of ['/players/4433971', '/nfl/players/3139477/']) {
                const fan = await run(p, { email: 'fan@example.com' });
                expect(fan.locals.plus, p).toMatchObject({ email: 'fan@example.com' });
                expect(fan.res.status, p).toBe(200);
                expect((await run(p, { email: 'lapsed@example.com' })).locals.plus, p).toBeFalsy();
                // never a redirect: the free page, with the panel's header and the Plus card
                expect((await run(p)).res.status, p).toBe(200);
            }
            expect((await run('/players/compare', { email: 'fan@example.com' })).locals.plus, 'not a player page').toBeUndefined();
            FLAGS['player-pass-direction'] = 'off';
            expect((await run('/players/4433971', { email: 'fan@example.com' })).locals.plus, 'flag off: no read').toBeUndefined();
            FLAGS['player-pass-direction'] = 'on';
            FLAGS['gop-plus'] = 'preview';
            expect((await run('/players/4433971', { email: 'fan@example.com' })).locals.plus, 'Plus not launched: no read').toBeUndefined();
        } finally { FLAGS['gop-plus'] = plusState; FLAGS['player-pass-direction'] = flag; }
    });

    test('a Plus reader\'s player page skips the shared cache only once the flag is public (utils/cacheKey.ts rendersForPlus)', async () => {
        const { rendersForPlus } = await import('../src/utils/cacheKey');
        const { plusViewer } = await import('../src/resources/pro');
        const isPlus = async (c: string) => !!(await plusViewer(c, 'pro-secret'));
        const req = async (path: string, email?: string) => new Request(`https://gameonpaper.com${path}`, { headers: email ? { cookie: `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}` } : {} });
        const [plusState, flag] = [FLAGS['gop-plus'], FLAGS['player-pass-direction']];
        FLAGS['gop-plus'] = 'on';
        try {
            FLAGS['player-pass-direction'] = 'preview';
            expect(await rendersForPlus(await req('/players/4433971', 'fan@example.com'), isPlus), 'flag in preview').toBe(false);
            FLAGS['player-pass-direction'] = 'on';
            expect(await rendersForPlus(await req('/players/4433971', 'fan@example.com'), isPlus)).toBe(true);
            expect(await rendersForPlus(await req('/nfl/players/3139477', 'fan@example.com'), isPlus)).toBe(true);
            expect(await rendersForPlus(await req('/players/4433971', 'lapsed@example.com'), isPlus)).toBe(false);
            expect(await rendersForPlus(await req('/players/4433971'), isPlus)).toBe(false);
            expect(await rendersForPlus(await req('/team/333', 'fan@example.com'), isPlus)).toBe(false);
        } finally { FLAGS['gop-plus'] = plusState; FLAGS['player-pass-direction'] = flag; }
    });
});

describe("a football team's season page and its longer Similar Seasons list (ACC-2026-0688)", () => {
    test('a subscriber\'s request reads the entitlement and skips the shared cache; everyone else gets the free page', async () => {
        const { rendersForPlus } = await import('../src/utils/cacheKey');
        const { plusViewer } = await import('../src/resources/pro');
        const isPlus = async (c: string) => !!(await plusViewer(c, 'pro-secret'));
        const own = async (path: string, email: string) => rendersForPlus(new Request(`https://gameonpaper.com${path}`, { headers: { cookie: `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}` } }), isPlus);
        const [plusState, flag] = [FLAGS['gop-plus'], FLAGS['similar-team-seasons']];
        FLAGS['gop-plus'] = 'on';
        FLAGS['similar-team-seasons'] = 'on';
        try {
            for (const p of ['/year/2025/team/61', '/nfl/year/2025/team/12']) {
                const fan = await run(p, { email: 'fan@example.com' });
                expect(fan.locals.plus, p).toMatchObject({ email: 'fan@example.com' });
                expect(fan.res.headers.get('Cache-Control'), p).toMatch(/no-store/);
                expect((await run(p, { email: 'lapsed@example.com' })).locals.plus, p).toBeFalsy();
                expect((await run(p)).res.status, p).toBe(200);
                expect([await own(p, 'fan@example.com'), await own(p, 'lapsed@example.com')], p).toEqual([true, false]);
            }
            FLAGS['similar-team-seasons'] = 'off';
            expect((await run('/year/2025/team/61', { email: 'fan@example.com' })).locals.plus, 'flag off: no read').toBeUndefined();
            expect(await own('/year/2025/team/61', 'fan@example.com'), 'flag off').toBe(false);
        } finally { FLAGS['gop-plus'] = plusState; FLAGS['similar-team-seasons'] = flag; }
    });
});

describe("the player page's Value block (owner 2026-12-22 for college, 2026-12-31 for the NFL: a Plus feature)", () => {
    test("alone on, each league's flag opens the entitlement read and the cache skip on its own player pages", async () => {
        const { rendersForPlus } = await import('../src/utils/cacheKey');
        const { plusViewer } = await import('../src/resources/pro');
        const isPlus = async (c: string) => !!(await plusViewer(c, 'pro-secret'));
        const req = async (path: string, email = 'fan@example.com') => new Request(`https://gameonpaper.com${path}`, { headers: { cookie: `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}` } });
        const keep = { ...FLAGS };
        FLAGS['gop-plus'] = 'on';
        FLAGS['player-pass-direction'] = 'preview';
        FLAGS['nfl-player-war'] = 'on';
        FLAGS['cfb-player-war'] = 'on';
        try {
            expect((await run('/players/4433971', { email: 'fan@example.com' })).locals.plus).toMatchObject({ email: 'fan@example.com' });
            expect((await run('/players/4433971', { email: 'lapsed@example.com' })).locals.plus).toBeFalsy();
            expect((await run('/players/4433971')).res.status, 'the free page, never a redirect').toBe(200);
            expect((await run('/nfl/players/3139477', { email: 'fan@example.com' })).locals.plus).toMatchObject({ email: 'fan@example.com' });
            expect((await run('/nfl/players/3139477', { email: 'lapsed@example.com' })).locals.plus).toBeFalsy();
            expect((await run('/nfl/players/3139477')).res.status, 'the free page, never a redirect').toBe(200);
            expect(await rendersForPlus(await req('/players/4433971'), isPlus)).toBe(true);
            expect(await rendersForPlus(await req('/players/4433971', 'lapsed@example.com'), isPlus)).toBe(false);
            expect(await rendersForPlus(await req('/nfl/players/3139477'), isPlus)).toBe(true);
            FLAGS['nfl-player-war'] = 'preview';
            expect((await run('/nfl/players/3139477', { email: 'fan@example.com' })).locals.plus, "the college flag is not the NFL's").toBeUndefined();
            expect(await rendersForPlus(await req('/nfl/players/3139477'), isPlus)).toBe(false);
            FLAGS['cfb-player-war'] = 'preview';
            expect((await run('/players/4433971', { email: 'fan@example.com' })).locals.plus, 'in preview: no read for the public').toBeUndefined();
            expect(await rendersForPlus(await req('/players/4433971'), isPlus)).toBe(false);
        } finally { Object.assign(FLAGS, keep); }
    });
});

// ACC-2026-0423: Model Ratings ('pregame-models') is ESPN's FPI alone, free and the same for every reader, so a subscriber
// gets the shared copy of the Matchup Builder and of a game page (NM-0496)
test("no page with 'pregame-models' reads the entitlement or skips the shared cache for a subscriber", async () => {
    const { rendersForPlus } = await import('../src/utils/cacheKey');
    const { plusViewer } = await import('../src/resources/pro');
    const isPlus = async (c: string) => !!(await plusViewer(c, 'pro-secret'));
    const [plusState, flag] = [FLAGS['gop-plus'], FLAGS['pregame-models']];
    FLAGS['gop-plus'] = 'on';
    FLAGS['pregame-models'] = 'on';
    try {
        const cookie = `${PRO_COOKIE}=${await mintProCookie('fan@example.com', 'pro-secret')}`;
        expect(await rendersForPlus(new Request('https://gameonpaper.com/nba', { headers: { cookie } }), isPlus), 'a subscriber').toBe(true);
        for (const p of ['/game/matchup', '/game/401856682', '/game/401874396']) {
            const { locals, res } = await run(p, { email: 'fan@example.com' });
            expect(locals.plus, p).toBeUndefined();
            expect(res.status, p).toBe(200);
            expect(res.headers.get('Cache-Control'), p).toBeNull();
            expect(await rendersForPlus(new Request(`https://gameonpaper.com${p}`, { headers: { cookie } }), isPlus), p).toBe(false);
        }
    } finally { FLAGS['gop-plus'] = plusState; FLAGS['pregame-models'] = flag; }
});

// NM-0071 (before 'gop-plus' turns on): the gate remembers the page a reader without Plus was sent away from, and the
// sign-in that follows lands back on it instead of /plus.
describe('return-to after sign-in', () => {
    const nextCookie = (res: Response) => (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(`${PLUS_NEXT_COOKIE}=`)) ?? null;

    test('the cookie value: a same-origin page and its query; never sign-in, billing, an API, a download or another origin', () => {
        expect(plusReturnPath(plusNextValue('/year/2025/teams/drive-efficiency?sort=fei_net'))).toBe('/year/2025/teams/drive-efficiency?sort=fei_net');
        expect(plusReturnPath(plusNextValue('/preview/search/seasons?pass_yards=3000'))).toBe('/preview/search/seasons?pass_yards=3000');
        for (const p of ['/pro/login', '/pro/auth', '/preview/pro/google', '/billing/checkout', '/account/email', '/admin', '/api/search',
            '/plus/api/teams', '/plus/export/cfb/x/plays.csv', '/plus/export/xfl/401/plays.csv']) {
            expect(plusNextValue(p), p).toBeNull();
        }
        // the account page itself: signed out, it sends to the sign-in and gets its reader back
        expect(plusReturnPath(plusNextValue('/account'))).toBe('/account');
        // a CSV download is never a landing: its game page, which carries the download link, stands in for it
        for (const [from, to] of [[`/plus/export/cfb/${GAME_ID}/plays.csv`, `/game/${GAME_ID}`], ['/plus/export/nfl/401772510/drives.csv', '/nfl/game/401772510'],
            [`/preview/plus/export/cfb/${GAME_ID}/plays.csv`, `/preview/game/${GAME_ID}`]]) {
            expect(plusReturnPath(plusNextValue(from)), from).toBe(to);
        }
        for (const raw of ['//evil.example/x', '/\\evil.example', 'https://evil.example/', 'evil', '/a\nb', '%2F%2Fevil.example', '%ZZ', '',
            encodeURIComponent('/' + 'a'.repeat(1100))]) {
            expect(plusReturnPath(raw), raw).toBeNull();
        }
        for (const v of ['/x/..//evil.example/p', '/.//evil.example', '/%2e%2e//evil.example']) expect(plusReturnPath(encodeURIComponent(v)), v).toBeNull();
        // dot segments resolve inside the site, and land on the page they name
        expect(plusReturnPath(encodeURIComponent('/a/../pro/login'))).toBeNull();
        expect(plusReturnPath(encodeURIComponent('/x/../search/seasons'))).toBe('/search/seasons');
    });

    test('the gate sets it on a gated page, the game page for a download, never on the API, and only while gop-plus is on', async () => {
        const page = (await run('/year/2025/teams/drive-efficiency?sort=fei_net', { preview: true })).res;
        expect(page.headers.get('Location')).toBe('/pricing#plus');
        const c = nextCookie(page)!;
        expect(c).toMatch(/; Path=\/; Max-Age=1800; Secure; SameSite=Lax$/);
        expect(plusReturnPath(c.split(';')[0].split('=')[1])).toBe('/year/2025/teams/drive-efficiency?sort=fei_net');
        expect(plusReturnPath(nextCookie((await run(`/plus/export/cfb/${GAME_ID}/plays.csv`, { preview: true })).res)!.split(';')[0].split('=')[1])).toBe(`/game/${GAME_ID}`);
        expect(nextCookie((await run('/plus/api/teams', { preview: true })).res)).toBeNull();
        // a subscriber passes the gate, so nothing is set
        expect(nextCookie((await run('/year/2025/teams/drive-efficiency', { preview: true, email: 'fan@example.com' })).res)).toBeNull();
        // off for the viewer: the page is today's, with no cookie
        expect(nextCookie((await run('/year/2025/teams/drive-efficiency')).res)).toBeNull();
    });

    test('a fourth-down link opens in a fresh browser, supersedes an unrelated return and cannot be replayed elsewhere', async () => {
        const target = '/preview/plus/fourth-downs?league=nfl&season=2025';
        const other = plusNextValue('/preview/plus/fourth-downs?season=2025');
        for (const cookie of [undefined, `${PLUS_NEXT_COOKIE}=${other}`]) {
            const token = await createLoginToken('fan@example.com', target);
            const login = await redeemLoginSession(token, 'a'.repeat(64));
            expect(login?.next).toBe(target);
            const response = await proSignInResponse(login!.email, 'pro-secret', 'https://gameonpaper.com/pro/auth',
                { preview: true } as App.Locals, undefined, cookie, login!.next);
            expect(response.headers.get('Location')).toBe(target);
            expect(nextCookie(response)?.includes('Max-Age=0') ?? false).toBe(!!cookie);
            expect(await redeemLoginSession(token, 'b'.repeat(64))).toBeNull();
        }
    });

    test('a sign-in lands on the remembered page and clears it; a refused value and gop-plus off land as before', async () => {
        const plus = { preview: true } as App.Locals;
        const url = 'https://gameonpaper.com/pro/auth';
        const value = plusNextValue('/year/2025/teams/deserved-wins?sort=luck_wins')!;
        const back = await proSignInResponse('fan@example.com', 'pro-secret', url, plus, undefined, `${PLUS_NEXT_COOKIE}=${value}`);
        expect(back.status).toBe(303);
        expect(back.headers.get('Location')).toBe('/year/2025/teams/deserved-wins?sort=luck_wins');
        const set = back.headers.getSetCookie();
        expect(set.some((c) => c.startsWith(`${PRO_COOKIE}=`))).toBe(true);
        expect(set).toContain(`${PLUS_NEXT_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);
        // no cookie: the landing, and nothing cleared
        const plain = await proSignInResponse('fan@example.com', 'pro-secret', url, plus);
        expect(plain.headers.get('Location')).toBe('/plus');
        expect(plain.headers.getSetCookie().some((c) => c.startsWith(`${PLUS_NEXT_COOKIE}=`))).toBe(false);
        // a value naming another origin: the landing, and the cookie is spent
        const evil = await proSignInResponse('fan@example.com', 'pro-secret', url, plus, undefined, `${PLUS_NEXT_COOKIE}=${encodeURIComponent('//evil.example/')}`);
        expect(evil.headers.get('Location')).toBe('/plus');
        expect(evil.headers.getSetCookie()).toContain(`${PLUS_NEXT_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);
        // gop-plus off for the viewer: the landing is /pro as before, and a value left from a time it was on is cleared,
        // so a sign-in after it comes back does not follow it
        const off = await proSignInResponse('coach@example.edu', 'pro-secret', url, {} as App.Locals, undefined, `${PLUS_NEXT_COOKIE}=${value}`);
        expect(off.headers.get('Location')).toBe('/pro');
        expect(off.headers.getSetCookie()).toContain(`${PLUS_NEXT_COOKIE}=; Path=/; Max-Age=0; Secure; SameSite=Lax`);
        // the emailed link's own page (opened in another browser, there is no cookie, or an unrelated one): followed first,
        // checked again like the cookie, which a refused one falls back to, and ignored with gop-plus off
        const at = async (cookie: string | undefined, linkNext: string, locals = plus) =>
            (await proSignInResponse('fan@example.com', 'pro-secret', url, locals, undefined, cookie, linkNext)).headers.get('Location');
        expect(await at(undefined, '/search/seasons?pass_yards=3000')).toBe('/search/seasons?pass_yards=3000');
        expect(await at(`${PLUS_NEXT_COOKIE}=${value}`, '/search/seasons')).toBe('/search/seasons');
        expect(await at(`${PLUS_NEXT_COOKIE}=${value}`, '//evil.example/')).toBe('/year/2025/teams/deserved-wins?sort=luck_wins');
        for (const bad of ['//evil.example/', 'https://evil.example/', '/pro/login']) expect(await at(undefined, bad), bad).toBe('/plus');
        expect(await at(undefined, '/search/seasons', {} as App.Locals)).not.toBe('/search/seasons');
        const offPlain = await proSignInResponse('coach@example.edu', 'pro-secret', url, {} as App.Locals);
        expect(offPlain.headers.getSetCookie().some((c) => c.startsWith(`${PLUS_NEXT_COOKIE}=`))).toBe(false);
    });
});

describe("'plus-teasers': the boards people search for render a teaser instead of the redirect", () => {
    const nextCookie = (res: Response) => (res.headers.getSetCookie?.() ?? []).find((c) => c.startsWith(`${PLUS_NEXT_COOKIE}=`)) ?? null;
    // the Usage boards are Plus pages too (owner 2026-12-12), college and NFL, their teaser this season's default view;
    // basketball's all-time boards (ACC-2026-0360, 'bball-all-time') are teased as football's
    const TEASED = ['/year/2025/teams/drive-efficiency', '/year/2025/teams/position-defense/', '/all-time/players/passing', '/nfl/all-time/players/rushing',
        `/year/${METRIC_YEAR}/players/usage`, `/nfl/year/${METRIC_YEAR}/players/usage`, '/nba/all-time/players/pts', '/wbb/all-time/players/pts_per36',
        '/leaders/teams', '/nfl/leaders/teams?view=programs', '/leaders/special-teams?view=punting', '/coaches/pace?view=seasons', `/year/${METRIC_YEAR}/form`, `/nfl/year/${METRIC_YEAR}/form`];
    beforeEach(() => { FLAGS['plus-teasers'] = 'preview'; });

    test('no entitlement: the page renders (200, no-store) with locals.plusTeaser, and remembers the page', async () => {
        for (const email of [undefined, 'lapsed@example.com']) {
            for (const p of TEASED) {
                const { res, locals, rewrittenTo } = await run(p, { preview: true, email });
                expect(rewrittenTo, `${p} ${email}`).toBeUndefined();
                expect(res.status, p).toBe(200);
                expect(locals.plusTeaser, p).toBe(true);
                expect(res.headers.get('Cache-Control'), p).toBe('no-store');
                expect(plusReturnPath(nextCookie(res)!.split(';')[0].split('=')[1]), p).toBe(p);
            }
        }
    });

    test('the leaders boards for the public, every viewer, gop-plus on and off (ACC-2026-0450)', async () => {
        const names = ['gop-plus', 'plus-teasers', 'team-leaders', 'special-teams-leaders', 'coach-all-time'] as const;
        const was = names.map((n) => FLAGS[n]);
        // Team Leaders for one season, the coach careers and their past seasons: owner 2026-12-31
        const VIEWS = ['/leaders/teams', '/leaders/teams?season=2025', '/leaders/teams?view=programs', '/leaders/special-teams?view=punting', '/coaches/splits?view=seasons', '/coaches/splits', '/year/2025/coaches/splits'];
        const FREE_VIEWS = ['/leaders/special-teams?season=2025', `/year/${METRIC_YEAR}/coaches/splits`];
        // signed out, an account whose Plus lapsed, a subscriber
        const VIEWERS = [undefined, 'lapsed@example.com', 'fan@example.com'];
        try {
            for (const n of names) FLAGS[n] = 'on';
            for (const p of ['', '/nfl']) for (const email of VIEWERS) {
                for (const v of VIEWS) {
                    const { res, locals, rewrittenTo } = await run(p + v, { email });
                    expect(rewrittenTo, `${p}${v} ${email}`).toBeUndefined();
                    expect(locals.plusTeaser, `${p}${v} ${email}`).toBe(email === 'fan@example.com' ? undefined : true);
                    expect(res.headers.get('Cache-Control'), `${p}${v} ${email}`).toBe('no-store');
                }
                for (const v of FREE_VIEWS) expect((await run(p + v, { email })).locals.plusTeaser, `${p}${v} ${email}`).toBeUndefined();
            }
            // teasers off, a reader without Plus goes to the card
            FLAGS['plus-teasers'] = 'off';
            for (const v of VIEWS) expect((await run(v)).res.headers.get('Location'), v).toBe('/pricing#plus');
            FLAGS['gop-plus'] = 'off';
            for (const v of [...VIEWS, ...FREE_VIEWS]) for (const email of VIEWERS) {
                const { res, locals } = await run(v, { email });
                expect(locals.plusTeaser, `${v} ${email}`).toBeUndefined();
                expect(res.headers.get('Location'), `${v} ${email}`).toBeNull();
            }
        } finally { names.forEach((n, i) => { FLAGS[n] = was[i]; }); }
    });

    test('the query pages keep the redirect; a subscriber gets the full page; off for the viewer, nothing changes', async () => {
        for (const p of ['/search/seasons', '/nfl/search/seasons']) {
            const { res, locals } = await run(p, { preview: true });
            expect(res.headers.get('Location'), p).toBe(plusCardFor(p));
            expect(locals.plusTeaser, p).toBeUndefined();
        }
        for (const p of TEASED) {
            const fan = await run(p, { preview: true, email: 'fan@example.com' });
            expect(fan.locals.plusTeaser, p).toBeUndefined();
            expect(fan.locals.plus, p).toMatchObject({ email: 'fan@example.com' });
            expect(nextCookie(fan.res), p).toBeNull();
            const free = await run(p);
            expect(free.locals.plusTeaser, p).toBeUndefined();
            expect(free.res.headers.get('Cache-Control'), p).toBeNull();
        }
        // teasers off for the viewer while gop-plus is on: the redirect, as before
        FLAGS['plus-teasers'] = 'off';
        for (const p of TEASED) {
            const { res, locals } = await run(p, { preview: true });
            expect(res.headers.get('Location'), p).toBe(plusCardFor(p));
            expect(locals.plusTeaser, p).toBeUndefined();
        }
    });

    test('a signed-in admin reads every teased board whole; ?admin_view=live with gop-plus on is the teaser; /plus/** still needs Plus', async () => {
        const withParams = (p: string, q: string) => `${p}${p.includes('?') ? '&' : '?'}${q}`;
        for (const p of TEASED) {
            const admin = await run(p, { preview: true, admin: true });
            expect(admin.rewrittenTo, p).toBeUndefined();
            expect(admin.res.status, p).toBe(200);
            expect(admin.locals.adminPlus, p).toBe(true);
            expect(admin.locals.plusTeaser, p).toBeUndefined();
            expect(admin.locals.plus, p).toBeNull();
            expect(admin.res.headers.get('Cache-Control'), p).toBe('no-store');
            // the anonymous page with Plus launched: the teaser, as a reader without Plus gets it
            const live = await run(withParams(p, 'admin_view=live&flags=gop-plus:on,plus-teasers:on,usage-leaderboard:on,nfl:on,bball-all-time:on,nba:on,wbb:on,team-leaders:on,special-teams-leaders:on,coach-all-time:on,form:on'), { preview: true, admin: true });
            expect(live.locals.adminPlus, p).toBe(false);
            expect(live.locals.plusTeaser, p).toBe(true);
            // without the admin cookie the same URL is a plain reader's: ?admin_view= and ?flags= are inert
            const anon = await run(p, { preview: true });
            expect(anon.locals.adminPlus, p).toBeUndefined();
            expect(anon.locals.plusTeaser, p).toBe(true);
        }
        // the gated pages with no teaser (the finder, a basketball depth board) open for an admin too
        for (const p of ['/games/find', '/nba/games/find/']) {
            const admin = await run(p, { preview: true, admin: true });
            expect(admin.res.headers.get('Location'), p).toBeNull();
            expect(admin.rewrittenTo, p).toBeUndefined();
            expect(admin.res.headers.get('Cache-Control'), p).toBe('no-store');
            expect((await run(p, { preview: true })).res.headers.get('Location'), p).toBe(plusCardFor(p));
        }
        // a basketball depth board (the NBA's Season vs Current impact view), gated once its flags are on for the viewer
        const depth = { path: '/nba/leaderboards', q: 'board=value&impact=current' };
        const depthFlags = { 'gop-plus': true, 'bball-leaderboards-v2': true, 'bball-war-boards': true, 'bball-current-impact': true };
        expect(isPlusGatedPage(depth.path, { preview: true, flagOverrides: depthFlags }, new URLSearchParams(depth.q))).toBe(true);
        const depthAdmin = await run(`${depth.path}?${depth.q}&flags=${Object.keys(depthFlags).map((f) => `${f}:on`).join(',')}`, { preview: true, admin: true });
        expect(depthAdmin.rewrittenTo).toBeUndefined();
        expect(depthAdmin.res.status).toBe(200);
        expect(depthAdmin.res.headers.get('Location')).toBeNull();
        expect(depthAdmin.locals.plusTeaser).toBeUndefined();
        // /plus/** acts on a subscriber's own account (saved teams, exports): an admin without Plus still goes to the card
        const own = await run('/plus/fourth-downs', { preview: true, admin: true });
        expect(own.res.headers.get('Location')).toBe('/pricing#plus');
        // the basketball depth sections follow the same rule once Plus launched
        const launched = { 'gop-plus': true, 'bball-war': true };
        expect(isFeatureEnabled('bball-war', { flagOverrides: launched, adminAuthed: true, adminPlus: true })).toBe(true);
        expect(isFeatureEnabled('bball-war', { flagOverrides: launched, adminAuthed: true, adminPlus: false })).toBe(false);
        expect(isFeatureEnabled('bball-war', { flagOverrides: launched })).toBe(false);
        // and the football player page's Plus sections (Passing Direction, the college Value block)
        expect(playerSectionLocked({ flagOverrides: { 'gop-plus': true }, adminPlus: true })).toBe(false);
        expect(playerSectionLocked({ flagOverrides: { 'gop-plus': true }, adminPlus: false })).toBe(true);
    });

    test('a Usage board teases its default view only: another season or sort redirects there; Plus keeps every view', async () => {
        const home = `/year/${METRIC_YEAR}/players/usage`;
        for (const [p, to] of [['/year/2025/players/usage', home], [`${home}?sort=target_share`, home], [`/year/2019/players/usage/?sort=rz_touches`, home], [`/year/${METRIC_YEAR + 4}/players/usage`, home],
            ['/nfl/year/2025/players/usage?sort=touches', `/nfl${home}`], ['/preview/year/2024/players/usage', `/preview${home}`]]) {
            for (const email of [undefined, 'lapsed@example.com']) {
                const { res, locals } = await run(p, { preview: true, email });
                expect(res.status, p).toBe(302);
                expect(res.headers.get('Location'), p).toBe(to);
                expect(res.headers.get('Cache-Control'), p).toBe('no-store');
                expect(locals.plusTeaser, p).toBeUndefined();
                // no return-to here: the default view's teaser sets its own, which the sign-in then lands on
                expect(nextCookie(res), p).toBeNull();
            }
            const fan = await run(p, { preview: true, email: 'fan@example.com' });
            expect(fan.res.status, p).toBe(200);
            expect(fan.locals.plus, p).toMatchObject({ email: 'fan@example.com' });
            expect(fan.locals.plusTeaser, p).toBeUndefined();
        }
        // the default view, by its explicit sort or one the board does not have (it renders the default sort): the teaser
        for (const p of [`${home}?sort=touch_share`, `${home}?sort=bogus`, `${home}/`]) {
            const { res, locals } = await run(p, { preview: true });
            expect(res.status, p).toBe(200);
            expect(locals.plusTeaser, p).toBe(true);
        }
        // admin params ride along for a signed-in admin only; anyone else's are dropped
        const anon = await run('/year/2025/players/usage?sort=touches&flags=nfl:on', { preview: true });
        expect(anon.res.headers.get('Location')).toBe(home);
        // the other teased boards keep every season and sort
        const { locals } = await run('/year/2024/teams/drive-efficiency?sort=drives_per_game', { preview: true });
        expect(locals.plusTeaser).toBe(true);
    });

    test('promoted with gop-plus: anonymous readers get the teaser, and the boards still skip Workers Caching', async () => {
        FLAGS['gop-plus'] = 'on';
        FLAGS['plus-teasers'] = 'on';
        const { res, locals } = await run(TEASED[0]);
        expect(locals.plusTeaser).toBe(true);
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(skipsCache(new Request(`https://gameonpaper.com${TEASED[0]}`))).toBe(true);
    });
});
