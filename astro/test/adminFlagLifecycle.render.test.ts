import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import { expect, test } from 'vitest';
import { JSDOM } from 'jsdom';
import { selectElement } from '../src/utils/selectElement';
import Page from '../src/pages/admin/flag-lifecycle.astro';
import { renderLocals } from './helpers/renderLocals';

test('only a named owner can filter the lifecycle view with preview enabled', async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    const owner = { user: 'owner', role: 'owner', name: 'Owner' } as const;
    const allowed = { adminAuthed: true, adminUser: owner, preview: true };
    const render = (locals: Partial<App.Locals>, query = '') => container.renderToResponse(Page, {
        request: new Request('https://gameonpaper.com/admin/flag-lifecycle?admin_view=preview' + query), locals: renderLocals(locals),
    });
    for (const locals of [{}, { ...allowed, adminAuthed: false }, { ...allowed, adminUser: undefined },
        { ...allowed, flagOverrides: { 'admin-flag-lifecycle': false } }, { ...allowed, preview: false },
        { ...allowed, adminUser: { ...owner, role: 'reviewer' as const } }]) {
        const response = await render(locals);
        expect(response.status).toBe(404);
        expect(response.headers.get('cache-control')).toContain('no-store');
    }
    const response = await render(allowed, '&view=controls&owner=platform&q=admin-flag-lifecycle');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const dom = new JSDOM(await response.text());
    const main = dom.window.document.querySelector('main[data-flag="admin-flag-lifecycle"]')!;
    expect(main.querySelectorAll('details')).toHaveLength(1);
    expect(main.querySelector('summary')!.textContent).toContain('admin-flag-lifecycle');
    expect(main.querySelector('input[name=admin_view]')?.getAttribute('value')).toBe('preview');
    expect(main.querySelector('form')?.getAttribute('method')).toBe('get');
    expect(main.querySelector('details a')?.getAttribute('href')).toBe('/admin/flags/admin-flag-lifecycle?admin_view=preview');
    const manual = new JSDOM(await (await render(allowed, '&view=manual&owner=typo')).text());
    const form = manual.window.document.querySelector('main[data-flag="admin-flag-lifecycle"] form')!;
    expect(selectElement(form, 'select[name=owner]')?.value).toBe('');
    expect(selectElement(form, 'select[name=view]')?.value).toBe('manual');
    expect(form.querySelector('option[value=shared]')?.textContent).toContain('multiple callers');
    expect(manual.window.document.querySelector('main')?.textContent).toContain('Inspect each caller');
    const page = new JSDOM(await (await render(allowed, '&page=1&view=preview')).text());
    expect(page.window.document.querySelectorAll('main details')).toHaveLength(40);
    expect(page.window.document.querySelector('nav[aria-label="Flag pages"] a')?.getAttribute('href')).toContain('page=2');
});
