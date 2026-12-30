import { beforeEach, describe, expect, test, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Football transfer fit (/pro/fit, 'pro-football-fit', ACC-2026-0482): who opens it, the search and the report. The numbers are
// paid and this repository is public, so every row under fixtures/pro/2027/fit/ is made up.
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
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { mintProCookie, PRO_COOKIE, proAllows } from '../src/utils/pro';
import { fitReport, isProKey, PRO_SEASON } from '../src/resources/pro';
import { isFitIndex, isFitReport, isProFitPath, searchFit, type FitIndex, type FitReport } from '../src/utils/proFit';

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/pro/2027/fit/${name}.json`, import.meta.url)).toString());
const index = read<FitIndex>('index');
const wr = read<FitReport>('2');
const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
const plan = (tier: string, ...addons: string[]) => ({ tier, expires, addons } as any);
const pro = { email: 'agent@example.com', ...plan('agency', 'portal') };
const SEARCH = '../src/pages/pro/fit/index.astro';
const REPORT = '../src/pages/pro/fit/[id].astro';
const put = (name: string, doc: unknown) => PRO_BUCKET.put(`pro/${PRO_SEASON + 1}/fit/${name}.json`, JSON.stringify(doc));

beforeEach(async () => {
    flags.off.clear();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    await SESSION.put('pro:ent:agent@example.com', JSON.stringify(plan('agency', 'portal')));
    await SESSION.put('pro:ent:noaddon@example.com', JSON.stringify(plan('agency')));
    await put('index', index);
    await put('2', wr);
    await put('1003', read('1003'));
});

async function run(path: string, opts: { preview?: boolean; email?: string } = {}) {
    const cookie = [
        opts.preview && `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`,
        opts.email && `${PRO_COOKIE}=${await mintProCookie(opts.email, 'pro-secret')}`,
    ].filter(Boolean).join('; ');
    let to: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }), locals: {}, cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async (t?: string) => { to = t; return new Response('ok'); });
    return { to, status: res.status, location: res.headers.get('Location'), cache: res.headers.get('Cache-Control') };
}
const respond = async (path: string, viewer: unknown = pro) => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const id = /^\/pro\/fit\/([^/?]+)/.exec(path)?.[1];
    const { default: Page } = await import(/* @vite-ignore */ id ? REPORT : SEARCH);
    return container.renderToResponse(Page, { params: id ? { id } : {}, request: new Request(`https://gameonpaper.com${path}`), locals: { preview: true, pro: viewer } as any });
};
const render = async (path: string) => withoutRoot(await (await respond(path)).text());
const table = (html: string, id: string) => html.split(`id="${id}"`)[1].split('</table>')[0];
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

describe('who opens it', () => {
    test('the Portal add-on, with the flag on', async () => {
        for (const p of ['/pro/fit', '/pro/fit/2']) {
            expect(await run(p, { preview: true, email: pro.email }), p).toMatchObject({ to: undefined, location: null, cache: 'no-store' });
            for (const email of [undefined, 'noaddon@example.com']) expect((await run(p, { preview: true, email })).location, p).toBe('/pricing');
            expect((await run(p, { email: pro.email })).to, p).toBe('/404');
        }
    });

    test('no file of it is a download, for any plan', async () => {
        expect(isProKey('pro/2027/fit/2.json')).toBe(false);
        for (const tier of ['analyst', 'pro', 'program', 'agency']) expect(proAllows(plan(tier, 'portal', 'dossier'), '/pro/file/pro/2027/fit/2.pdf'), tier).toBe(false);
        expect((await run('/pro/file/pro/2027/fit/2.pdf', { preview: true, email: pro.email })).status).toBe(403);
    });

    test('its own flag off: both pages and their links go, the Portal Board stays', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Board } = await import('../src/pages/pro/portal.astro');
        const { default: Method } = await import('../src/pages/pro/methodology.astro');
        const show = async (page: any, path: string) => container.renderToString(page, { request: new Request(`https://gameonpaper.com${path}`), locals: { preview: true, pro } as any });
        expect(await show(Board, '/pro/portal')).toContain('href="/pro/fit"');
        // the nav's rule: signed in, only what the plan opens; signed out, every section
        const nav = async (viewer: unknown) => container.renderToString(Method, { request: new Request('https://gameonpaper.com/pro/methodology'), locals: { preview: true, pro: viewer } as any });
        expect(await nav({ email: 'x@example.com', ...plan('agency') })).not.toContain('href="/pro/fit"');
        expect(await nav(null)).toContain('href="/pro/fit"');
        expect(await show(Method, '/pro/methodology')).toContain('id="transfer-fit"');
        flags.off.add('pro-football-fit');
        for (const p of ['/pro/fit', '/pro/fit/', '/pro/fit/2']) expect((await run(p, { preview: true, email: pro.email })).to, p).toBe('/404');
        expect((await run('/pro/portal', { preview: true, email: pro.email })).to).toBeUndefined();
        for (const [page, path] of [[Board, '/pro/portal'], [Method, '/pro/methodology']] as const) expect(await show(page, path), path).not.toMatch(/href="\/pro\/fit"|id="transfer-fit"/);
    });

    test('the pages ask again by themselves', async () => {
        for (const p of ['/pro/fit', '/pro/fit/2']) {
            for (const viewer of [null, { email: 'x@example.com', ...plan('agency') }]) expect((await respond(p, viewer)).headers.get('Location'), p).toBe('/pricing');
            flags.off.add('pro-football-fit');
            // the container has no /404 route to rewrite to, so the refusal is that error and nothing else
            await expect(respond(p), p).rejects.toThrow(/404/);
            flags.off.clear();
        }
    });

    test('the path is these pages alone', () => {
        for (const p of ['/pro/fit', '/pro/fit/', '/pro/fit/2']) expect(isProFitPath(p), p).toBe(true);
        for (const p of ['/pro/fits', '/pro/mbb/fit', '/pro', '/x/pro/fit']) expect(isProFitPath(p), p).toBe(false);
    });
});

describe('the search', () => {
    test('a name or a school, in any case; nothing asked is everyone', () => {
        const ids = (q: string) => searchFit(index, q).map((p) => p.espn_id);
        expect(ids('')).toEqual([2, 1003]);
        expect(ids(' RECEIV ')).toEqual([2]);
        expect(ids('fixture old')).toEqual([2, 1003]);
        expect(ids('nobody')).toEqual([]);
    });

    test('the page links each report and keeps an admin\'s settings', async () => {
        const html = await render('/pro/fit?q=tackle&flags=plus-teasers:on');
        const t = table(html, 'pro-fit-players');
        expect(t).toMatch(/href="\/pro\/fit\/1003\?flags=plus-teasers%3Aon"/);
        expect(text(t)).toContain('Fixture Tackle OT Fixture Old');
        expect(t).not.toContain('Fixture Receiver');
        expect(html).toMatch(/type="hidden" name="flags" value="plus-teasers:on"/);
        expect(text(html)).toContain('for the 2027 season');
    });

    test('no match, no reports, no file: each says so', async () => {
        expect(text(await render('/pro/fit?q=%3Cb%3Enobody'))).toContain('No report matches &quot;&lt;b&gt;nobody&quot;.');
        await put('index', { ...index, players: [] });
        expect(text(await render('/pro/fit'))).toContain('No reports yet.');
        for (const bad of [{}, { players: {} }, []]) {
            await put('index', bad);
            await PRO_BUCKET.put(`pro/${PRO_SEASON}/fit/index.json`, 'not json');
            const html = await render('/pro/fit');
            expect(html).toContain('id="pro-fit-unavailable"');
            expect(html).not.toContain('id="pro-fit-search"');
        }
    });

    test('the first 50', async () => {
        await put('index', { ...index, players: Array.from({ length: 60 }, (_, i) => ({ ...index.players[0], espn_id: 5000 + i })) });
        const html = await render('/pro/fit');
        expect(html.match(/href="\/pro\/fit\/\d+"/g)).toHaveLength(50);
        expect(text(html)).toContain('The first 50 of 60.');
    });
});

describe('the report', () => {
    test('the schools in order, with the reasons and the expected plays', async () => {
        const html = await render('/pro/fit/2');
        expect(text(html)).toContain('Fixture Receiver WR, Fixture Old (FBS), from Fixtureville, TX');
        const kpis = text(html.split('id="pro-kpis"')[1].split('<h2')[0]);
        expect(kpis).toContain('In 2026 61 runs and catches');
        expect(kpis).toContain("Share 24% of Fixture Old's WR plays");
        expect(kpis).toContain('These ten 38%');
        const t = table(html, 'pro-fit');
        expect([...t.matchAll(/data-team="(\d+)"/g)].map((m) => m[1])).toEqual(['9001', '9002', '9003']);
        const row = (id: number) => text(t.split(`data-team="${id}"`)[1].split('</tr>')[0]);
        expect(row(9001)).toContain('1 Fixture State Fixture East 21.0% 34 4 to 71 +8.4 40 2.3');
        // the reasons have a row of their own under the school, across the other columns
        expect(text(t.split('data-why="9001"')[1].split('</tr>')[0])).toContain('In his home state. Takes many WR transfers.');
        expect(t.split('data-why="9001"')[1]).toMatch(/^[^]*?colspan="7"/);
        expect(t).not.toContain('data-why="9003"');
        // no conference, no reasons, no rating and no distance leave gaps, not words
        expect(row(9003)).toContain('3 Fixture College 6.3% 29 0 to 60 — — 0.3');
        expect(text(html)).toContain('Expected runs and catches are for a full season.');
        expect(html).not.toMatch(/NaN|undefined|\$\d|>null|null /);
        const heads = t.split('</thead>')[0].match(/<th[\s>]/g)!.length;
        for (const r of t.split('data-team=').slice(1)) expect(r.split('</tr>')[0].match(/<td[\s>]/g)).toHaveLength(heads);
    });

    test('a position with no play count, and chances that failed their test, take their columns with them', async () => {
        const ol = await render('/pro/fit/1003');
        expect(text(table(ol, 'pro-fit'))).not.toMatch(/Expected|\d to \d/);
        expect(text(ol)).toContain('plays are not counted at this position');
        expect(text(ol)).toContain('Fixture Tackle OT, Fixture Old (Power conference) ');
        await put('2', { ...wr, top10_chance: null, schools: wr.schools.map((s) => ({ ...s, chance: null })) });
        const html = await render('/pro/fit/2');
        expect(text(table(html, 'pro-fit'))).not.toMatch(/Chance|\d%/);
        expect(text(html)).toContain('These ten —');
    });

    test('it never says how often a list was right, even if a file carries it', async () => {
        await put('2', { ...wr, accuracy: { top10: 0.4321, nearest_home: 0.1234 }, headlines: ['Lists like this held the real school for 43% of transfers.'] });
        const html = await render('/pro/fit/2');
        expect(html).toContain('id="pro-fit"');
        expect(html).not.toMatch(/43%|0\.4321|12%|held the real school|we tested/i);
    });

    test('a school opens its Portal Match only while that page is on', async () => {
        expect(table(await render('/pro/fit/2'), 'pro-fit')).toContain('href="/pro/portal/match?team=9001"');
        flags.off.add('pro-portal-match');
        expect(table(await render('/pro/fit/2'), 'pro-fit')).not.toContain('<a ');
    });

    test('only a plain id reads a file', async () => {
        const get = vi.spyOn(PRO_BUCKET, 'get');
        for (const id of ['index', '../2027/players/2', '2.json', '', '1e3']) expect(await fitReport(id), id).toBeNull();
        expect(get).not.toHaveBeenCalled();
        get.mockRestore();
        expect(await fitReport('424242')).toBeNull();
    });

    test('a file missing anything the page prints counts as not there', () => {
        expect(isFitReport(wr)).toBe(true);
        expect(isFitReport(read('1003'))).toBe(true);
        const without = (o: object, k: string) => Object.fromEntries(Object.entries(o).filter(([key]) => key !== k));
        const [first, ...rest] = wr.schools;
        for (const k of ['season', 'rendered', 'data', 'player', 'schools', 'top10_chance', 'limits']) expect(isFitReport(without(wr, k)), k).toBe(false);
        for (const k of ['espn_id', 'name', 'group', 'team_id', 'team', 'level', 'plays', 'share', 'unit']) expect(isFitReport({ ...wr, player: without(wr.player, k) }), k).toBe(false);
        for (const k of ['rank', 'team_id', 'team', 'chance', 'rating', 'home_miles', 'taken_group', 'reasons', 'plays_lo', 'plays_hi']) expect(isFitReport({ ...wr, schools: [without(first, k), ...rest] }), k).toBe(false);
        for (const bad of [null, [], { ...wr, schools: [] }, { ...wr, schools: [null] }, { ...wr, schools: [{ ...first, rating: '8.4' }] }, { ...wr, player: { ...wr.player, unit: null } }]) expect(isFitReport(bad)).toBe(false);
        expect(isFitIndex(index)).toBe(true);
        for (const bad of [without(index, 'season'), without(index, 'rendered'), { ...index, players: [null] }, { ...index, players: [{}] }]) expect(isFitIndex(bad)).toBe(false);
    });

    test('the league switch keeps the section only while this one is on', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Nav } = await import('../src/components/pro/ProNav.astro');
        const nav = async () => container.renderToString(Nav, { props: { active: 'fit', league: 'mbb' }, request: new Request('https://gameonpaper.com/pro/mbb/fit'), locals: { preview: true, pro } as any });
        expect(await nav()).toMatch(/href="\/pro\/fit"[^>]*>College football</);
        flags.off.add('pro-football-fit');
        expect(await nav()).toMatch(/href="\/pro"[^>]*>College football</);
    });

    test('last season\'s reports still open once the season turns over', async () => {
        await PRO_BUCKET.put(`pro/${PRO_SEASON}/fit/77.json`, JSON.stringify({ ...wr, season: PRO_SEASON }));
        expect((await fitReport('77'))?.season).toBe(PRO_SEASON);
    });
});
