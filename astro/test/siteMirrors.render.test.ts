import './helpers/basketballPreview';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test } from 'vitest';
import { renderLocals } from './helpers/renderLocals';
import { SMOKE_ROUTES, gradeResponse } from '../scripts/lib/smoke-checks.mjs';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
});

const cases = [
    ['/glossary/', '/glossary/', 'College Football Advanced Stats Glossary', () => import('../src/pages/glossary.astro')],
    ['/nfl/glossary', '/glossary/', 'NFL Advanced Stats Glossary', () => import('../src/pages/nfl/glossary.astro')],
    ['/about', '/about', 'About Game on Paper', () => import('../src/pages/about.astro')],
    ['/nfl/about', '/about', 'About Game on Paper', () => import('../src/pages/nfl/about.astro')],
    ['/pricing', '/pricing', 'Game on Paper Pro pricing', () => import('../src/pages/pricing.astro')],
    ['/nfl/pricing', '/pricing', 'Game on Paper Pro pricing', () => import('../src/pages/nfl/pricing.astro')],
] as const;

describe.each(cases)('%s', (path, canonical, heading, load) => {
    test('preserves the league, zoom and canonical URL across viewer changes', async () => {
        const { default: Page } = await load();
        const isGlossary = canonical === '/glossary/';
        // Pricing and About are still preview pages. Preview alone must never expose admin feedback.
        for (const adminAuthed of [false, true, false]) {
            const html = await container.renderToString(Page, {
                request: new Request('https://gameonpaper.com' + path),
                locals: renderLocals({ preview: !isGlossary || adminAuthed, adminAuthed }),
            });
            const doc = new JSDOM(html).window.document;
            expect(doc.documentElement.lang).toBe('en');
            expect([...doc.querySelectorAll('meta[name=viewport]')].map(v => v.getAttribute('content')))
                .toEqual(['width=device-width, initial-scale=1']);
            const brand = doc.querySelector('.blog-header-logo');
            expect(brand?.getAttribute('href')).toBe(path.startsWith('/nfl/') ? '/nfl' : '/');
            expect(brand?.querySelector('img')?.getAttribute('alt')).toBe('');
            expect(doc.querySelector('link[rel=canonical]')?.getAttribute('href')).toBe('https://gameonpaper.com' + canonical);
            expect(doc.querySelector('h1')?.textContent).toBe(heading);
            expect(doc.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(doc.title);
            expect(!!doc.querySelector('#feedback-open')).toBe(adminAuthed);
            if (isGlossary) {
                const smoke = SMOKE_ROUTES.find((r: { path: string }) => r.path === path);
                expect(gradeResponse(smoke, { status: 200, ms: 1, body: html })).toBeNull();
            }
        }
    }, 30_000);
});
