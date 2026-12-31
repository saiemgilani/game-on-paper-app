import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, expect, test, vi } from 'vitest';

// The preview switcher's control (components/PreviewBar.astro) in the Footer.
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

import Footer from '../src/components/Footer.astro';
import Header from '../src/components/Header.astro';
import { PREVIEW_FLAG_NAMES } from '../src/features/flags/registry';
import { VIEWS, type ViewAs } from '../src/utils/viewAs';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const state = (over: Partial<ViewAs> = {}): ViewAs => ({ view: null, menu: 'today', allowed: VIEWS, here: '/nba/shots?season=2026', own: false, ...over });
const footer = (locals: Record<string, unknown>) => container.renderToString(Footer, { locals: locals as any });
const links = (html: string) => [...html.matchAll(/<a class="btn[^"]*"[^>]*href="([^"]+)"[^>]*>([^<]+)</g)].map(([, href, label]) => [label.replaceAll('&#39;', "'"), href.replaceAll('&#38;', '&').replaceAll('&amp;', '&')]);

test('a visitor gets no byte of it; a preview render without the middleware keeps the plain badge', async () => {
    expect(await footer({})).not.toMatch(/preview-bar|PREVIEW|view_as/);
    const badge = await footer({ preview: true });
    expect(badge).toContain('>PREVIEW</div>');
    expect(badge).not.toContain('preview-bar');
});

test('the owner picks any view and menu, each link keeping the page and the other half', async () => {
    const html = await footer({ preview: true, viewAs: state({ view: 'plus', menu: 'open' }) });
    expect(html).toContain('Preview: Plus, all open</summary>');
    expect(links(html)).toEqual([
        ...['free', 'plus', 'pro', 'admin'].map((v) => [v[0].toUpperCase() + v.slice(1), `/preview/nba/shots?season=2026&view_as=${v}&view_menu=open`]),
        ["Today's menu", '/preview/nba/shots?season=2026&view_as=plus&view_menu=today'],
        ['Everything open', '/preview/nba/shots?season=2026&view_as=plus&view_menu=open'],
        ['New menu', '/preview/nba/shots?season=2026&view_as=plus&view_menu=new'],
    ]);
    expect(html.match(/aria-current="true"/g)).toHaveLength(2);
});

test('nothing picked: the plain word, nothing marked, and a menu pick starts from the widest view this viewer has', async () => {
    const html = await footer({ preview: true, viewAs: state({ here: '/' }) });
    expect(html).toContain('>Preview</summary>');
    expect(html).not.toContain('aria-current');
    expect(html).not.toContain('Stop using a view');
    expect(links(html).at(-1)).toEqual(['New menu', '/preview/?view_as=admin&view_menu=new']);
    const link = await footer({ preview: true, viewAs: state({ allowed: ['free'], here: '/' }) });
    expect(links(link).map(([label]) => label)).toEqual(['Free', "Today's menu", 'Everything open', 'New menu']);
    expect(links(link).at(-1)![1]).toBe('/preview/?view_as=free&view_menu=new');
    expect(link).toContain('href="/admin/login"');
});

test('an account page says it is the reader\'s own', async () => {
    const html = await footer({ preview: true, viewAs: state({ view: 'free', own: true }) });
    expect(html).toContain('Preview: your own account</summary>');
    expect(html).toContain('always show your own account');
});

test('a view leaves this browser\'s own Plus hint alone', async () => {
    const header = (viewAs: ViewAs) => container.renderToString(Header, { locals: {
        league: 'cfb', preview: true, viewAs, flagOverrides: { 'gop-plus': true, 'plus-gold-logo': true } } as any });
    expect(await header(state())).toContain('gop:plus');
    expect(await header(state({ view: 'plus', own: true }))).not.toContain('favicon-plus.svg');
    expect(await header(state({ view: 'free' }))).not.toContain('gop:plus');
    const plus = await header(state({ view: 'plus' })); // a page whose middleware reads no entitlement
    expect(plus).toContain('/assets/img/favicon-plus.svg');
    expect(plus).not.toContain('gop:plus');
});

test('"today\'s menu" is the visitor\'s Header, on sale; "everything open" adds the preview links', async () => {
    const onSale = { 'gop-plus': true, 'plus-teasers': true, pro: true, 'task-navigation': false };
    const header = (locals: Record<string, unknown>) => container.renderToString(Header, { locals: { league: 'cfb', flagOverrides: onSale, ...locals } as any });
    const visitor = await header({});
    const view = { preview: true, viewAs: state({ view: 'free', here: '/' }) };
    const withoutHint = (html: string) => html.replace(/<script>[^<]*gop:plus[^<]*<\/script>/g, '');
    for (const league of ['cfb', 'nfl', 'nba', 'wbb']) expect(await header({ ...view, league }), league).toBe(withoutHint(await header({ league })));
    const open = Object.fromEntries(PREVIEW_FLAG_NAMES.map((n) => [n, true]));
    const everything = await header({ preview: true, viewAs: state({ view: 'free', menu: 'open' }), flagOverrides: { ...open, ...onSale, 'site-menu': false } });
    const count = (html: string) => html.split('dropdown-item').length;
    expect(count(everything)).toBeGreaterThan(count(visitor) + 20);
});
