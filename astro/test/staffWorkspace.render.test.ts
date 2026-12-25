import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { withoutRoot } from './helpers/astroRoot';

// The staff workspace (/pro/mbb/staff and /pro/wbb/staff, 'pro-mbb-staff' and 'pro-wbb-staff', ACC-2026-0541): who opens it, and
// its four sheets on the Data API's real 2025-26 rows for Duke and North Carolina, and for South Carolina's and LSU's women
// (fixtures/README.md). The stub answers the page's own queries the way the API filters.
vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret', SDV_API_KEY: 'k', SDV_AUTH_TOKEN: 't' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { SESSION } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { mintProCookie, PRO_COOKIE, proAllows, type ProTier } from '../src/utils/pro';

type Row = Record<string, any>;
type League = 'mbb' | 'wbb';
const fixture = (league: League): Record<string, Row[]> => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/staff-workspace-${league}-2026.json.gz`, import.meta.url))).toString());
const tables = { mbb: fixture('mbb'), wbb: fixture('wbb') };
const plan = (tier: ProTier) => ({ tier, expires: new Date(Date.now() + 30 * 86_400_000).toISOString(), addons: [] as string[] } as any);
const staff = { email: 'coach@example.edu', ...plan('program') };
const PATH = { mbb: '/pro/mbb/staff', wbb: '/pro/wbb/staff' };

let down: string[] = [];
let asked: string[] = [];
const OPS: Record<string, (a: any, b: any) => boolean> = { eq: (a, b) => String(a) === String(b), gte: (a, b) => Number(a) >= Number(b), lte: (a, b) => Number(a) <= Number(b) };
function answer(url: URL): Response {
    const [league, table] = url.pathname.split('/').slice(-2) as [League, string];
    asked.push(table);
    if (down.includes(table)) return new Response('no', { status: 500 });
    let rows = tables[league][table] ?? [];
    for (const [key, value] of url.searchParams) {
        if (['select', 'limit', 'offset', 'order'].includes(key)) continue;
        const [column, op = 'eq'] = key.split('__');
        rows = rows.filter((r) => !(column in r) || OPS[op](r[column], value));
    }
    const order = url.searchParams.get('order');
    if (order) { const c = order.replace('-', ''), s = order.startsWith('-') ? -1 : 1; rows = [...rows].sort((a, b) => (a[c] > b[c] ? s : a[c] < b[c] ? -s : 0)); }
    return Response.json({ data: rows.slice(0, Number(url.searchParams.get('limit') ?? 1000)) });
}

beforeEach(async () => {
    down = []; asked = [];
    SESSION.m.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (input: any) => answer(new URL(input instanceof Request ? input.url : String(input)))));
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(plan('program')));
    await SESSION.put('pro:ent:fan@example.com', JSON.stringify(plan('analyst')));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function respond(query: string, { league = 'mbb' as League, viewer = staff as unknown, locals = { preview: true } as object } = {}) {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const page = league === 'wbb' ? await import('../src/pages/pro/wbb/staff.astro') : await import('../src/pages/pro/mbb/staff.astro');
    return container.renderToResponse(page.default, {
        request: new Request(`https://gameonpaper.com${PATH[league]}?${query}`), locals: { ...locals, pro: viewer } as any,
    });
}
async function render(query: string, league: League = 'mbb') {
    const res = await respond(query, { league });
    expect(res.status).toBe(200);
    return withoutRoot(await res.text());
}
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const clean = (html: string) => expect(text(html)).not.toMatch(/\b(NaN|undefined|null|Infinity)\b/);

describe.each(['mbb', 'wbb'] as const)('who opens it: %s', (league) => {
    const path = PATH[league];
    test('Pro and Program, as the roster reports', () => {
        for (const tier of ['analyst', 'agency', 'pro', 'program'] as ProTier[]) {
            for (const p of [path, `${path}/`]) expect(proAllows(plan(tier), p), `${tier} ${p}`).toBe(tier === 'pro' || tier === 'program');
        }
        expect(proAllows(plan('program'), `${path}/x`)).toBe(false);
    });

    async function run(email: string | null, locals: object = {}, preview = true) {
        const cookie = [preview && `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`, email && `${PRO_COOKIE}=${await mintProCookie(email, 'pro-secret')}`].filter(Boolean).join('; ');
        let to: string | undefined = 'never-called';
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, { headers: { cookie } }), locals: { ...locals }, cache: { set: () => {} },
            redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
        };
        const res: Response = await (onRequest as any)(ctx, async (rewritten?: string) => { to = rewritten; return new Response('ok'); });
        return [res.status, to, res.headers.get('Location')];
    }

    test('the middleware lets a covering plan in, and nobody else', async () => {
        expect(await run('coach@example.edu')).toEqual([200, undefined, null]);
        expect((await run('fan@example.com'))[0]).toBe(302);
        expect((await run(null))[0]).toBe(302);
    });

    test('its flag off: the middleware answers 404 before it reads the plan', async () => {
        // the men's page is one of the 'pro-mbb' section's, whose flag the middleware asks; the women's section is this page alone
        const flag = league === 'mbb' ? 'pro-mbb' : 'pro-wbb-staff';
        expect((await run('coach@example.edu', { flagOverrides: { [flag]: false } }))[1]).toBe('/404');
    });

    test('the page refuses on its own too: its flag off is a 404, no plan goes to /pricing', async () => {
        // the container holds one route, so the rewrite itself is what shows
        for (const off of [{ [`pro-${league}-staff`]: false }, { [league]: false }]) {
            await expect(respond('', { league, locals: { preview: true, flagOverrides: off } })).rejects.toThrow('route /404');
        }
        for (const viewer of [null, { email: 'fan@example.com', ...plan('analyst') }]) {
            const res = await respond('sheet=scout&us=153&them=150&season=2026', { league, viewer });
            expect([res.status, res.headers.get('Location')]).toEqual([302, '/pricing']);
        }
        expect(asked).toEqual([]);
    }, 60_000);
});

describe('the sheets', () => {
    test('nothing picked: it says what to pick and reads nothing', async () => {
        for (const league of ['mbb', 'wbb'] as const) {
            const html = await render('', league);
            expect(text(html)).toContain('Pick an opponent to scout.');
            clean(html);
        }
        expect(asked).toEqual([]);
    }, 60_000);

    test('scouting report', async () => {
        const html = await render('us=153&them=150&season=2026'), t = text(html);
        for (const s of ['Scouting report: Duke Blue Devils', '35-3', 'Defends without fouling: opponents take 0.23 free throws a shot (2nd).', 'Cameron Boozer', 'L 72-73']) expect(t).toContain(s);
        expect(t).toContain('Most used starting five (20 games)');
        clean(html);
    }, 60_000);

    test('pregame: the projection moves with the venue', async () => {
        const [away, home] = [text(await render('sheet=pregame&us=153&them=150&venue=away&season=2026')), text(await render('sheet=pregame&us=153&them=150&venue=home&season=2026'))];
        expect(away).toMatch(/Projected margin DUKE by 13\.1/);
        expect(home).toMatch(/Projected margin DUKE by 7\.3/);
        for (const s of ['Favors North Carolina Tar Heels', 'When UNC has the ball', 'DUKE leads the series, 4-1']) expect(away).toContain(s);
        expect(away).not.toMatch(/\b(NaN|undefined|null|Infinity)\b/);
    }, 60_000);

    test('postgame: the latest game unless one is asked for', async () => {
        const last = await render('sheet=postgame&us=150&season=2026');
        expect(text(last)).toContain('Duke Blue Devils lost to UConn Huskies 73-72.');
        clean(last);
        const win = tables.mbb.schedule.find((g) => Number(g.season) === 2026 && Number(g.home_id) === 150 && Number(g.away_id) === 153)!;
        expect(text(await render(`sheet=postgame&us=150&season=2026&game=${win.id}`))).toContain('Duke Blue Devils beat North Carolina Tar Heels 76-61.');
    }, 60_000);

    test('rotation builder: rendered at the usual minutes, with the projection beside it', async () => {
        const html = await render('sheet=rotation&us=150&them=153&season=2026');
        const minutes = [...html.matchAll(/<input[^>]*staff-min[^>]*>/g)].map((m) => Number(/value="(\d+)"/.exec(m[0])![1]));
        expect(minutes.reduce((a, b) => a + b, 0)).toBe(200);
        expect(text(html)).toMatch(/Duke Blue Devils by 13\.1\s?\. Duke Blue Devils wins 88% of the time/);
        clean(html);
        // the change is measured in the team's possessions, so an opponent or a venue does not move it
        const scale = (h: string) => /&quot;scale&quot;:\[0,([\d.]+)\]/.exec(h)![1];
        expect([scale(html), scale(await render('sheet=rotation&us=150&season=2026'))].map((v) => Number(v).toFixed(3))).toEqual(['0.671', '0.671']);
    }, 60_000);

    test('one table down costs its own panel, not the sheet', async () => {
        down = ['player_box', 'lineup_seasons'];
        const t = text(await render('us=153&them=150&season=2026'));
        expect(t).toContain('Box scores are temporarily unavailable.');
        expect(t).toContain('Lineups are temporarily unavailable.');
        expect(t).toContain('Crashes the offensive glass');
    }, 60_000);
});

describe("the women's sheets", () => {
    test('scouting report', async () => {
        const html = await render('us=2579&them=99&season=2026', 'wbb'), t = text(html);
        for (const s of ['Scouting report: LSU Tigers', '29-6', 'Crashes the offensive glass: rebounds 46.9% of its misses (1st).', 'Mikaylah Williams', 'L 85-87']) expect(t).toContain(s);
        expect(t).toContain('Most used starting five (10 games)');
        expect(t).toContain('Fulwiley · Joyner'); // the lineups are named from the women's own NCAA box
        // links stay in the women's game: its game pages, and its own sheets
        expect(html).toContain('href="/wbb/game/401851616"');
        expect(html).not.toMatch(/href="\/mbb\/|\/pro\/mbb\/staff\?/);
        clean(html);
    }, 60_000);

    test('pregame', async () => {
        const [away, home] = [text(await render('sheet=pregame&us=2579&them=99&venue=away&season=2026', 'wbb')), text(await render('sheet=pregame&us=2579&them=99&venue=home&season=2026', 'wbb'))];
        expect(away).toMatch(/Projected margin SC by 0\.7/);
        expect(home).toMatch(/Projected margin SC by 6\.0/);
        for (const s of ['Favors LSU Tigers', 'SC leads the series, 5-0']) expect(away).toContain(s);
        expect(away).not.toMatch(/\b(NaN|undefined|null|Infinity)\b/);
    }, 60_000);

    test('postgame', async () => {
        const html = await render('sheet=postgame&us=2579&season=2026', 'wbb');
        expect(text(html)).toContain('South Carolina Gamecocks lost to UCLA Bruins 79-51.');
        expect(html).toContain('href="/wbb/game/401856590"');
        clean(html);
    }, 60_000);

    test("rotation builder: the women's study in the note, and the team's own pace in the scale", async () => {
        const html = await render('sheet=rotation&us=99&them=2579&season=2026', 'wbb');
        const minutes = [...html.matchAll(/<input[^>]*staff-min[^>]*>/g)].map((m) => Number(/value="(\d+)"/.exec(m[0])![1]));
        expect(minutes.reduce((a, b) => a + b, 0)).toBe(200);
        expect(text(html)).toContain("16,754 women's games of 2023-24 to 2025-26");
        // LSU plays 79.0 possessions a game
        expect(Number(/&quot;scale&quot;:\[0,([\d.]+)\]/.exec(html)![1]).toFixed(3)).toBe('0.790');
        clean(html);
    }, 60_000);
});

describe('the Pro nav', () => {
    const nav = async (locals: object, props: Record<string, string> = {}) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToString((await import('../src/components/pro/ProNav.astro')).default, { props, locals: locals as any });
    };
    const switcher = (html: string) => html.split('id="pro-nav"')[0];

    test("the women's page is in the switch for a plan that opens it, and nowhere with its flag off", async () => {
        expect(switcher(await nav({ preview: true, pro: staff }))).toContain('href="/pro/wbb/staff"');
        expect(await nav({ preview: true, pro: { email: 'fan@example.com', ...plan('analyst') } })).not.toContain('/pro/wbb');
        expect(await nav({ preview: true, pro: staff, flagOverrides: { 'pro-wbb-staff': false } })).not.toContain('wbb');
    }, 60_000);

    test("from the women's page the men's button keeps the workspace, where it is on", async () => {
        const props = { league: 'wbb', active: 'staff' };
        const html = await nav({ preview: true, pro: staff }, props);
        expect(switcher(html)).toContain('href="/pro/mbb/staff"');
        expect(html.split('id="pro-nav"')[1]).not.toContain('/pro/mbb');
        expect(switcher(await nav({ preview: true, pro: staff, flagOverrides: { 'pro-mbb-staff': false } }, props))).toContain('href="/pro/mbb"');
        expect(switcher(await nav({ preview: true, pro: staff, flagOverrides: { 'pro-mbb': false } }, props))).not.toContain('/pro/mbb');
    }, 60_000);
});
