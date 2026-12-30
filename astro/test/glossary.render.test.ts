import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test } from 'vitest';
import { generateGlossaryItems } from '../src/resources/glossary';
import { termSlugs } from '../src/utils/seo';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

describe('glossary term anchors', () => {
    test('every term is an h3 carrying its slug id; the letter sections stay', async () => {
        const { default: Page } = await import('../src/pages/glossary.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/glossary/') });
        const terms = [...generateGlossaryItems().values()].flat();
        expect([...html.matchAll(/<h3 class="col-sm-3 glossary-term"/g)]).toHaveLength(terms.length);
        for (const slug of termSlugs(terms).values()) expect(html).toContain(`id="${slug}"`);
        expect(html).not.toContain('<dt');
        expect(html).not.toContain('<dd');
        expect(html).toContain('id="glossary-section-S"');
        expect(html).toContain('"url":"https://gameonpaper.com/glossary/#havoc-rate"');
    });
    test('the term heading resets to the look of the <dt> it replaced', () => {
        const css = readFileSync(new URL('../public/assets/css/base.css', import.meta.url), 'utf8');
        const rule = css.match(/\.glossary-term\s*\{([^}]*)\}/)?.[1] ?? '';
        for (const decl of ['font-family: inherit', 'font-size: inherit', 'font-weight: 700', 'line-height: inherit', 'margin: 0']) {
            expect(rule).toContain(decl);
        }
    });
});

test('the canonical glossary offers feedback only to authenticated viewers', async () => {
    const { default: Page } = await import('../src/pages/glossary.astro');
    const render = (adminAuthed: boolean) => container.renderToString(Page, {
        request: new Request('https://gameonpaper.com/glossary/'),
        locals: { adminAuthed } as any,
    });
    const admin = await render(true);
    expect(admin).toContain('data-feedback-inbox');
    expect(admin).toContain('/admin/api/feedback');
    const guest = await render(false);
    expect(guest).not.toContain('data-feedback-inbox');
    expect(guest).not.toContain('/admin/api/feedback');
    expect(guest).toContain('href="https://cfbfastr.sportsdataverse.org/reference/cfbd_stats_game_havoc.html">Havoc Rate</a>');
});

describe('glossary controls', () => {
    test('one h1, the page name, not the <title> string', async () => {
        const { default: Page } = await import('../src/pages/glossary.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/glossary/') });
        const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => m[1].trim());
        expect(h1s).toEqual(['College Football Advanced Stats Glossary']);
    }, 60_000);

    test('every <select> on the page has an accessible name', async () => {
        // Lighthouse's `select-name` audit: the mobile section picker shipped without
        // one and the PR evidence flagged it on /glossary.
        const { default: Page } = await import('../src/pages/glossary.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/glossary/') });
        const selects = [...html.matchAll(/<select\b[^>]*>/g)].map((m) => m[0]);
        expect(selects.length).toBeGreaterThan(0);
        for (const tag of selects) {
            const id = tag.match(/\bid="([^"]+)"/)?.[1];
            const named = /\baria-label(ledby)?="[^"]+"/.test(tag) || (!!id && html.includes(`for="${id}"`));
            expect(named, tag).toBe(true);
        }
    }, 60_000);
});
