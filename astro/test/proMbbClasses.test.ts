import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// The men's portal by school (/pro/mbb/classes) and the search's "in the portal" box, 'pro-mbb-portal-views' (ACC-2026-0466).
// The numbers are paid and this repository is public, so every player here is made up.
vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const flags = vi.hoisted(() => ({ off: new Set<string>() }));
vi.mock('../src/utils/features', async (original) => {
    const real = await original<typeof import('../src/utils/features')>();
    return { ...real, isFeatureEnabled: (name: any, locals: any) => !flags.off.has(name) && real.isFeatureEnabled(name, locals) };
});

import { PRO_BUCKET, SESSION } from './helpers/memKV';
import { withoutRoot } from './helpers/astroRoot';
import { onRequest } from '../src/middleware';
import campuses from '../src/static/mbb-campuses.json';
import outline from '../src/static/us-states.json';
import { MBB_MEMBERS_2027 } from '../src/nba/data/mbbMembers';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { isProMbbClassesPath, mintProCookie, PRO_COOKIE, proAllows } from '../src/utils/pro';
import type { MbbEntrant } from '../src/utils/proMbb';
import { campusMiles, classDots, classesHref, classRoutes, isClassSort, portalClasses, sortClasses } from '../src/utils/proMbbClasses';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/pro/mbb/2027/${name}.json`, import.meta.url)).toString();
const KANSAS = 2305, LOUISVILLE = 97, PURDUE = 2509, DUKE = 150, HAWAII = 62;
const base: MbbEntrant = {
    espn_id: 1, name: 'Synthetic Base', position: 'SG', height: null, from_team: 'Kansas', from_team_id: KANSAS, to_team: null, to_team_id: null, entered: null, status: 'Entered',
    stars: null, rank: null, rank_on3: null, war: null, war_lo: null, war_hi: null, war_pct: null, war_tier: null, min: null, bpm: null, bpm_pct: null, rapm: null, rapm_pct: null, proj_bpm: null, has_profile: false,
};
const to = (team: string, id: number | null) => ({ to_team: team, to_team_id: id, status: 'Committed' });
const moves: MbbEntrant[] = [
    { ...base, espn_id: 1, name: 'Synthetic One', ...to('Louisville', LOUISVILLE), war: 4, proj_bpm: 6, has_profile: true },
    { ...base, espn_id: 2, name: 'Synthetic Two', from_team: 'Purdue', from_team_id: PURDUE, ...to('Louisville', LOUISVILLE), war: 1, proj_bpm: 2 },
    { ...base, espn_id: 3, name: 'Synthetic Three', ...to('Louisville', LOUISVILLE) },
    { ...base, espn_id: 4, name: 'Synthetic Four', from_team: 'Louisville', from_team_id: LOUISVILLE, ...to('Kansas', KANSAS), war: 2 },
    // reported, not announced: no arrival at Duke, still a loss for Louisville
    { ...base, espn_id: 5, name: 'Synthetic Five', from_team: 'Louisville', from_team_id: LOUISVILLE, to_team: 'Duke', to_team_id: DUKE, war: 0.5 },
    { ...base, espn_id: 6, name: 'Synthetic Six', from_team: 'Louisville', from_team_id: LOUISVILLE, status: 'Withdrawn', war: 9 },
    { ...base, espn_id: 7, name: 'Synthetic Seven', from_team: 'Nowhere State', from_team_id: 999999, ...to('Kansas', KANSAS), war: -1 },
    { ...base, espn_id: 8, name: 'Synthetic Eight', ...to('Nowhere State', null) },
];
const classes = portalClasses(moves, 2027);
const school = (id: number) => classes.find((c) => c.team_id === id)!;

const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
const plan = (tier: string, ...addons: string[]) => ({ tier, expires, addons } as any);
const pro = { email: 'coach@example.edu', ...plan('pro', 'portal') };
beforeEach(async () => {
    flags.off.clear();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(plan('pro', 'portal')));
    await SESSION.put('pro:ent:noaddon@example.edu', JSON.stringify(plan('pro')));
    await PRO_BUCKET.put('pro/mbb/2027/portal/board.json', JSON.stringify({ ...JSON.parse(fixture('portal/board')), entrants: moves }));
    await PRO_BUCKET.put('pro/mbb/2027/players/index.json', fixture('players/index'));
});

async function run(path: string, opts: { preview?: boolean; email?: string } = {}) {
    const cookie = [
        opts.preview && `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`,
        opts.email && `${PRO_COOKIE}=${await mintProCookie(opts.email, 'pro-secret')}`,
    ].filter(Boolean).join('; ');
    let next: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }), locals: {}, cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async (t?: string) => { next = t; return new Response('ok'); });
    return { to: next, location: res.headers.get('Location') };
}
const pages = { classes: () => import('../src/pages/pro/mbb/classes.astro'), index: () => import('../src/pages/pro/mbb/index.astro'), method: () => import('../src/pages/pro/methodology.astro') };
const respond = async (page: keyof typeof pages, query = '', viewer: unknown = pro) => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    return container.renderToResponse((await pages[page]()).default, { request: new Request(`https://gameonpaper.com/pro/mbb${query}`), locals: { preview: true, pro: viewer } as any });
};
const render = async (page: keyof typeof pages, query = '', viewer: unknown = pro) => withoutRoot(await (await respond(page, query, viewer)).text());
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const rowsOf = (html: string, id: string) => html.split(`id="${id}"`)[1].split('</table>')[0].split('<tr').slice(2).map((r) => text(`<tr${r}`).trim());

describe('the sums', () => {
    test('a commitment is an arrival, everyone not withdrawn is a loss, and an expected player is listed without counting', () => {
        const c = school(LOUISVILLE);
        expect([c.in, c.out, c.war_in, c.war_out, c.net, c.unrated_in, c.unrated_out, c.proj]).toEqual([3, 2, 5, 2.5, 2.5, 1, 0, 4]);
        expect(c.arrivals.map((e) => e.espn_id)).toEqual([1, 2, 3]);
        expect(c.departures.map((e) => e.espn_id)).toEqual([4, 5]);
        const duke = school(DUKE);
        expect([duke.in, duke.expected.length, duke.war_in, duke.net, duke.proj]).toEqual([0, 1, null, null, null]);
    });
    test('a school outside Division I has no class, and its players still count at the other end', () => {
        expect(classes.map((c) => c.team_id).toSorted((a, b) => a - b)).toEqual([LOUISVILLE, DUKE, KANSAS, PURDUE]);
        expect([school(KANSAS).in, school(KANSAS).war_in, school(KANSAS).out, school(KANSAS).unrated_out]).toEqual([2, 1, 3, 2]);
    });
    test('sorts: figures high to low, names a to z, a school with no figure last', () => {
        expect(sortClasses(classes, 'net').map((c) => c.team_id)).toEqual([LOUISVILLE, PURDUE, KANSAS, DUKE]);
        expect(sortClasses(classes, 'team').map((c) => c.team_id)).toEqual([DUKE, KANSAS, LOUISVILLE, PURDUE]);
        expect(['net', 'war_in', 'x', null].map(isClassSort)).toEqual([true, true, false, false]);
    });
    test('links leave the default order out', () => {
        expect([classesHref(), classesHref({ sort: 'net' }), classesHref({ q: 'St. J', sort: 'in' }), classesHref({ team: 97 })])
            .toEqual(['/pro/mbb/classes', '/pro/mbb/classes', '/pro/mbb/classes?q=St.+J&sort=in', '/pro/mbb/classes?team=97']);
    });
});

describe('the map', () => {
    test('every current Division I school has a place, on the canvas', () => {
        const ids = MBB_MEMBERS_2027;
        expect(ids.length).toBeGreaterThan(350);
        expect(ids.filter((id) => !(String(id) in campuses))).toEqual([]);
        const all = portalClasses(ids.map((id) => ({ ...base, from_team_id: id, war: 1 })), 2027);
        for (const d of classDots(all)) expect(d.x > 0 && d.x < outline.width && d.y > 0 && d.y < outline.height, d.school.team).toBe(true);
    });
    test('miles between two schools, null without a place', () => {
        // Lawrence, Kansas to Louisville is about 510 miles; Durham to Honolulu about 4,800
        expect(campusMiles(KANSAS, LOUISVILLE)).toBeGreaterThan(490);
        expect(campusMiles(KANSAS, LOUISVILLE)).toBeLessThan(530);
        expect(campusMiles(DUKE, HAWAII)).toBeGreaterThan(4600);
        expect([campusMiles(KANSAS, null), campusMiles(999999, KANSAS)]).toEqual([null, null]);
    });
    test('dots: the biggest change is drawn first, and a school with no figure has none', () => {
        expect(classDots(classes).map((d) => d.school.team_id)).toEqual([KANSAS, LOUISVILLE, PURDUE]);
        expect(classDots([])).toEqual([]);
    });
    test('one line a school and direction, for announced moves between places we know', () => {
        const { routes } = classRoutes(school(LOUISVILLE))!;
        expect(routes.map((r) => [r.team_id, r.incoming, r.names])).toEqual([
            [KANSAS, true, ['Synthetic One', 'Synthetic Three']], [PURDUE, true, ['Synthetic Two']], [KANSAS, false, ['Synthetic Four']],
        ]);
        // there and back are two different curves
        expect(new Set(routes.map((r) => r.path)).size).toBe(3);
        expect(classRoutes(school(KANSAS))!.routes.map((r) => r.team_id)).toEqual([LOUISVILLE, LOUISVILLE]);
    });
});

describe('who opens it', () => {
    test('the Portal add-on, with the flag on', async () => {
        expect(await run('/pro/mbb/classes', { preview: true, email: pro.email })).toEqual({ to: undefined, location: null });
        for (const email of [undefined, 'noaddon@example.edu']) expect((await run('/pro/mbb/classes?team=97', { preview: true, email })).location, email).toBe('/pricing');
        expect((await run('/pro/mbb/classes', { email: pro.email })).to).toBe('/404');
        expect([proAllows(plan('analyst', 'portal'), '/pro/mbb/classes'), proAllows(plan('program'), '/pro/mbb/classes'), proAllows(plan('pro', 'portal'), '/pro/mbb/classes/97')]).toEqual([true, false, false]);
        for (const p of ['/pro/mbb/classes', '/pro/mbb/classes/']) expect(isProMbbClassesPath(p), p).toBe(true);
        for (const p of ['/pro/mbb', '/pro/mbb/classesx', '/pro/classes']) expect(isProMbbClassesPath(p), p).toBe(false);
    });
    test('its flag off: the page, its link, the box and the methodology line go, and ?portal=1 does nothing', async () => {
        const wide = rowsOf(await render('index', '?q=synthetic'), 'pro-hits');
        flags.off.add('pro-mbb-portal-views');
        for (const p of ['/pro/mbb/classes', '/pro/mbb/classes/', '/pro/mbb/classes?team=97']) expect((await run(p, { preview: true, email: pro.email })).to, p).toBe('/404');
        expect((await run('/pro/mbb/portal', { preview: true, email: pro.email })).to).toBeUndefined();
        const index = await render('index', '?q=synthetic&portal=1');
        expect(index).not.toMatch(/mbb\/classes|pro-portal"|pro-mbb-portal-views/);
        expect(rowsOf(index, 'pro-hits')).toEqual(wide);
        expect(await render('method')).not.toContain('Portal classes');
        const off = await respond('classes').then((res) => res.text(), () => '');
        expect(off).not.toMatch(/data-flag="pro-mbb-portal-views"|pro-class/);
        flags.off.clear();
        expect(await render('index')).toContain('href="/pro/mbb/classes"');
        expect(await render('method')).toContain('Portal classes');
    });
    test('the page asks for the plan again by itself', async () => {
        for (const viewer of [null, { email: 'x@example.edu', ...plan('pro') }]) expect((await respond('classes', '?team=97', viewer)).headers.get('Location')).toBe('/pricing');
    });
});

describe('the pages', () => {
    test('every school: a dot and a row each, most gained first', async () => {
        const html = await render('classes');
        expect(rowsOf(html, 'pro-classes')).toEqual([
            'Louisville Cardinals 3 2 5.00 2.50 +2.50 +4.0', 'Purdue Boilermakers 0 1 — 1.00 -1.00 —', 'Kansas Jayhawks 2 3 1.00 4.00 -3.00 —', 'Duke Blue Devils 0 0 — — — —',
        ]);
        expect(html.split('id="pro-classes-map"')[1].split('</svg>')[0].match(/<circle/g)).toHaveLength(3);
        expect(text(html)).toContain('Louisville Cardinals: 3 in, 2 out, net WAR +2.50');
        expect(html).not.toMatch(/NaN|undefined|\$\d/);
        expect(rowsOf(await render('classes', '?q=kansas&sort=in'), 'pro-classes')).toHaveLength(1);
        expect(text(await render('classes', '?q=zzz'))).toMatch(/No school with a portal move matches .*zzz/);
        expect(await render('classes', '?team=248')).toContain('id="pro-class-none"');
    });
    test('one school: its players, where from and where to, and the lines', async () => {
        const html = await render('classes', '?team=97');
        expect(text(html)).toContain('Louisville Cardinals took 3 and lost 2 in the 2027 window: 5.00 wins above replacement in, 2.50 out, +2.50 net. 1 of these players has no WAR and is left out of the sums.');
        const miles = Math.round(campusMiles(KANSAS, LOUISVILLE)!);
        expect(rowsOf(html, 'pro-class-in')[0]).toBe(`Synthetic One SG Kansas ${miles} 4.00 +6.0`);
        expect(rowsOf(html, 'pro-class-out')[1]).toMatch(/^Synthetic Five SG Duke \(expected\) \d+ 0\.50 —$/);
        expect(html).toContain('href="/pro/mbb/players/1"');
        expect(html).not.toContain('href="/pro/mbb/players/2"'); // no profile file
        expect(html).toContain('href="/pro/mbb/rosters/97"');
        expect(html).not.toMatch(/Synthetic Six|NaN|undefined|\$\d/);
        // roster reports are Pro and Program: an Analyst with the add-on gets no link into /pricing
        expect(await render('classes', '?team=97', { email: 'a@example.edu', ...plan('analyst', 'portal') })).not.toContain('/pro/mbb/rosters/97');
        // expected only: listed, no map
        const duke = await render('classes', '?team=150');
        expect(rowsOf(duke, 'pro-class-in')).toHaveLength(1);
        expect(duke).not.toContain('pro-class-map');
        expect(text(await render('classes', '?team=2305'))).toContain('Nowhere State');
    });
    test('no board yet: it says so', async () => {
        // an empty bucket falls back to the fixtures in a test, so the file is there and holds nothing
        await PRO_BUCKET.put('pro/mbb/2027/portal/board.json', 'null');
        expect(await render('classes', '?team=97')).toContain('id="pro-classes-unavailable"');
    });
    test('the search\'s box keeps this window\'s entrants, and never lists them without a search', async () => {
        const players = JSON.parse(fixture('players/index')).players as { name: string; portal: boolean }[];
        const hits = rowsOf(await render('index', '?q=synthetic&portal=1'), 'pro-hits');
        expect(hits).toHaveLength(players.filter((p) => p.portal && p.name.includes('Synthetic')).length);
        expect(hits.length).toBeLessThan(rowsOf(await render('index', '?q=synthetic'), 'pro-hits').length);
        expect(await render('index', '?q=synthetic&portal=1')).toMatch(/id="pro-portal"[^>]*checked/);
        expect(await render('index', '?portal=1')).not.toContain('id="pro-hits"');
    });
});
