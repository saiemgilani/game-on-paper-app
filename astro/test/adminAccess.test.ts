import './helpers/basketballPreview';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import type { APIContext } from 'astro';
import { JSDOM } from 'jsdom';
import { expect, test, vi } from 'vitest';
import { inspect, samples, selection, audiences, type Selection } from '../src/admin/accessPolicy';
import { isPerViewerRender } from '../src/utils/responsePolicy';
import * as handoff from '../src/admin/accessHandoff';
import AccessPage from '../src/pages/admin/access.astro';
import { renderSample } from '../src/admin/accessFrame';
import { renderLocals } from './helpers/renderLocals';
import { FLAGS, isFlagName } from '../src/utils/features';
import { METRIC_YEAR } from '../src/utils/constants';
import { PLUS_TEASER_ROWS } from '../src/utils/plus';
import { hasPlus, proAllows } from '../src/utils/pro';

const owner = { user: 'owner', role: 'owner', name: 'Owner' } as const;
const guest: Selection = { tier: 'guest', surface: 'preview', addons: [] };
const sample = (path: string) => samples.find(s => s.path === path)!;

test('the comparison covers all tiers, uses registered flags and only fixed internal examples', () => {
    expect(audiences).toEqual(['guest', 'plus', 'analyst', 'pro', 'program', 'agency']);
    expect(new Set(samples.map(s => s.path)).size).toEqual(samples.length);
    for (const s of samples) {
        expect(s.flags.filter(f => !isFlagName(f))).toEqual([]);
        expect(new URL(s.path, 'https://gameonpaper.com').origin).toBe('https://gameonpaper.com');
        if (!s.matrixOnly) expect(s.path).not.toMatch(/admin|billing|account|logout|login|auth|export|file\/|\/api\//);
    }
    expect(selection(new URLSearchParams('tier=owner'))).toBeUndefined();
    expect(selection(new URLSearchParams('surface=admin'))).toBeUndefined();
});

test('plan and add-on policy stays aligned with actual Pro route gates', () => {
    for (const tier of ['analyst', 'pro', 'agency', 'program'] as const) {
        for (const s of samples.filter(s => s.path.startsWith('/pro'))) {
            for (const addons of [[], ['portal'], ['dossier'], ['portal', 'dossier']] as Selection['addons'][]) {
                expect(inspect(s, { ...guest, tier, addons }).access === 'Open', s.path)
                    .toBe(proAllows({ tier, addons, expires: '2099-01-01' }, s.path));
            }
        }
    }
    expect(inspect(sample('/pro/market'), { ...guest, tier: 'plus' }).access).toBe('Restricted');
    expect(inspect(sample('/pro'), { ...guest, surface: 'public', tier: 'pro' }).access).toBe('Off');
    expect(inspect(sample('/games/find'), guest).access).toBe('Plus');
    expect(inspect(sample('/games/find'), { ...guest, tier: 'analyst' }).access).toBe('Open');
    expect(inspect(sample('/nba/shots'), { ...guest, surface: 'launch' }).access).toBe('Plus');
    expect(inspect(sample('/nba/team/1610612751/cap'), guest).access).toBe('Teaser');
    expect(inspect(sample('/nba/team/1610612751/cap'), { ...guest, tier: 'plus' }).access).toBe('Open');
    expect(inspect(sample('/nfl/year/2025/ngs/passing'), guest).access).toBe('Open');
    expect(inspect(sample('/nfl/year/2025/ngs/passing?week=1'), guest).access).toBe('Plus');
    expect(inspect(sample('/nfl/game/401873094'), guest).locals.pro).toBeNull();
});

test('the selected plan distinguishes a missing add-on from an ineligible tier', () => {
    const plan: Selection = { ...guest, tier: 'pro', addons: ['portal'] };
    expect(inspect(sample('/pro/file/pro/coaches/report.pdf'), plan).reason).toBe('Professional plan with dossier add-on required');
    expect(inspect(sample('/pro/portal'), { ...plan, addons: ['dossier'] }).reason).toBe('Professional plan with portal add-on required');
    expect(inspect(sample('/pro/file/pro/2025/players/4433971.pff.pdf'), { ...plan, addons: ['portal', 'dossier'] }).reason)
        .toBe('Program or Agency required');
});

test('MBB reports, files and saved boards enforce separate tier and add-on requirements', () => {
    for (const tier of audiences) {
        const plan = { ...guest, tier };
        const member = tier !== 'guest' && tier !== 'plus';
        const roster = tier === 'pro' || tier === 'program';
        for (const path of ['/pro/mbb/players/5044426', '/pro/file/pro/mbb/2027/players/5044426.pdf']) {
            expect(inspect(sample(path), plan).access).toBe(member ? 'Open' : 'Restricted');
        }
        for (const path of ['/pro/mbb/rosters/97', '/pro/file/pro/mbb/2027/rosters/97.pdf']) {
            expect(inspect(sample(path), plan).access).toBe(roster ? 'Open' : 'Restricted');
        }
        for (const path of ['/pro/mbb/portal', '/pro/file/pro/mbb/2027/portal/board.csv']) {
            expect(sample(path).matrixOnly).toBe(true);
            expect(inspect(sample(path), plan).access).toBe('Restricted');
            expect(inspect(sample(path), { ...plan, addons: ['portal'] }).access).toBe(member ? 'Open' : 'Restricted');
        }
        expect(inspect(sample('/pro/mbb/players/5044426'), { ...plan, surface: 'public' }).access).toBe('Off');
    }
});

// Fixed expectations, separate from the policy functions. A parser or gate change should
// surface here even when the matrix and the middleware change in lockstep.
test.each(audiences)('football board access for %s on all three surfaces with every add-on combination', tier => {
    const paid = ['/leaders/teams', '/leaders/teams?view=programs', '/leaders/special-teams', '/coaches/efficiency?view=seasons'];
    const free = ['/leaders/special-teams?season=2025', `/year/${METRIC_YEAR}/coaches/efficiency`];
    // Plus once it launched, and as its flags leave it until then (owner 2026-12-31)
    const launched = ['/leaders/teams?season=2025', '/coaches/efficiency', '/year/2025/coaches/efficiency'];
    for (const surface of ['public', 'preview', 'launch'] as const) {
        for (const addons of [[], ['portal'], ['dossier'], ['portal', 'dossier']] as Selection['addons'][]) {
            const plan = { tier, surface, addons };
            for (const prefix of ['', '/nfl']) {
                for (const suffix of [...free, ...launched, ...paid]) {
                    const path = prefix + suffix;
                    const route = sample(path);
                    expect(route.matrixOnly, path).toBeFalsy();
                    const { access, locals } = inspect(route, plan);
                    const hidden = surface === 'public' && (paid.includes(suffix) || suffix.startsWith('/leaders/'));
                    const sold = surface === 'launch', subscription = (paid.includes(suffix) || (sold && launched.includes(suffix))) && !hidden;
                    expect(access, path).toBe(hidden ? 'Off' : subscription && tier === 'guest' ? 'Teaser' : 'Open');
                    expect(Boolean(locals.plusTeaser), path).toBe(subscription && tier === 'guest');
                    const personalized = tier !== 'guest' && !hidden && (subscription || suffix.startsWith('/leaders/teams') || (sold && suffix.includes('/coaches/')));
                    expect(locals.plus?.tier, path).toBe(personalized ? tier : undefined);
                    expect(locals.pro, path).toBeNull();
                    if (!hidden) {
                        const url = new URL(path, 'https://gameonpaper.com');
                        expect(isPerViewerRender({ locals }, url), path).toBe(subscription || personalized);
                    }
                }
            }
            for (const [path, addon] of [['/pro/portal', 'portal'], ['/pro/file/pro/coaches/report.pdf', 'dossier']] as const) {
                const route = sample(path);
                const granted = tier !== 'guest' && tier !== 'plus' && addons.includes(addon);
                expect(route.matrixOnly).toBe(true);
                expect(inspect(route, plan).access, path).toBe(surface === 'public' ? 'Off' : granted ? 'Open' : 'Restricted');
            }
        }
    }
});

test('college player frames require player pages even when the WAR section is enabled', async () => {
    const state = FLAGS['player-pages'];
    const next = vi.fn();
    try {
        FLAGS['player-pages'] = 'off';
        for (const path of ['/players/5164313?season=2025', '/players/5079720?season=2026']) {
            expect(inspect(sample(path), guest)).toMatchObject({ access: 'Off', reason: 'player-pages' });
            expect((await renderSample(request(path, 'plus'), next)).status).toBe(403);
        }
        expect(next).not.toHaveBeenCalled();
    } finally {
        FLAGS['player-pages'] = state;
    }
});

test.each(audiences)('college players stay open while launch gates the WAR section for %s', tier => {
    for (const path of ['/players/5164313?season=2025', '/players/5079720?season=2026']) {
        const player = sample(path);
        const plan = { ...guest, tier };
        expect(inspect(player, { ...plan, surface: 'public' })).toMatchObject({ access: 'Open', reason: 'College WAR disabled' });
        expect(inspect(player, plan)).toMatchObject({ access: 'Open', reason: 'College WAR included when populated' });
        const result = inspect(player, { ...plan, surface: 'launch' });
        expect(result.access).toBe('Open');
        expect(result.reason).toBe(tier === 'guest' ? 'College WAR requires Plus' : 'College WAR included when populated');
        expect(result.locals.plus?.tier).toBe(tier === 'guest' ? undefined : tier);
        expect(result.locals.adminPlus).toBe(false);
        expect(result.locals.pro).toBeNull();
    }
});

test.each(audiences)('launch gates the NFL WAR section and Form limits its guest view for %s', tier => {
    const plan = { ...guest, tier };
    const receiver = sample('/nfl/players/16800?season=2024');
    expect(inspect(receiver, { ...plan, surface: 'public' })).toMatchObject({ access: 'Open', reason: 'NFL WAR disabled' });
    for (const surface of ['preview', 'launch'] as const) {
        const view = { ...plan, surface };
        expect(inspect(receiver, view)).toMatchObject({ access: 'Open', reason: surface === 'launch' && tier === 'guest' ? 'NFL WAR requires Plus' : 'NFL WAR included when populated' });
        const expected = tier === 'guest' ? 'Teaser' : 'Open';
        expect(inspect(sample('/nfl/all-time/players/receiving?sort=TEPA'), view).access).toBe(expected);
        for (const prefix of ['', '/nfl']) {
            const path = prefix + '/year/' + METRIC_YEAR + '/form';
            const form = inspect(sample(path), view);
            const improved = inspect(sample(path + '?view=improved'), view);
            expect(form.access).toBe(expected);
            if (tier === 'guest') {
                expect(form.reason).toBe('Default view only, up to ' + PLUS_TEASER_ROWS + ' rows');
                expect(improved).toMatchObject({ access: 'Plus', reason: 'Guests redirect to ' + path });
            } else expect(improved.access).toBe('Open');
        }
    }
});

test('preview distinguishes paid NFL decisions from guest EPA timelines', () => {
    const decisions = sample('/plus/fourth-downs?league=nfl&season=2025');
    expect(inspect(decisions, guest).access).toBe('Plus');
    expect(inspect(decisions, { ...guest, tier: 'plus' }).access).toBe('Open');
    for (const [prefix, team] of [['', '333'], ['/nfl', '12']]) {
        const timeline = sample(`${prefix}/charts/team-epa?team=${team}&from=2025-08-01&to=2026-02-28`);
        expect(inspect(timeline, guest).access).toBe('Open');
        expect(inspect(timeline, { ...guest, surface: 'public' }).access).toBe('Off');
    }
});

test('conference previews follow the college league and conference gates for every tier', () => {
    for (const league of ['mbb', 'wbb']) {
        const board = sample('/' + league + '/conferences');
        expect(board.flags).toEqual([league, 'bball-conferences']);
        expect(board.matrixOnly).toBeFalsy();
        for (const tier of audiences) {
            expect(inspect(board, { ...guest, tier, surface: 'public' }).access).toBe('Off');
            expect(inspect(board, { ...guest, tier }).access).toBe('Open');
            expect(inspect(board, { ...guest, tier, surface: 'launch' }).access).toBe('Open');
        }
    }
});

test.each([
    ['nba', '1629008', '1610612738', 2026, 2027, false],
    ['wnba', '1628932', '1611661328', 2025, 2026, false],
    ['mbb', '4848625', '150', 2026, 2026, true],
    ['wbb', '5239100', '41', 2026, 2026, true],
] as const)('%s keeps the page open when a basketball section requires Plus', (league, player, team, season, teamSeason, college) => {
    const value = sample('/' + league + '/players/' + player + '?season=' + season);
    const wins = sample('/' + league + '/team/' + team + '?season=' + teamSeason);
    for (const route of [value, wins]) {
        expect(inspect(route, { ...guest, surface: 'public' }).access).toBe('Off');
        expect(inspect(route, guest).reason).toContain('included');
    }
    for (const tier of audiences) {
        const launch = { ...guest, tier, surface: 'launch' as const };
        expect(inspect(value, launch)).toMatchObject({ access: 'Open',
            reason: tier === 'guest' ? 'Player WAR requires Plus' : 'Player WAR included when populated' });
        expect(inspect(wins, launch)).toMatchObject({ access: 'Open',
            reason: college && tier === 'guest' ? 'Projected wins included, simulated odds require Plus'
                : 'Projected wins and simulated odds included when populated' });
    }
});

test('admin-access is owner only even with the flag on', async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    const inspectAuth = vi.spyOn(handoff, 'accessHandoff').mockReturnValue({ basic: 'configured', sameSigningKey: true });
    const render = (locals: Partial<App.Locals>, query = '') => container.renderToResponse(AccessPage, {
        request: new Request('https://gameonpaper.com/admin/access?tier=agency&addon=portal&addon=dossier&page=%2Fpro%2Fmarket' + query), locals: renderLocals(locals),
    });
    const allowed = { adminAuthed: true, adminUser: owner, flagOverrides: { 'admin-access': true } };
    for (const locals of [{}, { ...allowed, adminAuthed: false }, { ...allowed, adminUser: undefined },
        { ...allowed, flagOverrides: { 'admin-access': false } },
        { ...allowed, adminUser: { ...owner, role: 'reviewer' as const } }]) {
        expect((await render(locals, '&handoff=check')).status).toBe(404);
    }
    const response = await render(allowed);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    const doc = new JSDOM(await response.text()).window.document;
    const comparison = new JSDOM(await (await render(allowed, '&surface=launch')).text()).window.document;
    const label = (path: string) => comparison.querySelector('[data-route$="' + path + '"] th')?.textContent;
    expect(label('/nfl/players/16800?season=2024')).toContain('Guest · NFL WAR requires Plus');
    expect(label('/nfl/players/16800?season=2024')).toContain('Plus · NFL WAR included when populated');
    expect(label('/players/5164313?season=2025')).toContain('Guest · College WAR requires Plus');
    expect(label('/players/5164313?season=2025')).toContain('Plus · College WAR included when populated');
    expect(label('/nfl/year/' + METRIC_YEAR + '/form')).toContain('Guest · Default view only, up to ' + PLUS_TEASER_ROWS + ' rows');
    expect(label('/mbb/team/150?season=2026')).toContain('Guest · Projected wins included, simulated odds require Plus');
    expect(label('/nba/players/1629008?season=2026')).toContain('Guest · Player WAR requires Plus');
    const report = doc.querySelector('[data-route$="/pro/file/pro/mbb/2027/rosters/97.pdf"]');
    expect(report?.querySelector('[data-access]')?.textContent).toContain('Pro or Program required');
    expect(report?.querySelector('a')).toBeNull();
    expect(inspectAuth).not.toHaveBeenCalled();
    expect(doc.querySelector('#handoff-result')).toBeNull();
    const link = new URL(doc.querySelector<HTMLAnchorElement>('#handoff a')!.href, 'https://gameonpaper.com');
    expect(link.searchParams.get('handoff')).toBe('check');
    expect(link.searchParams.has('sources')).toBe(false);
    expect(link.searchParams.get('page')).toBe('/pro/market');
    expect(link.searchParams.get('tier')).toBe('agency');
    expect(link.searchParams.getAll('addon').sort()).toEqual(['dossier', 'portal']);
    const checked = await render(allowed, '&handoff=check');
    expect(checked.headers.get('Cache-Control')).toContain('no-store');
    const status = new JSDOM(await checked.text()).window.document;
    expect(inspectAuth).toHaveBeenCalledTimes(1);
    expect(status.querySelector('#handoff-result')?.textContent).toContain('Service credentials are set');
    expect(status.querySelector('#handoff-result [role="alert"]')?.textContent).toContain('session signing key');
    expect(status.querySelector('#sources dl')).toBeNull();
    inspectAuth.mockRestore();
    const check = new URL(doc.querySelector<HTMLAnchorElement>('#sources a')!.href, 'https://gameonpaper.com');
    expect(check.searchParams.get('sources')).toBe('check');
    expect(check.searchParams.get('page')).toBe('/pro/market');
    expect(doc.querySelector('#sources dl')).toBeNull();
    expect(doc.querySelectorAll('tr[data-route]')).toHaveLength(samples.length);
    for (const row of doc.querySelectorAll('tr[data-route]')) {
        expect(row.querySelector('td[data-access]')?.getAttribute('data-access')).toBe(row.querySelector('td.chosen')?.textContent);
    }
    expect(doc.querySelectorAll('h1')).toHaveLength(1);
    expect(doc.querySelector('h1')?.textContent).toBe('Route access');
    expect(doc.querySelector('#route-filter')?.getAttribute('aria-controls')).toBe('route-table');
    expect(doc.querySelector('#route-count[role="status"]')?.textContent).toBe(`${samples.length} routes`);
    expect(doc.querySelector('#snapshot[tabindex="-1"]')?.getAttribute('aria-labelledby')).toBe('snapshot-title');
    expect(doc.querySelector('iframe')?.getAttribute('sandbox')).toBe('');
    expect(doc.querySelector('iframe')?.getAttribute('src')).toContain('tier=agency');
});

function request(frame: string, tier = 'guest', method = 'GET') {
    const url = new URL('https://gameonpaper.com/admin/access');
    url.searchParams.set('frame', frame);
    url.searchParams.set('tier', tier);
    const locals = renderLocals({ adminAuthed: true, adminPlus: true, adminUser: owner, preview: true, adminActor: 'owner',
        flagOverrides: { 'gop-plus': true }, pro: { email: 'real@example.invalid', tier: 'agency', expires: '2099-01-01' } });
    return { url, locals, request: new Request(url, { method, headers: { cookie: 'private=1' } }) } as APIContext;
}

test('no rendering arbitrary destinations, downloads, gated pages, reviewer access or POSTs', async () => {
    const next = vi.fn();
    const denied = request('/glossary/');
    denied.locals.adminUser = { ...owner, role: 'reviewer' };
    for (const ctx of [denied, request('/pro'), request('/plus'), request('/admin'), request('//other.test'),
        request('/glossary/?flags=pro:on'), request('/glossary/', 'pro', 'POST'), request('/pro/export', 'program')]) {
        expect((await renderSample(ctx, next)).status).toBeGreaterThanOrEqual(400);
    }
    expect(next).not.toHaveBeenCalled();
});

test('an owner switching back to a guest leaderboard frame never reuses a paid session or cookies', async () => {
    for (const tier of ['guest', 'plus', 'pro', 'program', 'agency', 'guest']) {
        const ctx = request('/leaders/teams?view=programs', tier);
        ctx.locals.plus = { tier: 'plus', email: 'original@example.invalid', expires: '2099-01-01' };
        const next = vi.fn(async (_target?: unknown) => new Response(null, { status: 503 }));
        const result = await renderSample(ctx, next);
        expect(next).toHaveBeenCalledOnce();
        const target = next.mock.calls[0][0];
        expect(target).toBeInstanceOf(Request);
        expect((target as Request).headers.has('cookie')).toBe(false);
        expect((target as Request).url).toBe('https://gameonpaper.com/leaders/teams?view=programs');
        expect(ctx.locals.adminAuthed).toBe(false);
        expect(ctx.locals.adminPlus).toBe(false);
        expect(ctx.locals.pro).toBeNull();
        expect(Boolean(ctx.locals.plusTeaser)).toBe(tier === 'guest');
        if (tier === 'guest') expect(ctx.locals.plus).toBeNull();
        else expect(ctx.locals.plus).toMatchObject({ tier, email: 'viewer@example.invalid' });
        expect(result.status).toBe(502);
        expect(result.headers.get('cache-control')).toBe('private, no-store');
    }
});

test('a render has no operator identity and cannot return a redirect or set cookies', async () => {
    const ctx = request('/glossary/');
    const next = vi.fn(async (_target?: unknown) => {
        return new Response(null, { status: 302, headers: { location: '/admin', 'set-cookie': 'test=1' } });
    });
    const result = await renderSample(ctx, next);
    expect(next).toHaveBeenCalledOnce();
    const target = next.mock.calls[0][0];
    expect(target).toBeInstanceOf(Request);
    expect((target as Request).headers.get('cookie')).toBeNull();
    expect((target as Request).url).toBe('https://gameonpaper.com/glossary/');
    expect(ctx.locals).toMatchObject({ pro: null, plus: null, adminAuthed: false, adminPlus: false });
    expect(ctx.locals.adminUser).toBeUndefined();
    expect(ctx.locals.adminActor).toBeUndefined();
    expect(ctx.locals.flagOverrides).toBeUndefined();
    expect(result.status).toBe(502);
    expect(result.headers.has('location')).toBe(false);
    expect(result.headers.has('set-cookie')).toBe(false);
    expect(result.headers.get('content-security-policy')).toContain('sandbox');
});

test('each paid plan includes Plus and the basketball launch gate uses live feature flags', () => {
    const launch = { ...guest, surface: 'launch' } as const;
    for (const path of ['/games/find', '/nba/shots', '/mbb/leaderboards?board=lineups', '/nba/leaderboards?board=value']) {
        expect(inspect(sample(path), launch).access, path).toBe('Plus');
        for (const tier of audiences) {
            if (tier === 'guest') continue;
            const paid = inspect(sample(path), { ...launch, tier });
            expect(paid.access, tier + path).toBe('Open');
            expect(paid.locals.plus?.tier).toBe(tier);
            expect(hasPlus({ tier, expires: '2099-01-01' })).toBe(true);
        }
    }
    expect(inspect(sample('/nba/shots'), guest).access).toBe('Open');
});

test.each([
    ['/pro/odds', 'pro/odds/odds.json'],
    ['/pro/mbb/players/5044426', 'pro/mbb'],
    ['/pro/mbb/rosters/97', 'pro/mbb'],
    ['/nba/team/1610612751/cap', 'gop_team_cap.json'],
])('missing %s gives the owner a source check without disclosing the response', async (path, source) => {
    const result = await renderSample(request(path, 'pro'), async () => new Response('private detail', { status: 404 }));
    expect(result.status).toBe(502);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    const message = await result.text();
    expect(message).toContain('HTTP 404');
    expect(message).toContain(source);
    expect(message).not.toContain('private detail');
});

test('a thrown render error is private and does not leak its details', async () => {
    const result = await renderSample(request('/glossary/'), async () => { throw new Error('private detail'); });
    expect(result.status).toBe(502);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(await result.text()).not.toContain('private detail');
});

test('a successful snapshot strips navigation, active content, cookies and the target cache policy', async () => {
    const ctx = request('/glossary/');
    const set = vi.fn();
    Object.assign(ctx, { cache: { set } });
    const doc = new JSDOM('<link rel="stylesheet" crossorigin="anonymous" href="/assets/bootstrap.css"><script>test()</script><form><input></form><a href="/account">Account</a>').window.document;
    vi.stubGlobal('HTMLRewriter', class {
        on(selector: string, handler: { element: (el: Element) => void }) {
            doc.querySelectorAll(selector).forEach(el => handler.element(el));
            return this;
        }
        transform(response: Response) { return new Response(doc.documentElement.outerHTML, { headers: response.headers }); }
    });
    try {
        const result = await renderSample(ctx, async () => {
            set({ maxAge: 600 });
            return new Response(doc.documentElement.outerHTML, { headers: {
                'content-type': 'text/html', 'cache-control': 'public', 'set-cookie': 'bad=1', 'x-gop-offline': 'final',
            } });
        });
        expect(result.status).toBe(200);
        expect(set).toHaveBeenLastCalledWith(false);
        expect(result.headers.get('cache-control')).toBe('private, no-store');
        expect(result.headers.has('set-cookie')).toBe(false);
        expect(result.headers.has('x-gop-offline')).toBe(false);
        expect(result.headers.get('content-security-policy')).toContain("style-src 'self' https://gameonpaper.com");
        const page = new JSDOM(await result.text()).window.document;
        expect(page.querySelector('script,a[href],link[crossorigin]')).toBeNull();
        expect(page.querySelector('input[inert]')).toBeTruthy();
    } finally {
        vi.unstubAllGlobals();
    }
});
