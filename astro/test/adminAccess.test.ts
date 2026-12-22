import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import type { APIContext } from 'astro';
import { JSDOM } from 'jsdom';
import { expect, test, vi } from 'vitest';
import { inspect, samples, selection, audiences, type Selection } from '../src/admin/accessPolicy';
import { renderSample } from '../src/admin/accessFrame';
import { renderLocals } from './helpers/renderLocals';
import { isFlagName } from '../src/utils/features';
import { proAllows } from '../src/utils/pro';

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
            for (const addons of [[], ['portal'], ['dossier']] as Selection['addons'][]) {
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
    expect(inspect(sample('/nfl/game/401873094'), guest).locals.pro).toBeNull();
});

test('admin-access is owner only even with the flag on', async () => {
    const { default: Page } = await import('../src/pages/admin/access.astro');
    const container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    const render = (locals: Partial<App.Locals>) => container.renderToResponse(Page, {
        request: new Request('https://gameonpaper.com/admin/access?tier=agency&page=%2Fpro%2Fmarket'), locals: renderLocals(locals),
    });
    const allowed = { adminAuthed: true, adminUser: owner, flagOverrides: { 'admin-access': true } };
    for (const locals of [{}, { ...allowed, adminAuthed: false }, { ...allowed, adminUser: undefined },
        { ...allowed, flagOverrides: { 'admin-access': false } },
        { ...allowed, adminUser: { ...owner, role: 'reviewer' as const } }]) {
        expect((await render(locals)).status).toBe(404);
    }
    const response = await render(allowed);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    const doc = new JSDOM(await response.text()).window.document;
    expect(doc.querySelectorAll('tr[data-route]')).toHaveLength(samples.length);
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

test('a render has no operator identity and cannot return a redirect or set cookies', async () => {
    const ctx = request('/glossary/');
    const result = await renderSample(ctx, async target => {
        expect(target).toBeInstanceOf(Request);
        expect((target as Request).headers.get('cookie')).toBeNull();
        expect((target as Request).url).toBe('https://gameonpaper.com/glossary/');
        expect(ctx.locals).toMatchObject({ pro: null, plus: null, adminAuthed: false, adminPlus: false });
        expect(ctx.locals.adminUser).toBeUndefined();
        expect(ctx.locals.adminActor).toBeUndefined();
        expect(ctx.locals.flagOverrides).toBeUndefined();
        return new Response(null, { status: 302, headers: { location: '/admin', 'set-cookie': 'test=1' } });
    });
    expect(result.status).toBe(502);
    expect(result.headers.has('location')).toBe(false);
    expect(result.headers.has('set-cookie')).toBe(false);
    expect(result.headers.get('content-security-policy')).toContain('sandbox');
});
