import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Portal Match (/pro/portal/match, 'pro-portal-match', ACC-2026-0480): who opens it, the shared My Board, the order and
// the page. The numbers are paid and this repository is public, so every row under fixtures/pro/2026/portal/ is made up.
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
import { mintProCookie, PRO_COOKIE, proAllows, type BoardEntrant } from '../src/utils/pro';
import { isProKey } from '../src/resources/pro';
import {
    availablePlayers, isAvailable, isProMatchPath, matchHref, matchPlayer, matchSort, matchTrust, needsFirst, sortMatches, type TeamMatch,
} from '../src/utils/proPortalMatch';

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/pro/2026/portal/${name}.json`, import.meta.url)).toString());
const board = read<{ entrants: BoardEntrant[] }>('board');
const state = read<TeamMatch>('match/9001');
const tech = read<TeamMatch>('match/9002');
const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
const plan = (tier: string, ...addons: string[]) => ({ tier, expires, addons } as any);
const pro = { email: 'coach@example.edu', ...plan('pro', 'portal') };
const PAGE = '../src/pages/pro/portal/match.astro';

beforeEach(async () => {
    flags.off.clear();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(plan('pro', 'portal')));
    await SESSION.put('pro:ent:noaddon@example.edu', JSON.stringify(plan('pro')));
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
const respond = async (query = '', viewer: unknown = pro, locals: object = { preview: true }) => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import(/* @vite-ignore */ PAGE);
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/pro/portal/match${query}`), locals: { ...locals, pro: viewer } as any });
};
const render = async (query = '') => withoutRoot(await (await respond(query)).text());
const table = (html: string, id: string) => html.split(`id="${id}"`)[1].split('</table>')[0];
const keys = (html: string, id = 'pro-match') => [...table(html, id).matchAll(/data-key="([^"]+)"/g)].map((m) => m[1]);
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('who opens it', () => {
    test('the Portal add-on, with the flag on; the file itself is never a download', async () => {
        expect((await run('/pro/portal/match', { preview: true, email: pro.email }))).toEqual({ to: undefined, location: null, cache: 'no-store' });
        for (const email of [undefined, 'noaddon@example.edu']) expect((await run('/pro/portal/match?team=9001', { preview: true, email })).location, email).toBe('/pricing');
        expect((await run('/pro/portal/match', { email: pro.email })).to).toBe('/404');
        expect(proAllows(plan('pro', 'portal'), '/pro/portal/match')).toBe(true);
        expect(proAllows(plan('pro'), '/pro/portal/match')).toBe(false);
        expect(isProKey('pro/2026/portal/match/9001.json')).toBe(false);
    });

    test('its own flag off: the page and its link go, the Portal Board stays', async () => {
        flags.off.add('pro-portal-match');
        for (const p of ['/pro/portal/match', '/pro/portal/match/', '/pro/portal/match?team=9001']) expect((await run(p, { preview: true, email: pro.email })).to, p).toBe('/404');
        expect((await run('/pro/portal', { preview: true, email: pro.email })).to).toBeUndefined();
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Board } = await import('../src/pages/pro/portal.astro');
        const { default: Method } = await import('../src/pages/pro/methodology.astro');
        const show = async (page: any, path: string) => container.renderToString(page, { request: new Request(`https://gameonpaper.com${path}`), locals: { preview: true, pro } as any });
        for (const [page, path] of [[Board, '/pro/portal'], [Method, '/pro/methodology']] as const) expect(await show(page, path), path).not.toMatch(/portal\/match|portal-match/);
        flags.off.clear();
        expect(await show(Board, '/pro/portal')).toContain('href="/pro/portal/match"');
        expect(await show(Method, '/pro/methodology')).toContain('id="portal-match"');
    });

    test('the page asks again by itself', async () => {
        for (const viewer of [null, { email: 'x@example.edu', ...plan('pro') }]) expect((await respond('?team=9001', viewer)).headers.get('Location')).toBe('/pricing');
        // with its flag off it shows nothing of its own, even to someone who pays
        flags.off.add('pro-portal-match');
        const off = await respond('?team=9001').then((res) => res.text(), () => '');
        expect(off).not.toMatch(/data-flag="pro-portal-match"|pro-match/);
    });

    test('the path is the page alone', () => {
        for (const p of ['/pro/portal/match', '/pro/portal/match/']) expect(isProMatchPath(p), p).toBe(true);
        for (const p of ['/pro/portal', '/pro/portal/matches', '/pro/mbb/portal', '/x/pro/portal/match']) expect(isProMatchPath(p), p).toBe(false);
    });

    test('Save comes back to the team and list it was pressed on, and nowhere else', async () => {
        const { POST } = await import('../src/pages/pro/board');
        const post = (back: string) => (POST as any)({
            request: new Request('https://gameonpaper.com/pro/board', { method: 'POST', body: new URLSearchParams({ action: 'add', key: '2', back }) }), locals: { pro },
        }) as Promise<Response>;
        const here = matchHref(9001, { pos: 'WR', sort: 'plays', show: 'all' });
        expect((await post(here)).headers.get('Location')).toBe(here);
        expect(await SESSION.get('pro:board:coach@example.edu', 'json')).toEqual(['2']);
        for (const bad of ['/pro/portal/matchx', '/pro/portal/match/../x', '//evil.example/pro/portal/match', '/pro/portal/match?a=\\evil', '/pro/portal/match?a\r\nX-Injected: yes', '/pro/portal/match?a=\u00e9\u2026']) expect((await post(bad)).headers.get('Location'), bad).toBe('/pro/portal');
    });
});

describe('the lists', () => {
    test('positions: furthest above the usual team first', () => {
        // open minus usual: WR .33, DB .15, DL .13, OL .06, TE .06, LB -.03, RB and QB -.15
        expect(needsFirst(state.needs).map((n) => n.group).slice(0, 3)).toEqual(['WR', 'DB', 'DL']);
        expect(needsFirst(state.needs).map((n) => n.group).slice(-2).sort()).toEqual(['QB', 'RB']);
    });

    test('only available players, never the team\'s own; those without a row are counted', () => {
        const { players, missing } = availablePlayers(state, board.entrants);
        expect(players.map((p) => p.entrant.espn_id).sort()).toEqual([1002, 1006, 1011, 1012, 1017, 2]);
        expect(missing).toBe(2); // 1016 has no row and one entrant has no ESPN id
        expect(isAvailable({ status: 'Entered' })).toBe(true);
        for (const status of ['Committed', 'Withdrawn', 'committed']) expect(isAvailable({ status }), status).toBe(false);
        // the board's own spelling changes nothing
        const upper = board.entrants.map((e) => ({ ...e, status: e.status[0].toUpperCase() + e.status.slice(1) }));
        expect(availablePlayers(state, upper).players).toHaveLength(6);
        // a file from before `own` still shows; its own players are then only counted as missing
        const { own: _, ...old } = state;
        expect(availablePlayers(old as TeamMatch, board.entrants).missing).toBe(6);
    });

    test('match order: the chance, then the better place; the others put a missing count last', () => {
        const wr = availablePlayers(state, board.entrants).players.filter((p) => p.group === 'WR');
        const order = (s: Parameters<typeof sortMatches>[1]) => sortMatches(wr, s).map((p) => p.entrant.espn_id);
        expect(order('match')).toEqual([1006, 2, 1012, 1002]);
        // the tie goes by place, not by name: 2 leads once his place is the better one
        const swapped = wr.map((p) => (p.entrant.espn_id === 2 ? { ...p, place: 3 } : p));
        expect(sortMatches(swapped, 'match').map((p) => p.entrant.espn_id)).toEqual([2, 1006, 1012, 1002]);
        expect(order('plays')).toEqual([1012, 2, 1006, 1002]);
        expect(order('last')).toEqual([2, 1012, 1006, 1002]);
        expect(order('name')).toEqual([1002, 1006, 1012, 2]);
    });

    test('an order that failed its test is never the one shown', () => {
        expect(matchSort(state, null)).toBe('match');
        expect(matchSort(state, 'constructor')).toBe('match');
        for (const asked of [null, 'match', 'x']) expect(matchSort(tech, asked)).toBe('plays');
        expect(matchSort(tech, 'name')).toBe('name');
        expect(matchTrust(tech.accuracy)).toBeNull();
    });

    test('a player is found by his own id only', () => {
        const e = board.entrants[1];
        expect(matchPlayer(state, e)).toMatchObject({ times: 3.21, place: 9, plays: 34, lo: 4, hi: 71, last: 61 });
        for (const espn_id of [null, 999, 'constructor' as any]) expect(matchPlayer(state, { ...e, espn_id })).toBeNull();
    });
});

describe('the page', () => {
    test('no team, or one it does not know: the picker', async () => {
        for (const q of ['', '?team=', '?team=1', '?team=../teams']) {
            const html = await render(q);
            expect(html, q).toContain('id="pro-match-intro"');
            expect(html.match(/<option/g), q).toHaveLength(4);
            for (const id of ['pro-match-needs', 'id="pro-match"', 'pro-my-board', 'pro-match-no-file']) expect(html, `${q} ${id}`).not.toContain(id);
        }
    });

    test('a team: its openings, the most open position and its best matches', async () => {
        const html = await render('?team=9001');
        expect(text(html)).toContain('Fixture State portal match');
        const needs = table(html, 'pro-match-needs');
        expect([...needs.matchAll(/data-group="(\w+)"/g)].map((m) => m[1]).slice(0, 2)).toEqual(['WR', 'DB']);
        expect(text(needs.split('data-group="WR"')[1].split('</tr>')[0])).toMatch(/Receivers 75% 42% 40% 35% 4/);
        expect(text(html)).toContain('Receivers: best match first');
        expect(keys(html)).toEqual(['1006', '2', '1012', '1002']);
        const row = text(table(html, 'pro-match').split('data-key="2"')[1].split('</tr>')[0]);
        expect(row).toContain('3.2×');
        expect(row).toContain('9 of 136');
        expect(row).toContain('61 34 4 to 71');
        expect(html).toContain('<option value="9001" selected');
        expect(text(html)).toContain('1,234 players who changed schools before the 2026 season. 50% were among the top 25');
        expect(text(html)).toContain('closest to home had 25%, and 25 picked at random had 13%');
        expect(text(html)).toContain('2 more available players are on the Portal Board but not here');
        expect(html).not.toContain('id="pro-match-all"');
        expect(html).not.toMatch(/NaN|undefined|\$\d|null of/);
        // one cell for each header
        const t = table(html, 'pro-match');
        const heads = t.split('</thead>')[0].match(/<th[\s>]/g)!.length;
        for (const r of t.split('data-key=').slice(1)) expect(r.split('</tr>')[0].match(/<td[\s>]/g)).toHaveLength(heads);
    });

    test('a position and a sort stay in the links; an unknown one falls back', async () => {
        const html = await render('?team=9001&pos=RB&sort=plays');
        expect(keys(html)).toEqual(['1011']);
        expect(html).toMatch(/match\?team=9001&(#38;|amp;)?pos=RB&(#38;|amp;)?sort=last"/);
        expect(text(html)).toContain('Running backs: most expected plays first');
        expect(keys(await render('?team=9001&pos=XX&sort=constructor'))).toEqual(['1006', '2', '1012', '1002']);
        const none = await render('?team=9001&pos=OL');
        expect(none).toContain('id="pro-no-hits"');
        expect(none).not.toContain('id="pro-match"');
    });

    test('a position with no play count has no play columns', async () => {
        const players = { ...state.players, 2: ['OL', 2, 3, null, null, null, null] };
        await PRO_BUCKET.put('pro/2026/portal/match/9001.json', JSON.stringify({ ...state, players }));
        const html = await render('?team=9001&pos=OL');
        expect(keys(html)).toEqual(['2']);
        expect(table(html, 'pro-match')).not.toMatch(/Expected|Last season/);
        expect(html).not.toContain('pro-match-unit');
    });

    test('an order that failed its test: no match numbers and no claim', async () => {
        const html = await render('?team=9002&pos=WR&sort=match');
        expect(keys(html)).toEqual(['1012', '1002']);
        expect(html).toContain('id="pro-match-untested"');
        expect(html).not.toContain('id="pro-match-trust"');
        expect(text(html)).not.toMatch(/×|of 136|best match|likely a player is/);
        expect(html).not.toMatch(/<th[^>]*>(\s*<a[^>]*>)?\s*Match\s*</);
    });

    test('the first 25, then all', async () => {
        const extra = Array.from({ length: 30 }, (_, i) => ({ ...board.entrants[1], espn_id: 5000 + i, name: `Fixture Extra ${i}`, has_profile: false }));
        const players = { ...state.players, ...Object.fromEntries(extra.map((e, i) => [e.espn_id, ['WR', 5 + i / 10, 1, 10, 0, 20, 10]])) };
        await PRO_BUCKET.put('pro/2026/portal/board.json', JSON.stringify({ ...read<object>('board'), entrants: [...board.entrants, ...extra] }));
        await PRO_BUCKET.put('pro/2026/portal/match/9001.json', JSON.stringify({ ...state, players }));
        const html = await render('?team=9001');
        expect(keys(html)).toHaveLength(25);
        expect(keys(html)[0]).toBe('5029');
        expect(html).toMatch(/href="[^"]*show=all"[^>]*>Show all 34</);
        expect(keys(await render('?team=9001&show=all'))).toHaveLength(34);
    });

    test('My Board is the Portal Board\'s, with this team\'s numbers, whatever the status', async () => {
        expect(await render('?team=9001')).toContain('id="pro-my-board-empty"');
        await SESSION.put('pro:board:coach@example.edu', JSON.stringify(['2', '1008', '1010', '77']));
        const html = await render('?team=9001');
        expect(keys(html, 'pro-my-board')).toEqual(['2', '1008', '1010']);
        const mine = (key: string) => text(table(html, 'pro-my-board').split(`data-key="${key}"`)[1].split('</tr>')[0]);
        expect(mine('2')).toContain('Available 3.2× 34 runs and catches');
        expect(mine('1008')).toContain('committed 1.1× 40 runs and catches');
        // the unit is the saved player's own, whichever position is open above
        expect(text(table(await render('?team=9001&pos=LB'), 'pro-my-board'))).toContain('3.2× 34 runs and catches');
        expect(mine('1010')).toContain('Available leaving this team — —');
        expect(table(html, 'pro-match').split('data-key="2"')[1].split('</tr>')[0]).toMatch(/value="remove"[^>]*aria-label="Remove Fixture Receiver"/);
        expect(html).toContain('name="back" value="/pro/portal/match?team=9001"');
    });

    test('files that are not there say so', async () => {
        expect(await render('?team=9003')).toContain('id="pro-match-no-file"');
        await PRO_BUCKET.put('pro/2026/portal/match/teams.json', 'not json');
        const html = await render('?team=9001');
        expect(html).toContain('id="pro-match-unavailable"');
        expect(html).not.toContain('id="pro-match-team"');
    });

    test('files that parse but are the wrong shape count as not there', async () => {
        for (const bad of [{}, { ...state, needs: null }, { ...state, players: null }]) {
            await PRO_BUCKET.put('pro/2026/portal/match/9001.json', JSON.stringify(bad));
            expect(await render('?team=9001')).toContain('id="pro-match-no-file"');
        }
        for (const bad of [{}, { teams: {} }, []]) {
            await PRO_BUCKET.put('pro/2026/portal/match/teams.json', JSON.stringify(bad));
            expect(await render('?team=9001')).toContain('id="pro-match-unavailable"');
        }
    });

    test('My Board that can\'t be read costs only its own section', async () => {
        const get = vi.spyOn(SESSION, 'get').mockRejectedValue(new Error('KV down'));
        const html = await render('?team=9001').finally(() => get.mockRestore());
        expect(keys(html)).toEqual(['1006', '2', '1012', '1002']);
        expect(html).toContain('id="pro-my-board-unavailable"');
        expect(html).not.toContain('id="pro-my-board-empty"');
    });
});
