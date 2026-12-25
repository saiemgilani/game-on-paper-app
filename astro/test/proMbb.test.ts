import { readdirSync, readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Men's college basketball in Pro ('pro-mbb', ACC-2026-0369): who opens what, the flag, the saved board, the board's
// filters and the five pages. The files under fixtures/pro/mbb/ are made up (every name starts "Synthetic").
vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { PRO_BUCKET, SESSION } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { entrantKey, isProMbbPath, mintProCookie, PRO_COOKIE, proAllows, type ProTier } from '../src/utils/pro';
import {
    boardPage, filterMbbBoard, mbbNum, mbbRange, mbbSeasonLabel, mbbSigned, parseMbbFilters, sortMbbBoard, type MbbBoard,
} from '../src/utils/proMbb';
import { isProKey, PRO_MBB_SEASON, PRO_SEASON, proMbbObject } from '../src/resources/pro';

const board: MbbBoard = JSON.parse(readFileSync(new URL('./fixtures/pro/mbb/2027/portal/board.json', import.meta.url)).toString());
const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
const plan = (tier: ProTier, ...addons: string[]) => ({ tier, expires, addons } as any);
const TIERS: ProTier[] = ['analyst', 'agency', 'pro', 'program'];
const pro = { email: 'coach@example.edu', ...plan('pro', 'portal') };
const FILE = '/pro/file/pro/mbb/2027';

beforeEach(async () => {
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(plan('pro', 'portal')));
    await SESSION.put('pro:ent:fan@example.com', JSON.stringify(plan('analyst')));
});

describe('who opens what', () => {
    test('the board and its CSV are the Portal add-on, whatever the tier, as are transfer impact, the roster builder and transfer fit', () => {
        for (const path of ['/pro/mbb/portal', '/pro/mbb/portal/', '/pro/mbb/impact', '/pro/mbb/impact/', '/pro/mbb/impact/2305', '/pro/mbb/builder', '/pro/mbb/builder/9000', '/pro/mbb/fit', '/pro/mbb/fit/500000', `${FILE}/portal/board.csv`]) {
            for (const tier of TIERS) {
                expect(proAllows(plan(tier), path), `${tier} ${path}`).toBe(false);
                expect(proAllows(plan(tier, 'dossier'), path), `${tier}+dossier ${path}`).toBe(false);
                expect(proAllows(plan(tier, 'portal'), path), `${tier}+portal ${path}`).toBe(true);
            }
        }
    });

    test('roster reports are Pro and Program, and the add-on does not stand in for them', () => {
        for (const path of ['/pro/mbb/rosters', '/pro/mbb/rosters/2305', `${FILE}/rosters/2305.pdf`]) {
            for (const tier of TIERS) {
                expect(proAllows(plan(tier, 'portal', 'dossier'), path), `${tier} ${path}`).toBe(tier === 'pro' || tier === 'program');
            }
        }
    });

    test('search and player profiles are every tier\'s', () => {
        for (const path of ['/pro/mbb', '/pro/mbb/', '/pro/mbb/players/9000001', `${FILE}/players/9000001.pdf`]) {
            for (const tier of TIERS) expect(proAllows(plan(tier), path), `${tier} ${path}`).toBe(true);
        }
    });

    test('anything else under it is closed to every plan', () => {
        const closed = [
            `${FILE}/portal/crosswalk.csv`, `${FILE}/portal/match_report.json`, `${FILE}/portal/board.json`, `${FILE}/portal/board.pdf`,
            `${FILE}/players/9000001.pff.pdf`, `${FILE}/players/9000001.json`, `${FILE}/players/index.json`, `${FILE}/rosters/index.json`,
            `${FILE}/coaches/1.pdf`, `${FILE}/board.csv`, '/pro/file/pro/mbb', '/pro/file/pro/mbb/', '/pro/file/pro/mbb/latest/portal/board.csv',
            '/pro/mbb/market', '/pro/mbb/players', '/pro/mbb/players/1/x', '/pro/mbb/portal/x', '/pro/mbb/rosters/1/x',
            // the impact files have no download, whatever they are called (ACC-2026-0461)
            '/pro/mbb/impact/x', '/pro/mbb/impact/1/x', '/pro/file/pro/mbb/impact/index.json', '/pro/file/pro/mbb/impact/mens/2026.json',
            '/pro/file/pro/mbb/impact/mens/2026-moves.json', '/pro/file/pro/mbb/impact/mens/2026.csv', '/pro/file/pro/mbb/impact/mens/2026.pdf',
            // nor has the roster builder's (ACC-2026-0466)
            '/pro/mbb/builder/x', '/pro/mbb/builder/1/x', '/pro/mbb/fit/x', '/pro/mbb/fits', '/pro/file/pro/mbb/builder/index.json',
            '/pro/file/pro/mbb/builder/2028.json', '/pro/file/pro/mbb/builder/2028.csv',
        ];
        for (const path of closed) {
            for (const tier of TIERS) expect(proAllows(plan(tier, 'portal', 'dossier'), path), `${tier} ${path}`).toBe(false);
        }
    });

    test('football\'s rules are as they were, and a near-miss path is not basketball', () => {
        for (const path of ['/pro/portal', '/pro/rosters/1', '/pro/file/pro/2026/portal/board.csv', '/pro/mbbx', '/pro', '/mbb/players/1', '/pro/file/pro/mbbx/1.pdf']) {
            expect(isProMbbPath(path), path).toBe(false);
        }
        expect(proAllows(plan('analyst'), '/pro/players/1')).toBe(true);
        expect(proAllows(plan('analyst'), '/pro/portal')).toBe(false);
    });
});

async function run(path: string, opts: { preview?: boolean; email?: string; locals?: object } = {}) {
    const cookie = [
        opts.preview ? `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}` : null,
        opts.email ? `${PRO_COOKIE}=${await mintProCookie(opts.email, 'pro-secret')}` : null,
    ].filter(Boolean).join('; ');
    let rewrittenTo: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }), locals: { ...opts.locals }, cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    const res: Response = await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
    return { res, rewrittenTo };
}

const on = { preview: true };
/** 'pro' on and 'pro-mbb' off: Pro launched, basketball not. */
const off = { preview: true, flagOverrides: { 'pro-mbb': false } };

describe('the middleware', () => {
    test('without the flag every basketball Pro path is the site\'s 404, with a paid plan too', async () => {
        for (const path of ['/pro/mbb', '/pro/mbb/portal', '/pro/mbb/players/9000001', '/pro/mbb/rosters/2305', `${FILE}/portal/board.csv`]) {
            expect((await run(path, { email: 'coach@example.edu' })).rewrittenTo, path).toBe('/404');
            // Pro launched, basketball not: Pro's own gate is open, so this one has to answer
            expect((await run(path, { email: 'coach@example.edu', locals: { flagOverrides: { pro: true } } })).rewrittenTo, path).toBe('/404');
        }
    });

    test('without it football Pro is untouched', async () => {
        const { res, rewrittenTo } = await run('/pro/portal', { email: 'coach@example.edu', locals: { flagOverrides: { pro: true } } });
        expect([res.status, rewrittenTo]).toEqual([200, undefined]);
    });

    test('with it: no plan goes to /pricing (a file is a 403), a plan opens what it covers', async () => {
        const anon = await run('/pro/mbb/portal', { preview: true });
        expect([anon.res.status, anon.res.headers.get('Location'), anon.res.headers.get('Cache-Control')]).toEqual([302, '/pricing', 'no-store']);
        expect((await run(`${FILE}/portal/board.csv`, { preview: true })).res.status).toBe(403);
        for (const path of ['/pro/mbb', '/pro/mbb/portal', '/pro/mbb/rosters']) {
            const { res, rewrittenTo } = await run(path, { preview: true, email: 'coach@example.edu' });
            expect([res.status, rewrittenTo, res.headers.get('Cache-Control')], path).toEqual([200, undefined, 'no-store']);
        }
        expect((await run('/pro/mbb', { preview: true, email: 'fan@example.com' })).res.status).toBe(200);
        for (const path of ['/pro/mbb/portal', '/pro/mbb/rosters', '/pro/mbb/market']) {
            expect((await run(path, { preview: true, email: 'fan@example.com' })).res.status, path).toBe(302);
        }
    });
});

describe('downloads', () => {
    const get = async (key: string, viewer: unknown, locals: object = on): Promise<Response> =>
        ((await import('../src/pages/pro/file/[...key]')).GET as any)({ params: { key }, locals: { ...locals, pro: viewer } });

    test('the board CSV comes back for the add-on, and only for it', async () => {
        const key = 'pro/mbb/2027/portal/board.csv';
        const ok = await get(key, pro);
        expect([ok.status, ok.headers.get('Cache-Control')]).toEqual([200, 'no-store']);
        const header = (await ok.text()).split('\n')[0];
        expect(header).toContain('war');
        expect(header).not.toMatch(/usd|value|dollar/i);
        expect((await get(key, null)).status).toBe(403);
        expect((await get(key, { email: 'a@b.co', ...plan('program') })).status).toBe(403);
        expect((await get(key, pro, off)).status).toBe(404);
    });

    test('gop-pro\'s internal files are refused by the route itself', async () => {
        for (const rest of ['portal/crosswalk.csv', 'portal/match_report.json', 'portal/board.json', 'players/9000001.json', 'players/9000001.pff.pdf']) {
            expect((await get(`pro/mbb/2027/${rest}`, { email: 'a@b.co', ...plan('program', 'portal', 'dossier') })).status, rest).toBe(403);
        }
        // a covered PDF nobody has rendered yet is a 404, not a refusal
        expect((await get('pro/mbb/2027/players/9000001.pdf', pro)).status).toBe(404);
        expect(isProKey('pro/mbb/2027/players/9000001.pdf')).toBe(true);
    });
});

describe('the saved board', () => {
    const post = async (body: Record<string, string>, locals: object = on): Promise<Response> =>
        ((await import('../src/pages/pro/board')).POST as any)({
            request: new Request('https://gameonpaper.com/pro/board', { method: 'POST', body: new URLSearchParams(body) }), locals: { ...locals, pro },
        });
    const saved = (k: string) => SESSION.get(`${k}:coach@example.edu`, 'json');

    test('basketball and football keep separate lists, even for the same athlete id', async () => {
        await post({ action: 'add', key: '9000001' });
        const r = await post({ action: 'add', key: '9000001', league: 'mbb', back: '/pro/mbb/portal?pos=PG&page=2' });
        expect([r.status, r.headers.get('Location')]).toEqual([303, '/pro/mbb/portal?pos=PG&page=2']);
        await post({ action: 'add', key: 'Synthetic Unmatchedfour|Somewhere State', league: 'mbb' });
        await post({ action: 'remove', key: '9000001' });
        expect(await saved('pro:board')).toEqual([]);
        expect(await saved('pro:board-mbb')).toEqual(['9000001', 'Synthetic Unmatchedfour|Somewhere State']);
    });

    test('it returns to its own board only, and never touches the football digest\'s filters', async () => {
        for (const back of ['https://evil.example/', '/pro/portal', '//evil.example', '/pro/mbb/portal\\evil', '']) {
            expect((await post({ action: 'add', key: '1', league: 'mbb', back })).headers.get('Location'), back).toBe('/pro/mbb/portal');
        }
        expect((await post({ action: 'add', key: '1', back: '/pro/mbb/portal' })).headers.get('Location')).toBe('/pro/portal');
        for (const action of ['filters', 'clear-filters']) expect((await post({ action, pos: 'PG', league: 'mbb' })).status, action).toBe(400);
        expect(await saved('pro:filters')).toBeNull();
    });

    test('past 500 saves the newest is kept and the oldest goes', async () => {
        await SESSION.put('pro:board-mbb:coach@example.edu', JSON.stringify(Array.from({ length: 500 }, (_, i) => String(i))));
        await post({ action: 'add', key: 'new', league: 'mbb' });
        const keys = await saved('pro:board-mbb') as string[];
        expect([keys.length, keys[0], keys.at(-1)]).toEqual([500, '1', 'new']);
    });

    test('flag off: a basketball save is a 404 and writes nothing', async () => {
        expect((await post({ action: 'add', key: '1', league: 'mbb' }, off)).status).toBe(404);
        expect(await saved('pro:board-mbb')).toBeNull();
    });
});

describe('the board\'s filters, sorts and pages', () => {
    const names = (rows: MbbBoard['entrants']) => rows.map((e) => e.name.replace('Synthetic ', ''));

    test('filters combine, and junk is dropped rather than guessed', () => {
        const by = (q: string) => names(filterMbbBoard(board.entrants, parseMbbFilters(new URLSearchParams(q))));
        expect(by('')).toHaveLength(4);
        expect(by('q=louisville')).toEqual(['Guardone']);            // a destination counts as a school
        expect(by('q=kansas&status=Committed')).toEqual(['Guardone']);
        expect(by('pos=pg')).toEqual(['Guardone']);
        expect(by('min=80')).toEqual(['Guardone', 'Wingtwo']);
        expect(by('min=0')).toHaveLength(3);                          // 0 is a filter: a player with no WAR has no percentile
        expect(parseMbbFilters(new URLSearchParams('pos=<b>&status=evil&min=500&q=%20'))).toEqual({});
        expect(parseMbbFilters(new URLSearchParams('min=&pos='))).toEqual({});
    });

    test('numbers and dates sort high to low, text a to z, a missing value last', () => {
        const by = (s: any) => names(sortMbbBoard(board.entrants, s));
        expect(by(undefined)).toEqual(names(board.entrants));
        expect(by('war')).toEqual(['Guardone', 'Wingtwo', 'Bigthree', 'Unmatchedfour']);
        expect(by('entered')[0]).toBe('Bigthree');
        expect(by('name')).toEqual(['Bigthree', 'Guardone', 'Unmatchedfour', 'Wingtwo']);
        expect(by('proj').slice(0, 2)).toEqual(['Guardone', 'Wingtwo']);
        expect(by('to').slice(0, 2)).toEqual(['Wingtwo', 'Guardone']);
    });

    test('a page number is held to the pages there are', () => {
        expect(boardPage(null, 1859)).toEqual({ page: 1, pages: 19 });
        expect(boardPage('19', 1859)).toEqual({ page: 19, pages: 19 });
        expect(boardPage('99', 1859).page).toBe(19);
        for (const bad of ['0', '-1', 'x', '1e3', '']) expect(boardPage(bad, 1859).page, bad).toBe(1);
        expect(boardPage('3', 0)).toEqual({ page: 1, pages: 1 });
    });

    test('formatting', () => {
        expect([mbbNum(5.25), mbbNum(null), mbbSigned(9.44), mbbSigned(-3.46), mbbSigned(0.04), mbbSigned(null)]).toEqual(['5.25', '—', '+9.4', '-3.5', '0.0', '—']);
        expect([mbbRange(4.5, 6), mbbRange(null, 6)]).toEqual(['4.50 to 6.00', '—']);
        expect([mbbSeasonLabel(2027), mbbSeasonLabel(2000)]).toEqual(['2026-27', '1999-00']);
    });
});

test('the season is the basketball season\'s END year, and last season\'s files stand in until it has its own', async () => {
    expect(PRO_MBB_SEASON).toBe(PRO_SEASON + 1);
    expect((await proMbbObject<MbbBoard>('portal/board.json', 2027))?.season).toBe(2027);
    expect((await proMbbObject<MbbBoard>('portal/board.json', 2028))?.season).toBe(2027);
    expect(await proMbbObject('portal/board.json', 2030)).toBeNull();
});

const PAGES: Record<string, () => Promise<any>> = {
    '/pro/mbb': () => import('../src/pages/pro/mbb/index.astro'),
    '/pro/mbb/portal': () => import('../src/pages/pro/mbb/portal.astro'),
    '/pro/mbb/players/9000001': () => import('../src/pages/pro/mbb/players/[id].astro'),
    '/pro/mbb/rosters': () => import('../src/pages/pro/mbb/rosters/index.astro'),
    '/pro/mbb/rosters/2305': () => import('../src/pages/pro/mbb/rosters/[id].astro'),
    '/pro/mbb/impact': () => import('../src/pages/pro/mbb/impact/index.astro'),
    '/pro/mbb/impact/2305': () => import('../src/pages/pro/mbb/impact/[id].astro'),
    '/pro/mbb/builder': () => import('../src/pages/pro/mbb/builder/index.astro'),
    '/pro/mbb/builder/9000': () => import('../src/pages/pro/mbb/builder/[id].astro'),
    '/pro/mbb/fit': () => import('../src/pages/pro/mbb/fit/index.astro'),
    '/pro/mbb/fit/500000': () => import('../src/pages/pro/mbb/fit/[id].astro'),
};

describe('the pages', () => {
    const respond = async (page: string, { url = page, id = page.split('/')[4], viewer = pro as unknown, locals = on as object } = {}) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToResponse((await PAGES[page]()).default, {
            params: { id }, request: new Request(`https://gameonpaper.com${url}`), locals: { ...locals, pro: viewer } as any,
        });
    };
    const render = async (...a: Parameters<typeof respond>) => {
        const res = await respond(...a);
        expect(res.status).toBe(200);
        return res.text();
    };
    const row = (html: string, mark: string) => html.split(mark)[1].split('</tr>')[0];

    test.each(Object.keys(PAGES))('%s sends a viewer without a plan to /pricing on its own', async (page) => {
        const res = await respond(page, { viewer: null });
        expect([res.status, res.headers.get('Location')]).toEqual([302, '/pricing']);
    }, 60_000);

    test('a plan that does not cover the page goes to /pricing from the page too', async () => {
        for (const [page, viewer] of [['/pro/mbb/portal', plan('program')], ['/pro/mbb/rosters', plan('agency', 'portal')], ['/pro/mbb/rosters/2305', plan('analyst')], ['/pro/mbb/impact', plan('program')], ['/pro/mbb/impact/2305', plan('program', 'dossier')], ['/pro/mbb/builder/9000', plan('program')], ['/pro/mbb/fit/500000', plan('pro', 'dossier')]] as const) {
            expect((await respond(page, { viewer: { email: 'a@b.co', ...viewer } })).status, page).toBe(302);
        }
    }, 60_000);

    test('no page prints a dollar figure', async () => {
        for (const page of Object.keys(PAGES)) {
            const html = await render(page);
            const main = html.split('data-flag="pro-mbb">').at(-1)!.split('<footer')[0];
            expect(main.length, page).toBeGreaterThan(200);
            expect(main, page).not.toMatch(/\$\s?\d/);
            expect(main, page).not.toMatch(/undefined|NaN|\[object/);
        }
    }, 120_000);

    test('the board: values, an expected destination, an unmatched entrant, the CSV and the save form', async () => {
        const html = await render('/pro/mbb/portal');
        const star = row(html, 'data-key="9000001"');
        for (const s of ['href="/pro/mbb/players/9000001"', '5.25', '4.50 to 6.00', '+9.4', '+8.2', '+7.3', 'Committed']) expect(star, s).toContain(s);
        expect(star).not.toContain('(expected)');
        expect(row(html, 'data-key="9000002"')).toContain('Kansas (expected)');
        const unmatched = row(html, 'data-key="Synthetic Unmatchedfour|Somewhere State"');
        expect(unmatched).not.toContain('/pro/mbb/players/');
        expect(unmatched).toContain('—');
        expect(html).toContain('href="/pro/file/pro/mbb/2027/portal/board.csv"');
        expect(star).toMatch(/name="league" value="mbb"/);
        expect(html).toContain('1 to 4 of 4 players');
        expect(html).toContain('2027 window. WAR');
        // sort links keep the filters and drop the page
        expect(await render('/pro/mbb/portal', { url: '/pro/mbb/portal?pos=PG&page=1' })).toContain('/pro/mbb/portal?pos=PG&amp;sort=war');
    }, 60_000);

    test('the board: a saved row shows on My Board, football\'s list does not', async () => {
        await SESSION.put('pro:board-mbb:coach@example.edu', JSON.stringify(['9000002']));
        await SESSION.put('pro:board:coach@example.edu', JSON.stringify(['9000001']));
        const html = await render('/pro/mbb/portal');
        const mine = html.split('id="pro-my-board-list"')[1].split('</ul>')[0];
        expect(mine).toContain('Synthetic Wingtwo');
        expect(mine).not.toContain('Synthetic Guardone');
        expect(row(html, 'data-key="9000002"')).toContain('value="remove"');
        expect(row(html, 'data-key="9000001"')).toContain('value="add"');
        expect(board.entrants.map(entrantKey)).toHaveLength(new Set(board.entrants.map(entrantKey)).size);
    }, 60_000);

    test('the board: a player saved before the ESPN id was matched stays saved, and can be removed', async () => {
        const key = 'Synthetic Wingtwo|' + board.entrants.find((e) => e.espn_id === 9000002)!.from_team;
        await SESSION.put('pro:board-mbb:coach@example.edu', JSON.stringify([key]));
        const html = await render('/pro/mbb/portal');
        expect(html.split('id="pro-my-board-list"')[1].split('</ul>')[0]).toContain('Synthetic Wingtwo');
        const tr = row(html, 'data-key="9000002"');
        expect(tr).toContain('value="remove"');
        expect(tr).toContain(`name="key" value="${key}"`);
    }, 60_000);

    test('the profile: values with ranges, floored percentiles, the portal, the projection and earlier seasons', async () => {
        const html = await render('/pro/mbb/players/9000001');
        const war = row(html, 'data-metric="war"');
        for (const s of ['5.25', '4.50 to 6.00', '99']) expect(war, s).toContain(s);
        expect(war).not.toMatch(/>\s*100\s*</);   // 99.9 is the 99th, never the 100th
        expect(row(html, 'data-metric="bpm"')).toContain('+9.4');
        expect(war).toMatch(/d-md-none[^>]*>\s*99th\s*</);   // a phone gets the number, the track needs a wider column
        expect(html).toContain('href="/pro/file/pro/mbb/2027/players/9000001.pdf"');
        expect(html.split('id="pro-portal-tiles"')[1].split('id="pro-value"')[0]).toContain('Louisville');
        expect(html.split('id="pro-projection"')[1].split('id="pro-history"')[0]).toContain('+7.3');
        const history = html.split('id="pro-history-table"')[1].split('</table>')[0];
        expect(history.indexOf('2026-27')).toBeLessThan(history.indexOf('2025-26'));
    }, 60_000);

    test('a player outside the portal has no portal or projection panel, and says why', async () => {
        const html = await render('/pro/mbb/players/9000001', { url: '/pro/mbb/players/9000005', id: '9000005' });
        expect(html).toContain('Synthetic Stayerfive');
        for (const id of ['pro-portal', 'pro-projection']) expect(html, id).not.toContain(`id="${id}"`);
        expect(html).toContain('data-note="no_projection"');
        expect(html).not.toContain('data-metric="rapm"');
    }, 60_000);

    test('search puts matches at the start of a word first, so a team is not crowded out by one that contains its name', async () => {
        const team = (n: number, name: string, id: number) => Array.from({ length: n }, (_, i) => ({ espn_id: id * 100 + i, name: `Synthetic ${id}-${i}`, team: name, team_id: id, position: 'G', portal: false }));
        await PRO_BUCKET.put('pro/mbb/2027/players/index.json', JSON.stringify({ season: 2027, snapshot: 's', rendered: 'r', players: [...team(60, 'Arkansas Razorbacks', 8), ...team(3, 'Kansas Jayhawks', 2305)] }));
        const hits = (await render('/pro/mbb', { url: '/pro/mbb?q=kansas' })).split('id="pro-hits"')[1].split('</table>')[0];
        expect(hits.match(/Kansas Jayhawks/g)).toHaveLength(3);
        expect(hits.match(/<tr>/g)).toHaveLength(51);
        expect(hits.indexOf('Kansas Jayhawks')).toBeLessThan(hits.indexOf('Arkansas'));
    }, 60_000);

    test('the header is basketball\'s once basketball is open to the viewer, football\'s until then', async () => {
        const nav = async (mbb: boolean) => (await render('/pro/mbb', { locals: { flagOverrides: { pro: true, 'pro-mbb': true, mbb } } })).split('data-flag="pro-mbb"')[0];
        expect(await nav(true)).toContain('href="/mbb/teams"');
        expect(await nav(false)).not.toContain('href="/mbb/teams"');
    }, 60_000);

    test('an unknown or malformed id is the 404, not a shell', async () => {
        for (const page of ['/pro/mbb/players/9000001', '/pro/mbb/rosters/2305']) {
            for (const id of ['999', '1.json', '../x']) {
                const res = await respond(page, { id }).catch(() => null);
                expect(res ? await res.text() : '', `${page} ${id}`).not.toContain('data-flag="pro-mbb"');
            }
        }
    }, 60_000);

    test('the roster report and its index', async () => {
        const html = await render('/pro/mbb/rosters/2305');
        const kpis = html.split('id="pro-kpis"')[1].split('id="pro-incoming"')[0];
        for (const s of ['1.88', '5.25', '1.50', '3.38', '2 entrants, 1 with no values', '1 commitment']) expect(kpis, s).toContain(s);
        const lost = html.split('id="pro-lost-table"')[1].split('</table>')[0];
        expect(lost).toContain('Louisville');
        expect(lost).toContain('Purdue (expected)');
        expect(html).toContain('href="/pro/file/pro/mbb/2027/rosters/2305.pdf"');
        const index = await render('/pro/mbb/rosters');
        // net WAR, highest first
        expect(index.indexOf('href="/pro/mbb/rosters/2509"')).toBeLessThan(index.indexOf('href="/pro/mbb/rosters/2305"'));
        const found = await render('/pro/mbb/rosters', { url: '/pro/mbb/rosters?q=kansas' });
        expect(found).not.toContain('href="/pro/mbb/rosters/2509"');
    }, 60_000);

    test('search finds a player by name or team', async () => {
        const html = await render('/pro/mbb', { url: '/pro/mbb?q=stayer' });
        expect(html).toContain('href="/pro/mbb/players/9000005"');
        expect(html).not.toContain('href="/pro/mbb/players/9000001"');
        expect(await render('/pro/mbb', { url: '/pro/mbb?q=zzz' })).toContain('id="pro-no-hits"');
    }, 60_000);
});

describe('the Pro nav and methodology', () => {
    const nav = async (locals: object, props: Record<string, string> = {}) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        return container.renderToString((await import('../src/components/pro/ProNav.astro')).default, { props, locals: locals as any });
    };

    test('flag off: no league switch and no basketball link', async () => {
        const html = await nav({ ...off, pro });
        expect(html).not.toContain('mbb');
        expect(html).toContain('href="/pro/portal"');
    }, 60_000);

    test('flag on: the switch keeps the section, and the row lists what the plan opens', async () => {
        const football = await nav({ ...on, pro }, { active: 'portal' });
        expect(football.split('id="pro-nav"')[0]).toContain('href="/pro/mbb/portal"');
        const fan = await nav({ ...on, pro: { email: 'fan@example.com', ...plan('analyst') } }, { league: 'mbb', active: 'players' });
        const links = fan.split('id="pro-nav"')[1];
        expect(links).toContain('href="/pro/mbb"');
        for (const h of ['/pro/mbb/portal', '/pro/mbb/rosters']) expect(links, h).not.toContain(`href="${h}"`);
    }, 60_000);

    test('the methodology section is there only with the flag', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/pro/methodology.astro');
        const html = (locals: object) => container.renderToString(Page, { request: new Request('https://gameonpaper.com/pro/methodology'), locals: { ...locals, pro } as any });
        expect(await html(on)).toContain('id="mens-basketball"');
        expect(await html(off)).not.toContain('mens-basketball');
    }, 60_000);
});

test('every fixture name is made up, so no real player\'s numbers are committed', () => {
    const dir = new URL('./fixtures/pro/mbb/', import.meta.url);
    const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(4);
    for (const f of files) {
        for (const [, name] of readFileSync(new URL(f.replaceAll('\\', '/'), dir), 'utf8').matchAll(/"name": "([^"]+)"/g)) expect(name, f).toMatch(/^Synthetic /);
    }
});
