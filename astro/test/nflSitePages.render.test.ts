// ACC-2026-0390: from the NFL, Tools > Data & Sources and Changelog opened the college pages, under the college header.
// The NFL now has its own copy of each (pages/nfl/data-sources.astro, pages/nfl/changelog/**); every other league keeps
// the site's. The data-sources page itself is tested in dataStatus.render.test.ts.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readdirSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

import Header from '../src/components/Header.astro';
import { LEAGUES, type League } from '../src/utils/league';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const tools = async (league: League) => {
    const html = await container.renderToString(Header, { locals: { league, preview: true } as any });
    const link = (label: string) => html.match(new RegExp(`<a href="([^"]*)" class="dropdown-item">${label}</a>`))?.[1];
    return { sources: link('Data (?:&amp;|&) Sources'), changelog: link('Changelog') };
};

const ENTRIES = readdirSync(new URL('../src/pages/changelog/', import.meta.url)).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).map((f) => f.slice(0, 10)).sort();

describe('Tools > Data & Sources and Changelog', () => {
    test('the NFL links its own copies', async () => {
        expect(await tools('nfl')).toEqual({ sources: '/nfl/data-sources', changelog: '/nfl/changelog' });
    });
    test.each((Object.keys(LEAGUES) as League[]).filter((lg) => lg !== 'nfl'))('%s links the site\'s pages', async (league) => {
        expect(await tools(league)).toEqual({ sources: '/data-sources', changelog: '/changelog' });
    });
});

describe('/nfl/changelog', () => {
    test('the index lists every entry at its NFL copy, under the NFL header, with the site\'s index as canonical', async () => {
        const { default: Page } = await import('../src/pages/nfl/changelog/index.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/nfl/changelog'), locals: {} as any });
        const links = [...html.matchAll(/<dt class="col-sm-3"><a href=([^>\s]+)>/g)].map((m) => m[1]).sort();
        expect(links).toEqual(ENTRIES.map((d) => `/nfl/changelog/${d}`));
        expect(html).toContain('<link rel="canonical" href="https://gameonpaper.com/changelog"');
        expect(html).toMatch(/<a href="\/nfl" class="nav-link px-2 link-secondary">Scoreboard<\/a>/);
        expect(html).toContain('<a href="/nfl">gameonpaper.com</a>');
    }, 60_000);

    test('the site\'s index is unchanged: its entries at /changelog/<date>, no canonical override', async () => {
        const { default: Page } = await import('../src/pages/changelog/index.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/changelog'), locals: {} as any });
        const links = [...html.matchAll(/<dt class="col-sm-3"><a href=([^>\s]+)>/g)].map((m) => m[1]).sort();
        expect(links).toEqual(ENTRIES.map((d) => `/changelog/${d}`));
        expect(html).toContain('<link rel="canonical" href="https://gameonpaper.com/changelog"');
        expect(html).toMatch(/<a href="\/" class="nav-link px-2 link-secondary">Scoreboard<\/a>/);
    }, 60_000);

    test('an entry renders the site\'s markdown under the NFL header, breadcrumb to the NFL index, canonical the site\'s entry', async () => {
        const date = ENTRIES.at(-1)!;
        const { default: Page } = await import('../src/pages/nfl/changelog/[date].astro');
        const html = await container.renderToString(Page, { request: new Request(`https://gameonpaper.com/nfl/changelog/${date}`), params: { date }, locals: {} as any });
        expect(html).toContain(`<link rel="canonical" href="https://gameonpaper.com/changelog/${date}"`);
        expect(html).toContain('<a href="/nfl/changelog">Changelog</a>');
        expect(html).toMatch(/<a href="\/nfl" class="nav-link px-2 link-secondary">Scoreboard<\/a>/);
        // one document: the markdown's own layout, not wrapped in a second page
        expect(html.match(/<html/g)).toHaveLength(1);
        expect(html.match(/rel="canonical"/g)).toHaveLength(1);
        expect(html.match(/<h1 class="mb-0">/g)).toHaveLength(1);
    }, 60_000);

    // no entry for the date (or not a date): the site's 404, never a 500 from a missing module. The container has no
    // /404 page, so the rewrite throws naming the route (as agentDemo.render.test.ts reads it).
    test.each([['2099-01-01'], ['latest'], ['..%2Fx']])('/nfl/changelog/%s is the 404', async (date) => {
        const { default: Page } = await import('../src/pages/nfl/changelog/[date].astro');
        await expect(container.renderToString(Page, { request: new Request(`https://gameonpaper.com/nfl/changelog/${date}`), params: { date }, locals: {} as any }))
            .rejects.toThrow(/route \/404/);
    });

    test('the site\'s entry is unchanged: breadcrumb to /changelog, its own URL canonical', async () => {
        const date = ENTRIES.at(-1)!;
        const { default: Page } = await import(`../src/pages/changelog/${date}.md`);
        const html = await container.renderToString(Page, { request: new Request(`https://gameonpaper.com/changelog/${date}`), locals: {} as any });
        expect(html.match(/<html/g)).toHaveLength(1);
        expect(html).toContain(`<link rel="canonical" href="https://gameonpaper.com/changelog/${date}"`);
        expect(html).toContain('<a href="/changelog">Changelog</a>');
    }, 60_000);
});
