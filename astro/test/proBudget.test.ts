import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Roster Budget (/pro/budget, 'pro-budget', ACC-2026-0476): who opens it, how an amount and a split are read, and the page.
// The numbers are paid and this repository is public, so fixtures/pro/2026/budget.json is made up.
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
import { isProKey, PRO_SEASON } from '../src/resources/pro';
import { BUDGET_GROUPS, budgetRows, isBudgetDoc, isProBudgetPath, parseAmount, readSplit, shareRange, signedPoints, usd, usualShares, type BudgetDoc } from '../src/utils/proBudget';

const doc: BudgetDoc = JSON.parse(readFileSync(new URL('./fixtures/pro/2026/budget.json', import.meta.url)).toString());
const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
const plan = (tier: string) => ({ tier, expires, addons: [] } as any);
const pro = { email: 'coach@example.edu', ...plan('pro') };
const PAGE = '../src/pages/pro/budget.astro';
const typed = (...n: (number | string)[]) => Object.fromEntries(BUDGET_GROUPS.map((g, i) => [g, String(n[i] ?? '')]));

beforeEach(async () => {
    flags.off.clear();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(plan('pro')));
    await SESSION.put('pro:ent:solo@example.edu', JSON.stringify(plan('solo')));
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
    return { to, location: res.headers.get('Location'), cache: res.headers.get('Cache-Control') };
}
const respond = async (query = '', viewer: unknown = pro) => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import(/* @vite-ignore */ PAGE);
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/pro/budget${query}`), locals: { preview: true, pro: viewer } as any });
};
const render = async (query = '') => withoutRoot(await (await respond(query)).text());
const table = (html: string, id: string) => html.split(`<table class="table table-sm mb-1" id="${id}"`)[1].split('</table>')[0];
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const row = (html: string, id: string, key: string) => text('<tr ' + table(html, id).split(`="${key}"`)[1].split('</tr>')[0]);
const inputs = (html: string) => [...table(html, 'pro-budget').matchAll(/<input[^>]*value="([^"]*)"/g)].map((m) => m[1]);

describe('who opens it', () => {
    test('the Pro and Program plans, with the flag on; the file itself is never a download', async () => {
        expect(await run('/pro/budget?team=9001', { preview: true, email: pro.email })).toEqual({ to: undefined, location: null, cache: 'no-store' });
        for (const email of [undefined, 'solo@example.edu']) expect((await run('/pro/budget', { preview: true, email })).location, email).toBe('/pricing');
        expect((await run('/pro/budget', { email: pro.email })).to).toBe('/404');
        for (const [tier, ok] of [['pro', true], ['program', true], ['solo', false]] as const) expect(proAllows(plan(tier), '/pro/budget'), tier).toBe(ok);
        expect(isProKey('pro/2026/budget.json')).toBe(false);
    });

    test('its own flag off: the page and its links go, the rest of Pro stays', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Method } = await import('../src/pages/pro/methodology.astro');
        const method = () => container.renderToString(Method, { request: new Request('https://gameonpaper.com/pro/methodology'), locals: { preview: true, pro } as any });
        expect(await method()).toContain('id="roster-budget"');
        expect(await method()).toContain('href="/pro/budget"');
        flags.off.add('pro-budget');
        for (const p of ['/pro/budget', '/pro/budget/', '/pro/budget?team=9001']) expect((await run(p, { preview: true, email: pro.email })).to, p).toBe('/404');
        expect((await run('/pro/rosters', { preview: true, email: pro.email })).to).toBeUndefined();
        expect(await method()).not.toMatch(/pro\/budget|roster-budget/);
        expect(await respond('').then((res) => res.text(), () => '')).not.toMatch(/data-flag="pro-budget"|budget-amount/);
    });

    test('the page asks again by itself', async () => {
        for (const viewer of [null, { email: 'x@example.edu', ...plan('solo') }]) expect((await respond('', viewer)).headers.get('Location')).toBe('/pricing');
    });

    test('the path is the page alone', () => {
        for (const p of ['/pro/budget', '/pro/budget/']) expect(isProBudgetPath(p), p).toBe(true);
        for (const p of ['/pro/budgets', '/pro', '/pro/mbb/budget', '/x/pro/budget']) expect(isProBudgetPath(p), p).toBe(false);
    });
});

describe('what was typed', () => {
    test('an amount, in the ways people write one', () => {
        for (const [raw, n] of [['12,000,000', 12e6], ['$12.5m', 12.5e6], [' 800K ', 8e5], ['12 000 000', 12e6], ['.5M', 5e5], ['100m', 1e8], ['10000', 1e4]] as const) expect(parseAmount(raw), raw).toBe(n);
        for (const raw of ['', null, undefined, '12', '9999', '-5m', '101m', '1e9', '12mm', 'lots', '$', '1.2.3m', 'NaN', 'Infinity']) expect(parseAmount(raw), String(raw)).toBeNull();
    });

    test('nothing, or only zeros and words: the usual split', () => {
        for (const t of [{}, typed(0, 0, 0), typed('x', '-5', 'NaN', 'Infinity')]) expect(readSplit(t, doc, 'power')).toEqual({ shares: usualShares(doc, 'power'), custom: false, typed: null });
    });

    test('percentages are scaled to add up to 100, and it says when they did not', () => {
        const even = readSplit(typed(10, 10, 10, 10, 10, 10, 10, 10), doc, 'power');
        expect(even).toMatchObject({ custom: true, typed: 80 });
        expect(Object.values(even.shares).reduce((a, b) => a + b)).toBeCloseTo(1, 12);
        expect(even.shares.QB).toBeCloseTo(0.125, 12);
        expect(readSplit(typed(30, '10%', 10, 5, 15, 10, 10, 10.2), doc, 'power').typed).toBeNull();
        expect(readSplit(typed(500), doc, 'power').shares).toMatchObject({ QB: 1, RB: 0 });
    });

    test('the form sent back untouched changes nothing, and follows a change of level', () => {
        // shares with more decimals than the boxes show
        const fine: BudgetDoc = structuredClone(doc);
        const set = (tier: 'power' | 'other', shares: number[]) => fine.pay.tiers[tier].groups.forEach((g, i) => { g.share = shares[i]; });
        set('power', [0.20044, 0.10044, 0.10044, 0.05044, 0.24956, 0.09956, 0.09956, 0.09956]);
        set('other', [0.10044, 0.10044, 0.15044, 0.05044, 0.24956, 0.14956, 0.09956, 0.09956]);
        const boxes = (tier: 'power' | 'other') => typed(...BUDGET_GROUPS.map((g) => (usualShares(fine, tier)[g] * 100).toFixed(1)));
        for (const from of ['power', 'other'] as const) for (const to of ['power', 'other'] as const) {
            expect(readSplit(boxes(from), fine, to), `${from} to ${to}`).toEqual({ shares: usualShares(fine, to), custom: false, typed: null });
        }
        expect(readSplit({ ...boxes('power'), QB: '20.2' }, fine, 'power').custom).toBe(true);
    });

    test('counts are whole players the dollars reach', () => {
        const rows = budgetRows(doc, 'power', readSplit({}, doc, 'power'), 1_000_000);
        // 20% of $1M at 50k, 200k and 500k
        expect(rows[0]).toMatchObject({ group: 'QB', dollars: 200_000, buys: { middle: 4, quarter: 1, tenth: 0 }, paid: 2 });
        expect(rows.reduce((t, r) => t + r.dollars!, 0)).toBeCloseTo(1_000_000, 4);
        expect(budgetRows(doc, 'power', readSplit({}, doc, 'power'), null)[0]).toMatchObject({ dollars: null, buys: null });
    });

    test('how they print', () => {
        expect([usd(1_628_366), usd(613_374), usd(12e6), usd(0)]).toEqual(['$1.63M', '$613K', '$12M', '$0']);
        expect([signedPoints(1.25), signedPoints(-1.5), signedPoints(-0.04), signedPoints(0.04)]).toEqual(['+1.3', '−1.5', '0.0', '0.0']);
        expect([shareRange(0.114, 0.157), shareRange(0.118, 0.119)]).toEqual(['11 to 16%', '12%']);
    });
});

describe('the page', () => {
    test('nothing asked: the usual split, percentages only', async () => {
        const html = await render();
        expect(inputs(html)).toEqual(['20.0', '10.0', '10.0', '5.0', '25.0', '10.0', '10.0', '10.0']);
        expect(html).toContain('id="pro-budget-no-amount"');
        for (const gone of ['pro-budget-open', 'pro-budget-reset', 'pro-budget-scaled', 'pro-budget-bad-amount', 'Players it covers']) expect(html, gone).not.toContain(gone);
        expect(text(html)).not.toMatch(/NaN|undefined|\$\d|null/);
        expect(row(html, 'pro-budget-rooms', 'QB')).toMatch(/20% \+3\.0 \+6\.0 30% 20 to 40%/);
        expect(row(html, 'pro-budget-rooms', 'RB')).toContain('not shown');
        expect(row(html, 'pro-budget-rooms', 'DEF')).toContain('30% +5.0 +8.0 50%');
        expect(row(html, 'pro-budget-rooms', 'OL')).toContain('25% — — —');
    });

    test('a team and an amount: dollars, players covered, its rooms and open spots', async () => {
        const html = await render('?team=9001&amount=10m');
        expect(text(html)).toContain('Fixture State roster budget');
        expect(html).toContain('value="10,000,000"');
        expect(row(html, 'pro-budget', 'QB')).toMatch(/usual 16 to 24% \$2M 40 10 4 2\.0/);
        expect(row(html, 'pro-budget-rooms', 'QB')).toContain('+4.2 2nd');
        expect(row(html, 'pro-budget-rooms', 'DEF')).toContain('−1.5 3rd');
        expect(row(html, 'pro-budget-open', 'QB')).toContain('10 50% 40% 20%');
        expect(text(html)).toContain('Players who entered the portal are not counted yet');
        expect(text(html)).not.toMatch(/NaN|undefined|null/);
        // more than two figures of players says so instead of counting on
        expect(row(await render('?amount=100m'), 'pro-budget', 'QB')).toContain('$20M 99+ 99+ 40');
    });

    test('a team outside the power conferences is compared with its own level, unless asked', async () => {
        const own = await render('?team=9002&amount=1m');
        expect(inputs(own)[0]).toBe('10.0');
        expect(text(own)).toContain('school pay at other FBS conferences');
        expect(row(own, 'pro-budget-open', 'TE')).toContain('— — — 5%');
        const power = await render('?team=9002&against=power');
        expect(inputs(power)[0]).toBe('20.0');
        expect(power).toMatch(/<option value="power" selected/);
        for (const bad of ['constructor', 'x']) expect(inputs(await render(`?team=9001&against=${bad}`))[0], bad).toBe('20.0');
    });

    test('a split of the viewer\'s own: scaled, marked, and a way back', async () => {
        const html = await render('?team=9001&amount=1m&against=power&qb=40&rb=10&wr=10&te=5&ol=15&dl=10&lb=10&db=25');
        expect(inputs(html)[0]).toBe('32.0');
        expect(text(html)).toContain('Your percentages added up to 125, so each was scaled to make 100.');
        expect(html).toMatch(/id="pro-budget-reset" href="\/pro\/budget\?team=9001&(#38;|amp;)?amount=1000000&(#38;|amp;)?against=power"/);
    });

    test('an amount it can\'t read is kept in the box and explained', async () => {
        const html = await render('?amount=%22%3E%3Cscript%3Ex');
        expect(html).toContain('id="pro-budget-bad-amount"');
        expect(html).not.toContain('"><script>x');
        expect(text(html)).not.toMatch(/\$\dM/);
        expect(html).not.toContain('Players it covers');
    });

    test('an admin\'s flag overrides survive an update and a reset', async () => {
        const html = await render('?amount=1m&qb=40&rb=60&flags=pro-budget:on&admin_view=live');
        expect(html).toMatch(/<input type="hidden" name="admin_view" value="live"/);
        expect(html).toMatch(/<input type="hidden" name="flags" value="pro-budget:on"/);
        expect(html).toMatch(/id="pro-budget-reset" href="[^"]*admin_view=live[^"]*flags=pro-budget/);
        expect(await render('?amount=1m')).not.toContain('type="hidden"');
    });

    test('every row has a cell for each header', async () => {
        for (const q of ['', '?team=9001', '?team=9001&amount=5m']) {
            const html = await render(q);
            for (const id of ['pro-budget', 'pro-budget-rooms', ...(q ? ['pro-budget-open'] : [])]) {
                const [head, body] = table(html, id).split('</thead>');
                const heads = head.split('<tr').at(-1)!.match(/<th[\s>]/g)!.length;
                for (const r of body.split('<tr').slice(1)) expect(r.match(/<td[\s>]/g), `${q} ${id}`).toHaveLength(heads);
            }
        }
    });

    test('a portal board that went in is said, and no pay mark is ever printed', async () => {
        await PRO_BUCKET.put(`pro/${PRO_SEASON}/budget.json`, JSON.stringify({ ...doc, portal: true }));
        const html = await render('?team=9001&amount=3m');
        expect(text(html)).toContain('in the portal or listed on college rosters');
        expect(text(html)).not.toContain('not counted yet');
        expect(html).not.toMatch(/50,?000|\$50K|\$200K|\$500K/);
    });

    test('last season\'s file stands in; a missing or misshapen one says so', async () => {
        for (const bad of ['not json', '{}', JSON.stringify({ ...doc, teams: null }), JSON.stringify({ ...doc, pay: { ...doc.pay, tiers: { power: doc.pay.tiers.power } } }),
            JSON.stringify({ ...doc, teams: [null] }), JSON.stringify({ ...doc, teams: [{ team_id: 1, team: 'A', power: true }] }), JSON.stringify(doc).replace('"p90"', '"p95"')]) {
            for (const s of [PRO_SEASON, PRO_SEASON - 1]) await PRO_BUCKET.put(`pro/${s}/budget.json`, bad);
            const html = await render('?team=9001');
            expect(html, bad.slice(0, 20)).toContain('id="pro-budget-unavailable"');
            expect(html).not.toContain('pro-budget-form');
        }
        await PRO_BUCKET.put(`pro/${PRO_SEASON - 1}/budget.json`, JSON.stringify({ ...doc, season: PRO_SEASON - 1 }));
        expect(await render('?team=9001')).toContain(`${PRO_SEASON - 1} room`);
        expect(isBudgetDoc(null)).toBe(false);
        expect(isBudgetDoc(doc)).toBe(true);
    });
});
