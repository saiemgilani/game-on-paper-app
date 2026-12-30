// ACC-2026-0390: from the NFL, Tools > Data & Sources and Changelog opened the college pages, under the college header.
// The NFL now has its own copy of each (pages/nfl/data-sources.astro, pages/nfl/changelog/**); every other league keeps
// the site's. The data-sources page itself is tested in dataStatus.render.test.ts.
import './helpers/basketballPreview';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readdirSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

import Header from '../src/components/Header.astro';
import Footer from '../src/components/Footer.astro';
import { sitePageCopy, sitePagePath } from '../src/utils/sitePages';
import { LEAGUES, type League } from '../src/utils/league';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const tools = async (league: League, extra: Record<string, unknown> = {}) => {
    const html = await container.renderToString(Header, { locals: { league, preview: true, ...extra } as any });
    const link = (label: string) => html.match(new RegExp(`<a href="([^"]*)" class="dropdown-item">${label}</a>`))?.[1];
    return { sources: link('Data (?:&amp;|&) Sources'), changelog: link('Changelog') };
};

const ENTRIES = readdirSync(new URL('../src/pages/changelog/', import.meta.url)).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).map((f) => f.slice(0, 10)).sort();

describe('Tools > Data & Sources and Changelog', () => {
    test('the NFL links its own copies', async () => {
        expect(await tools('nfl')).toEqual({ sources: '/nfl/data-sources', changelog: '/nfl/changelog' });
    });
    test('college football links the site\'s pages', async () => {
        expect(await tools('cfb')).toEqual({ sources: '/data-sources', changelog: '/changelog' });
    });
    const BBALL = (Object.keys(LEAGUES) as League[]).filter((lg) => LEAGUES[lg].sport === 'basketball');
    // 'bball-site-pages' (preview): a preview viewer gets the league's copies, everyone else the site's pages, as before
    test.each(BBALL)('%s links its own copies in preview, the site\'s pages without it', async (league) => {
        expect(await tools(league)).toEqual({ sources: `/${league}/data-sources`, changelog: `/${league}/changelog` });
        expect(await tools(league, { preview: false })).toEqual({ sources: '/data-sources', changelog: '/changelog' });
    });
});

describe('Glossary, About and Pricing keep the reader\'s league (ACC-2026-0390)', () => {
    test('the NFL Header and Footer link its copies; college football the site\'s pages', async () => {
        const nfl = await container.renderToString(Header, { locals: { league: 'nfl', preview: true } as any });
        expect(nfl).toMatch(/<a href="\/nfl\/glossary[^"]*" class="dropdown-item">Glossary<\/a>/);
        const foot = await container.renderToString(Footer, { locals: { league: 'nfl', preview: true } as any });
        expect(foot).toMatch(/<a href="\/nfl\/glossary[^"]*"[^>]*>Glossary<\/a>/);
        expect(foot).toMatch(/<a href="\/nfl\/about"[^>]*>About<\/a>/);
        const cfb = await container.renderToString(Header, { locals: { league: 'cfb', preview: true } as any });
        expect(cfb).toMatch(/<a href="\/glossary[^"]*" class="dropdown-item">Glossary<\/a>/);
    }, 60_000);

    test("an admin's ?admin_view= rides along to a league's copy, as the league switch does", async () => {
        const html = await container.renderToString(Header, { request: new Request('https://gameonpaper.com/nba/scoreboard?admin_view=preview'), locals: { league: 'nba', preview: true } as any });
        expect(html).toMatch(/<a href="\/nba\/glossary[^"]*admin_view=preview[^"]*" class="dropdown-item">Glossary<\/a>/);
        expect(html).toContain('href="/nba/changelog?admin_view=preview"');
    }, 60_000);

    test('sitePagePath and sitePageCopy', () => {
        // the NFL's /pricing copy waits on 'nfl-site-pricing' (preview); its glossary and about are live
        expect(sitePagePath('nfl', '/pricing#plus', {} as any)).toBe('/pricing#plus');
        expect(sitePagePath('nfl', '/pricing#plus', { preview: true } as any)).toBe('/nfl/pricing#plus');
        expect(sitePagePath('nfl', '/pricing#plus', { flagOverrides: { 'nfl-site-pricing': true } } as any)).toBe('/nfl/pricing#plus');
        expect(sitePagePath('nfl', '/pricing/?from=x', {} as any)).toBe('/pricing/?from=x');
        expect(sitePagePath('nfl', '/glossary', {} as any)).toBe('/nfl/glossary');
        expect(sitePagePath('nfl', '/about', {} as any)).toBe('/nfl/about');
        expect(sitePagePath('cfb', '/pricing#plus', {} as any)).toBe('/pricing#plus');
        expect(sitePagePath(undefined, '/about', {} as any)).toBe('/about');
        expect(sitePagePath('nba', '/about', {} as any)).toBe('/about'); // the copies are in preview
        expect(sitePagePath('nba', '/about', { preview: true } as any)).toBe('/nba/about');
        expect(sitePageCopy('/nfl/pricing')).toEqual({ league: 'nfl', page: '/pricing' });
        expect(sitePageCopy('/wbb/changelog/2026-10-28')).toEqual({ league: 'wbb', page: '/changelog' });
        expect(sitePageCopy('/nba/glossary/')).toEqual({ league: 'nba', page: '/glossary' });
        expect(sitePageCopy('/pricing')).toBeNull();
        expect(sitePageCopy('/nfl/teams')).toBeNull();
        expect(sitePageCopy('/nfl/pricingx')).toBeNull();
    });

    test.each([['glossary', '/glossary/'], ['about', '/about'], ['pricing', '/pricing']])('/nfl/%s renders the site\'s page under the NFL header, canonical %s', async (page, canonical) => {
        const { default: Page } = await import(`../src/pages/nfl/${page}.astro`);
        const html = await container.renderToString(Page, { request: new Request(`https://gameonpaper.com/nfl/${page}`), locals: { preview: true } as any });
        expect(html).toContain(`<link rel="canonical" href="https://gameonpaper.com${canonical}"`);
        expect(html).toMatch(/<a href="\/nfl" class="nav-link px-2 link-secondary">Scoreboard<\/a>/);
    }, 60_000);

    // pages/[league]/ serves the basketball leagues only: the NFL has its own pages, and anything else is the site's 404
    test.each([['nfl'], ['cfb'], ['nope']])('/%s/glossary from pages/[league]/ is the 404', async (league) => {
        const { default: Page } = await import('../src/pages/[league]/glossary.astro');
        await expect(container.renderToString(Page, { request: new Request(`https://gameonpaper.com/${league}/glossary`), params: { league }, locals: { preview: true } as any }))
            .rejects.toThrow(/route \/404/);
    });

    test("/nfl/pricing checks 'nfl-site-pricing' on the page too: off, it is the 404 even in preview", async () => {
        const { default: Page } = await import('../src/pages/nfl/pricing.astro');
        await expect(container.renderToString(Page, { request: new Request('https://gameonpaper.com/nfl/pricing'), locals: { preview: true, flagOverrides: { 'nfl-site-pricing': false } } as any }))
            .rejects.toThrow(/route \/404/);
    });
    test('a basketball copy checks its flag on the page too: off, it is the 404 even in preview', async () => {
        const { default: Page } = await import('../src/pages/[league]/glossary.astro');
        await expect(container.renderToString(Page, { request: new Request('https://gameonpaper.com/nba/glossary'), params: { league: 'nba' }, locals: { preview: true, flagOverrides: { 'bball-site-pages': false } } as any }))
            .rejects.toThrow(/route \/404/);
    });

    test('a basketball league\'s Data & Sources names its feeds and leaves out the football-only lines', async () => {
        const { default: Page } = await import('../src/pages/[league]/data-sources.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/mbb/data-sources'), params: { league: 'mbb' }, locals: { preview: true } as any });
        expect(html).toContain('<a href="https://espn.com/mens-college-basketball">ESPN</a>\'s public men&#39;s college basketball feeds');
        expect(html).not.toContain('Community data'); // college football's line (the site Footer credits it everywhere)
        expect(html).not.toContain('Adjusted EPA/Play');
    }, 60_000);

    test('a basketball league\'s changelog lists every entry at its copy', async () => {
        const { default: Page } = await import('../src/pages/[league]/changelog/index.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/nba/changelog'), params: { league: 'nba' }, locals: { preview: true } as any });
        const links = [...html.matchAll(/<dt class="col-sm-3"><a href=([^>\s]+)>/g)].map((m) => m[1]).sort();
        expect(links).toEqual(ENTRIES.map((d) => `/nba/changelog/${d}`));
        expect(html).toContain('<link rel="canonical" href="https://gameonpaper.com/changelog"');
    }, 60_000);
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
