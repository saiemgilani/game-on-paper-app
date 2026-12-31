import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { NOTES } from '../src/utils/easyRead';

vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

test('off, a page and a table carry nothing of it, a preview viewer\'s included', async () => {
    const { default: GenericPage } = await import('../src/layouts/GenericPage.astro');
    const container = await AstroContainer.create();
    const page = (locals: object) => container.renderToString(GenericPage, { props: { title: 't', subtitle: 's', slug: '/x', breadcrumbs: [] }, locals: { league: 'cfb', flagOverrides: { 'site-search': false }, ...locals } as any });
    for (const locals of [{}, { preview: true, flagOverrides: { 'site-search': false } }]) expect(await page(locals)).not.toMatch(/note-more|more-right|easy-read/);
    expect(await page({ flagOverrides: { 'site-search': false, 'easy-read': true } })).toMatch(/note-more[\s\S]*data-flag="easy-read"/);
});

test('the stylesheet and the script pick the same notes', () => {
    const css = readFileSync(new URL('../src/components/EasyReadHead.astro', import.meta.url), 'utf8');
    expect(css).toContain(NOTES.replace(/\)$/, ', .is-open)'));
});
