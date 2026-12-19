import { selectElement } from '../src/utils/selectElement';
import { describe, expect, test, vi } from 'vitest';

// The game page's admin tools: a per-request flag-state override
// (?admin_view=live|preview; the legacy ?view=live|preview still reads), per-flag overrides (?flags=name:on,name:off) and the
// processing-source switch (?source=). All three are ADMIN tools, so the
// contract under test is mostly negative: for anyone without a valid admin
// session the parameters are inert -- same render, same API request, same
// Workers cache key as today.

vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : undefined) }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

import { onRequest } from '../src/middleware';
import { mintAdminCookie, verifyAdminCookie, ADMIN_COOKIE } from '../src/utils/adminSession';
import { keepPreviewSurface, mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import {
    adminParams, adminToolsHref, applyAdminView, carryAdminParams, currentView, parseFlagOverrides, readAdminView, SELECT_NAV,
    serializeFlagOverrides,
} from '../src/utils/adminView';
import { VIEWS as BRACKETOLOGY_VIEWS } from '../src/routes/basketball/bracketology';
import { CUP_VIEWS } from '../src/routes/basketball/nbaCup';
import { PRO_VIEWS } from '../src/features/playoffPicture/basketball/route';
import { NFL_VIEWS } from '../src/features/playoffPicture/nfl/route';
import { JSDOM, VirtualConsole } from 'jsdom';
import { isFeatureEnabled } from '../src/utils/features';
import { compareSources } from '../src/utils/sourceCompare';

async function run(path: string, cookies: Record<string, string> = {}) {
    const locals: Record<string, unknown> = {};
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }),
        locals,
        cache: { set: () => {} },
        redirect: (l: string) => new Response(null, { status: 302, headers: { Location: l } }),
    };
    const res = await (onRequest as any)(ctx, async () => new Response('ok'));
    return { locals, res };
}

describe('the query parameters are inert without an admin session', () => {
    const path = '/game/401856682?admin_view=preview&flags=agent-demo:on&source=shield';

    test('an anonymous request keeps the public flag state', async () => {
        const { locals } = await run(path);
        expect(locals.adminAuthed).toBeUndefined();
        expect(locals.preview).toBeUndefined();
        expect(locals.flagOverrides).toBeUndefined();
        expect(isFeatureEnabled('agent-demo', locals as any)).toBe(false);
    });

    test('a preview cookie is not an admin session: ?admin_view=live cannot turn it off', async () => {
        const { locals } = await run('/game/401856682?admin_view=live',
            { [PREVIEW_COOKIE]: await mintPreviewCookie('test-secret') });
        expect(locals.preview).toBe(true);
        expect(locals.flagOverrides).toBeUndefined();
    });

    test('an expired admin cookie is no admin session', async () => {
        const stale = await mintAdminCookie('test-secret', Math.floor(Date.now() / 1000) - 13 * 3600);
        const { locals } = await run(path, { [ADMIN_COOKIE]: stale });
        expect(locals.adminAuthed).toBe(false);
        expect(locals.preview).toBeUndefined();
        expect(locals.flagOverrides).toBeUndefined();
    });
});

describe('an authenticated admin overrides the flag state for one request', () => {
    const admin = async () => ({ [ADMIN_COOKIE]: await mintAdminCookie('test-secret') });

    test('?admin_view=live renders what an anonymous visitor gets, despite a preview cookie', async () => {
        const { locals } = await run('/game/401856682?admin_view=live',
            { ...(await admin()), [PREVIEW_COOKIE]: await mintPreviewCookie('test-secret') });
        expect(locals.preview).toBe(false);
        expect(isFeatureEnabled('agent-demo', locals as any)).toBe(false);
        expect(isFeatureEnabled('about-page', locals as any)).toBe(false);
    });

    test('?admin_view=preview turns every preview flag on without a preview cookie', async () => {
        const { locals } = await run('/game/401856682?admin_view=preview', await admin());
        expect(locals.preview).toBe(true);
        expect(isFeatureEnabled('agent-demo', locals as any)).toBe(true);
        expect(isFeatureEnabled('coaches', locals as any)).toBe(true);
    });

    test('a per-flag override moves ONLY that flag', async () => {
        const { locals } = await run('/game/401856682?admin_view=preview&flags=agent-demo:off', await admin());
        expect(isFeatureEnabled('agent-demo', locals as any)).toBe(false);
        expect(isFeatureEnabled('about-page', locals as any)).toBe(true);
        expect(isFeatureEnabled('coaches', locals as any)).toBe(true);
    });

    test('the two compose: Live plus one flag on', async () => {
        const { locals } = await run('/game/401856682?admin_view=live&flags=about-page:on', await admin());
        expect(isFeatureEnabled('agent-demo', locals as any)).toBe(false);
        expect(isFeatureEnabled('about-page', locals as any)).toBe(true);
    });

    test("an admin's render never enters Workers Caching", async () => {
        // ?admin_view=live leaves locals.preview false, so the preview guard alone
        // would have let an admin-only render be cached for everyone.
        const { res } = await run('/game/401856682?admin_view=live', await admin());
        expect(res.headers.get('Cache-Control')).toBe('no-store');
    });

    test('the namespace gates follow the override too', async () => {
        let rewrote: string | undefined;
        const ctx: any = {
            request: new Request('https://gameonpaper.com/nfl/game/401772944?admin_view=preview',
                { headers: { cookie: `${ADMIN_COOKIE}=${await mintAdminCookie('test-secret')}` } }),
            locals: {},
            cache: { set: () => {} },
            redirect: (l: string) => new Response(null, { status: 302, headers: { Location: l } }),
        };
        await (onRequest as any)(ctx, async (r?: string) => { rewrote = r; return new Response('ok'); });
        expect(rewrote).not.toBe('/404');
    });

    test('the legacy ?view=live|preview still works while ?admin_view= is absent', async () => {
        expect((await run('/game/401856682?view=preview', await admin())).locals.preview).toBe(true);
        expect((await run('/game/401856682?view=live',
            { ...(await admin()), [PREVIEW_COOKIE]: await mintPreviewCookie('test-secret') })).locals.preview).toBe(false);
        // the new name wins a clash; an unreadable ?admin_view= falls back to the legacy one
        expect((await run('/game/401856682?view=preview&admin_view=live', await admin())).locals.preview).toBe(false);
        expect((await run('/game/401856682?view=preview&admin_view=nonsense', await admin())).locals.preview).toBe(true);
    });

    test("a page tab's ?view= leaves the override alone", async () => {
        const { locals } = await run('/mbb/bracketology?view=odds&admin_view=preview', await admin());
        expect(locals.preview).toBe(true);
        expect((await run('/mbb/bracketology?view=odds', await admin())).locals.preview).toBeUndefined();
    });
});

describe('the override parsing', () => {
    test('only exact name:on / name:off entries count', () => {
        expect(parseFlagOverrides('a:on,b:off')).toEqual({ a: true, b: false });
        // a half-typed parameter must never silently flip a flag
        expect(parseFlagOverrides('a,b:,:on,c:yes,d:ON')).toEqual({});
        expect(parseFlagOverrides(null)).toEqual({});
        expect(serializeFlagOverrides({ a: true, b: false })).toBe('a:on,b:off');
    });

    test('currentView reads the parameter, then the resolved state', () => {
        const at = (q: string) => new URL(`https://gameonpaper.com/game/1${q}`);
        expect(currentView(at(''), {})).toBe('live');
        expect(currentView(at(''), { preview: true })).toBe('preview');
        expect(currentView(at('?admin_view=live'), { preview: true })).toBe('live');
        expect(currentView(at('?view=live'), { preview: true })).toBe('live');
        expect(currentView(at('?admin_view=nonsense'), {})).toBe('live');
        expect(currentView(at('?view=odds'), { preview: true })).toBe('preview');
    });

    test('no page tab is named live or preview, so the legacy ?view= never means two things', () => {
        const tabs = [...BRACKETOLOGY_VIEWS, ...CUP_VIEWS, ...PRO_VIEWS, ...NFL_VIEWS].map((v) => v.key as string);
        // the scatter's ?view=teams|players and the basketball boards' ?view=values|percentiles
        tabs.push('teams', 'players', 'values', 'percentiles');
        for (const key of tabs) expect(readAdminView(new URLSearchParams({ view: key }))).toBeNull();
    });

    test('applyAdminView leaves locals alone when nothing is asked for', () => {
        const locals: any = { preview: true };
        applyAdminView(new URL('https://gameonpaper.com/game/1'), locals);
        expect(locals).toEqual({ preview: true });
    });
});

describe('the toggle hrefs compose instead of replacing each other', () => {
    const url = new URL('https://gameonpaper.com/nfl/game/401772944?source=shield');

    test('flipping the view keeps the selected source', () => {
        expect(adminToolsHref(url, { view: 'live' })).toBe('/nfl/game/401772944?source=shield&admin_view=live');
    });
    test('flipping the view replaces a legacy ?view=live|preview but keeps a page tab', () => {
        expect(adminToolsHref(new URL('https://gameonpaper.com/game/1?view=preview'), { view: 'live' })).toBe('/game/1?admin_view=live');
        expect(adminToolsHref(new URL('https://gameonpaper.com/game/1?view=preview'), { view: null })).toBe('/game/1');
        expect(adminToolsHref(new URL('https://gameonpaper.com/nba/cup?view=odds'), { view: 'preview' })).toBe('/nba/cup?view=odds&admin_view=preview');
    });
    test('selecting ESPN clears the parameter rather than pinning the default', () => {
        // the no-source request is the one every other viewer makes, and the
        // one whose cache entry the page already filled
        expect(adminToolsHref(url, { source: null })).toBe('/nfl/game/401772944');
    });
    test('a flag override merges into any already present', () => {
        const withFlags = new URL('https://gameonpaper.com/game/1?flags=coaches:on');
        expect(adminToolsHref(withFlags, { flags: { 'final-score-first': false } }))
            .toBe('/game/1?flags=coaches%3Aon%2Cfinal-score-first%3Aoff');
        expect(adminToolsHref(withFlags, { flags: { coaches: null } })).toBe('/game/1');
    });
});

describe('a link followed from an overridden page keeps the override', () => {
    test('a page without the parameters leaves the href byte-identical', () => {
        for (const search of ['', '?', '?q=texas', '?source=espn', '?admin_view=&flags=', '?view=odds', '?view=nonsense']) {
            expect(carryAdminParams('/players/4432577', search)).toBe('/players/4432577');
        }
    });
    test('view and flags are appended, nothing else is', () => {
        expect(carryAdminParams('/players/4432577', '?admin_view=live&flags=site-search:on,player-pages:on&source=cfbd'))
            .toBe('/players/4432577?admin_view=live&flags=site-search%3Aon%2Cplayer-pages%3Aon');
        expect(carryAdminParams('/team/333', '?flags=player-pages:on')).toBe('/team/333?flags=player-pages%3Aon');
    });
    test('an href with its own query string keeps it, and the page wins a clash', () => {
        expect(carryAdminParams('/players/1?season=2024#bio', '?admin_view=preview')).toBe('/players/1?season=2024&admin_view=preview#bio');
        expect(carryAdminParams('/team/333?admin_view=live', '?admin_view=preview')).toBe('/team/333?admin_view=preview');
    });
    test("a page tab's ?view= stays put and is never carried to another page", () => {
        expect(carryAdminParams('/nba/cup?view=odds', '?admin_view=preview')).toBe('/nba/cup?view=odds&admin_view=preview');
        expect(carryAdminParams('/conferences', '?view=odds&admin_view=preview')).toBe('/conferences?admin_view=preview');
    });
    test('a legacy ?view=live|preview is carried under its new name', () => {
        expect(carryAdminParams('/nfl', '?view=preview')).toBe('/nfl?admin_view=preview');
        expect(adminParams('?view=live&admin_view=preview&flags=a:on')).toEqual([['admin_view', 'preview'], ['flags', 'a:on']]);
    });
    test('the parameters survive onto the /preview surface', () => {
        const href = carryAdminParams('/nfl/team/12', '?admin_view=live');
        expect(keepPreviewSurface(href, '/preview/game/401856682')).toBe('/preview/nfl/team/12?admin_view=live');
        expect(keepPreviewSurface(href, '/game/401856682')).toBe('/nfl/team/12?admin_view=live');
    });
});

describe('a navigating select (SELECT_NAV) keeps the override across a tab or season switch', () => {
    test('it runs as a real inline onchange attribute: no name resolves to a document property', () => {
        // An inline handler looks names up on the element and on `document` before the globals, so a bare `URL`
        // is document.URL (a string) there. Render it the way Astro does (& and " escaped), fire a change and
        // check it reached the navigation, which jsdom reports as not implemented, with no other error.
        const errors: string[] = [];
        const virtualConsole = new VirtualConsole();
        virtualConsole.on('jsdomError', (e: Error) => errors.push(e.message));
        const attr = SELECT_NAV.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        const dom = new JSDOM(`<select id="s" onchange="${attr}"><option value="/nba/cup">Groups</option><option value="/nba/cup?view=odds">Odds</option></select>`,
            { url: 'https://gameonpaper.com/nba/cup?admin_view=preview', runScripts: 'dangerously', virtualConsole });
        const select = selectElement(dom.window.document, '#s')!;
        select.value = '/nba/cup?view=odds';
        select.dispatchEvent(new dom.window.Event('change'));
        expect(errors.filter((m) => !/navigation/i.test(m))).toEqual([]);
        expect(errors.some((m) => /navigation/i.test(m))).toBe(true);
    });

    // runs the onchange body with a stand-in location, to read the URL it goes to (jsdom does not navigate)
    const nav = (page: string, value: string) => {
        const loc = new URL(page, 'https://gameonpaper.com');
        const win = { URL, URLSearchParams, location: { href: loc.href, search: loc.search, pathname: loc.pathname } };
        new Function('window', SELECT_NAV).call({ value }, win);
        return win.location.href;
    };
    test("an admin's override rides the tab switch (the ?view= collision)", () => {
        expect(nav('/mbb/bracketology?admin_view=preview', '/mbb/bracketology?view=odds')).toBe('/mbb/bracketology?view=odds&admin_view=preview');
        expect(nav('/nba/standings?view=seeds&admin_view=preview&flags=a:on', '/nba/standings?view=bracket'))
            .toBe('/nba/standings?view=bracket&admin_view=preview&flags=a%3Aon');
    });
    test('a legacy ?view=preview page moves to the new name', () => {
        expect(nav('/nfl/playoff-picture?view=preview', '/nfl/playoff-picture?view=seeds')).toBe('/nfl/playoff-picture?view=seeds&admin_view=preview');
    });
    test('without an override the option is followed as is, on the /preview surface when the page is on it', () => {
        expect(nav('/nba/cup?view=odds', '/nba/cup?season=2026')).toBe('/nba/cup?season=2026');
        expect(nav('/preview/nba/cup', '/nba/cup?view=odds')).toBe('/preview/nba/cup?view=odds');
        // the surface's own root counts as on it; an option already on the surface (or its root) is never re-prefixed
        expect(nav('/preview', '/nba/standings?view=seeds')).toBe('/preview/nba/standings?view=seeds');
        expect(nav('/preview/nba', '/preview')).toBe('/preview');
        expect(nav('/previewer/x', '/nba')).toBe('/nba');
    });
    test('a relative option (the game-set selects: ?games=close) resolves on the page, once on the /preview surface', () => {
        expect(nav('/nba/team/2/2026?admin_view=preview', '?games=close#shots')).toBe('/nba/team/2/2026?games=close&admin_view=preview#shots');
        expect(nav('/preview/nba/team/2/2026', '?games=close')).toBe('/preview/nba/team/2/2026?games=close');
    });
});

describe('the headless minting script', () => {
    test('scripts/mint-admin-cookie.mjs produces a cookie verifyAdminCookie accepts', async () => {
        // The evidence path depends on it: pr-evidence.yml and a local
        // visual-check shoot admin-only UI by presenting this value, and the
        // script repeats adminSession.ts's HMAC because it runs under bare
        // node. If the two ever drift, the screenshots silently go back to
        // showing a page with none of the admin tools in it.
        const { execFileSync } = await import('node:child_process');
        const { fileURLToPath } = await import('node:url');
        const script = fileURLToPath(new URL('../scripts/mint-admin-cookie.mjs', import.meta.url));
        const value = execFileSync(process.execPath, [script, 'test-secret'], { encoding: 'utf8' });
        expect(await verifyAdminCookie(value, 'test-secret')).toBe(true);
        expect(await verifyAdminCookie(value, 'other-secret')).toBe(false);
        const expired = execFileSync(process.execPath, [script, 'test-secret', '-10'], { encoding: 'utf8' });
        expect(await verifyAdminCookie(expired, 'test-secret')).toBe(false);
    });
});

describe('the compare table', () => {
    const payload = (teamFactor: number, plays: any[]) => ({
        teamInfo: { away: { id: '13' }, home: { id: '7' } },
        plays: plays.map((p) => (typeof p === 'string' ? { id: p } : p)),
        advBoxScore: {
            team: [
                { pos_team: 13, EPA_plays: 60 * teamFactor, EPA_per_play: 0.1, EPA_explosive_rate: 0.12 },
                { pos_team: 7, EPA_plays: 70, EPA_per_play: 0.2, EPA_explosive_rate: 0.1 },
            ],
            situational: [{ pos_team: 13, EPA_success_rate: 0.45 }, { pos_team: 7, EPA_success_rate: 0.5 }],
            turnover: [{ pos_team: 13, turnovers: 2 }, { pos_team: 7, turnovers: 1 }],
            drives: [{ pos_team: 13, drives: 11 }, { pos_team: 7, drives: 12 }],
        },
    }) as any;

    test('delta is selected minus ESPN, and rates are in percentage points', () => {
        const c = compareSources(payload(2, ['a', 'b']), payload(1, ['a', 'b']));
        const away = c.teams[0];
        expect(away.id).toBe('13');   // the payload's own column order, away first
        expect(away.rows.map((r) => r.label)).toEqual(
            ['Plays', 'EPA/Play', 'Success Rate', 'Explosive Play Rate', 'Turnovers', 'Drives']);
        expect(away.rows[0].delta).toBe(60);            // 120 - 60
        expect(away.rows[2].selected).toBeCloseTo(45);  // 0.45 -> 45%
        expect(away.rows[2].delta).toBe(0);
        expect(c.teams[1].rows.every((r) => r.delta === 0)).toBe(true);
        expect(c.firstDifference).toBeNull();
    });

    test('a missing ESPN side yields no delta rather than a wrong one', () => {
        const c = compareSources(payload(1, ['a']), null);
        expect(c.teams[0].rows.every((r) => r.espn === null && r.delta === null)).toBe(true);
        expect(c.playsEspn).toBe(0);
        expect(c.firstDifference).toBe('play id a');
    });

    test('the first play id that disagrees is reported, in order, ESPN to ESPN', () => {
        const c = compareSources(payload(1, ['a', 'b', 'c']), payload(1, ['a', 'x', 'c']));
        expect(c.alignment).toBe('id');
        expect(c.firstDifference).toBe('play id b');
        expect(c.playsSelected).toBe(3);
    });
});

describe('aligning two feeds that do not share play ids', () => {
    // The reason this exists: Shield/CBS/Yahoo/Fox mint their own play ids, so
    // an id zip calls every play different and the panel says nothing. The
    // composite key uses only fields the source contract guarantees every
    // adapter emits (contract.py PLAY_FIELDS, required/value level).
    const play = (period: number, clock: string, posTeam: number, down: number, distance: number, id: string) =>
        ({ id, period, clock: { displayValue: clock }, pos_team: posTeam, start: { down, distance } });
    const game = (plays: any[]) => ({ teamInfo: { away: { id: '13' }, home: { id: '7' } }, plays, advBoxScore: {} }) as any;

    const SHIELD = [
        play(1, '15:00', 13, 1, 10, 's1'),
        play(1, '14:22', 13, 2, 7, 's2'),
        play(2, '09:41', 7, 3, 4, 's3'),
    ];
    const ESPN = [
        play(1, '15:00', 13, 1, 10, 'e1'),
        play(1, '14:22', 13, 2, 7, 'e2'),
        play(2, '09:41', 7, 3, 4, 'e3'),
    ];

    test('the same plays line up despite every id differing', () => {
        const c = compareSources(game(SHIELD), game(ESPN), 'shield');
        expect(c.alignment).toBe('composite');
        expect(c.firstDifference).toBeNull();
        expect(c.unmatchedSelected).toBe(0);
        expect(c.unmatchedEspn).toBe(0);
        // the same payloads on the id path would call the first play different
        expect(compareSources(game(SHIELD), game(ESPN), 'espn').firstDifference).toBe('play id s1');
    });

    test('a real divergence is still reported, labelled without an id', () => {
        const c = compareSources(game(SHIELD), game([ESPN[0], play(1, '14:22', 13, 2, 9, 'e2'), ESPN[2]]), 'shield');
        expect(c.firstDifference).toBe('Q1 14:22, 2nd & 7, team 13');
        expect(c.unmatchedSelected).toBe(1);
        expect(c.unmatchedEspn).toBe(1);
    });

    test('a play ESPN does not carry counts as unmatched, not as a whole-game mismatch', () => {
        const c = compareSources(game(SHIELD), game([ESPN[0], ESPN[2]]), 'shield');
        expect(c.unmatchedSelected).toBe(1);
        expect(c.unmatchedEspn).toBe(0);
    });

    test('a play missing a key field falls back to its ordinal within the period', () => {
        const partial = [play(1, '15:00', 13, 1, 10, 's1'), { id: 's2', period: 1 }];
        const c = compareSources(game(partial), game([ESPN[0], { id: 'e2', period: 1 }]), 'shield');
        expect(c.firstDifference).toBeNull();
        expect(compareSources(game(partial), game([ESPN[0]]), 'shield').firstDifference).toBe('Q1 play 2');
    });

    test('a failover to ESPN goes back to ids: the served source decides, not the requested one', () => {
        // ?source=shield that fell back means both payloads ARE ESPN
        const c = compareSources(game(ESPN), game(ESPN), 'espn');
        expect(c.alignment).toBe('id');
        expect(c.firstDifference).toBeNull();
    });
});
