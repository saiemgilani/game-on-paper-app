import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import football from '../src/static/glossary.json';
import basketball from '../src/static/glossary-basketball.json';
import { generateGlossaryItems } from '../src/resources/glossary';
import { FLAGS } from '../src/utils/features';
import { TERM_FAMILIES, fromGlossary, glossaryTerm, glossaryTerms, relatedTerms, termBoards, termDescription, termIndexed, termMetricLinks, termPath } from '../src/utils/glossaryTerms';
import { definitionText, termSlug } from '../src/utils/seo';
import { withoutRoot } from './helpers/astroRoot';
import { renderLocals } from './helpers/renderLocals';

// 'glossary-term-pages' (ACC-2026-0120): /glossary/<slug>, /nfl/glossary/<slug> and /[league]/glossary/<slug>.
const FLAG = 'glossary-term-pages';
const was = { [FLAG]: FLAGS[FLAG], 'metric-pages': FLAGS['metric-pages'] };
afterEach(() => { Object.assign(FLAGS, was); });

const all = [football, basketball].flatMap((f) => Object.values(f).flat()) as { term: string; slug?: string }[];
const slugs = all.map((e) => e.slug);

describe('the fixed slugs', () => {
    test('every entry has one, no two match, and none can be a section anchor', () => {
        expect(all.length).toBeGreaterThan(90);
        for (const e of all) expect(e.slug, e.term).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
        expect(slugs.filter((s, i) => slugs.indexOf(s) !== i)).toEqual([]);
        expect(slugs.filter((s) => s!.startsWith('glossary-section'))).toEqual([]);
    });

    test('they are the anchors the public glossary has had: renaming a term keeps its slug and adds a line here', () => {
        const kept: Record<string, string> = {
            // slug: the term it no longer spells
            'garbage-time-basketball': 'Garbage time',
            'season-impact-and-current-impact-wnba': 'Season impact and current impact',
        };
        expect(Object.fromEntries(all.filter((e) => e.slug !== termSlug(e.term)).map((e) => [e.slug, e.term]))).toEqual(kept);
    });
});

describe('related terms', () => {
    const everyTerm = [...generateGlossaryItems(true).values()].flat();

    test('every term is in a family, and every family names real terms once', () => {
        const inFamily = new Set(TERM_FAMILIES.flat());
        expect(slugs.filter((s) => !inFamily.has(s!))).toEqual([]);
        expect([...inFamily].filter((s) => !slugs.includes(s))).toEqual([]);
        for (const f of TERM_FAMILIES) expect(new Set(f).size, f[0]).toBe(f.length);
    });

    test('a term lists its neighbours, never itself or a term the glossary does not show', () => {
        for (const t of everyTerm) {
            const related = relatedTerms(t, everyTerm);
            expect(related.length, t.term).toBeGreaterThan(0);
            expect(related, t.term).not.toContain(t);
        }
        const listed = new Set(glossaryTerms());
        for (const t of glossaryTerms()) for (const r of relatedTerms(t)) expect(listed.has(r), r.term).toBe(true);
        expect(relatedTerms(glossaryTerm('expected-turnovers')!).map((t) => t.slug)).toEqual(['turnover-luck', 'havoc-rate']);
    });
});

test('the boards and metric pages are the ones with a column the term explains', () => {
    const epa = glossaryTerm('epa-per-play-epa-play')!;
    expect(termBoards(epa, 'cfb').length).toBeGreaterThan(0);
    for (const b of termBoards(epa, 'nfl')) expect(b.path).toMatch(/^\/nfl\/year\/\d{4}\/(team|player)s\/[a-z-]+$/);
    for (const m of termMetricLinks(epa, 'nfl')) expect(m.path).toMatch(/^\/nfl\/metrics\//);
    expect(termBoards(glossaryTerm('middle-8')!, 'cfb')).toEqual([]);
    // boards and columns with their own flag: the college ones are public, the NFL twins only for a viewer who has them
    const boards = (slug: string, league: 'cfb' | 'nfl', locals?: { preview: boolean }) => termBoards(glossaryTerm(slug)!, league, locals).map((b) => b.path.replace(/\d{4}/, 'Y'));
    expect(boards('deserved-wins', 'cfb')).toEqual(['/year/Y/teams/deserved-wins']);
    expect(boards('points-per-drive', 'cfb')).toEqual(['/year/Y/teams/drive-efficiency']);
    expect(boards('defense-vs-position', 'cfb')).toEqual(['/year/Y/teams/position-defense']);
    expect(boards('boom-rate', 'cfb')).toEqual(['/year/Y/players/passing', '/year/Y/players/rushing', '/year/Y/players/receiving']);
    for (const slug of ['deserved-wins', 'boom-rate']) {
        expect(boards(slug, 'nfl')).toEqual([]);
        expect(boards(slug, 'nfl', { preview: true }).length).toBeGreaterThan(0);
    }
});

test('a description fits a search result and does not open with where it came from', () => {
    for (const t of glossaryTerms()) {
        const d = termDescription(t);
        expect(d.length, t.term).toBeLessThanOrEqual(155);
        expect(d.length, t.term).toBeGreaterThan(20);
        expect(d, t.term).not.toMatch(/^\(|[<>]|[,;:] ?\.\.\.$/);
    }
});

test('a definition keeps its links into the glossary page', () => {
    expect(fromGlossary(`<a href='#glossary-section-E'>EPA</a> <a href="/about">x</a>`, '/nfl/glossary/')).toBe(`<a href='/nfl/glossary/#glossary-section-E'>EPA</a> <a href="/about">x</a>`);
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const PAGES = {
    cfb: () => import('../src/pages/glossary/[slug].astro'),
    nfl: () => import('../src/pages/nfl/glossary/[slug].astro'),
    nba: () => import('../src/pages/[league]/glossary/[slug].astro'),
};
type Lg = keyof typeof PAGES;
async function open(lg: Lg, slug: string, locals: Partial<App.Locals> = { preview: true }, search = '') {
    const { default: Page } = await PAGES[lg]();
    const path = `${lg === 'cfb' ? '' : `/${lg}`}/glossary/${slug}`;
    // the container has no router: a rewrite to the 404 page throws
    const res = await container.renderToResponse(Page, {
        params: { slug, ...(lg === 'nba' ? { league: 'nba' } : {}) }, request: new Request(`https://gameonpaper.com${path}${search}`),
        locals: renderLocals({ ...(lg === 'nba' ? { league: 'nba' } : {}), ...locals } as Partial<App.Locals>),
    }).catch((e: Error) => e);
    return res instanceof Error ? { missing: true, res } : { missing: res.status === 404, res };
}
async function page(lg: Lg, slug: string, locals?: Partial<App.Locals>, search?: string) {
    const { res } = await open(lg, slug, locals, search);
    if (res instanceof Error) throw res;
    const html = await res.text();
    return { html, doc: new JSDOM(html).window.document, robots: res.headers.get('x-robots-tag') };
}

describe.each(['cfb', 'nfl', 'nba'] as const)('%s term page', (lg) => {
    const prefix = lg === 'cfb' ? '' : `/${lg}`;

    test('shows the definition under the league header, with /glossary/<slug> canonical', async () => {
        const { html, doc } = await page(lg, 'expected-turnovers');
        const entry = glossaryTerm('expected-turnovers')!;
        expect(doc.querySelectorAll('h1')).toHaveLength(1);
        expect(doc.querySelector('h1')!.textContent).toBe(entry.term);
        const text = (s: string) => s.replace(/\s+/g, ' ').trim();
        expect(text(doc.querySelector('#term-definition')!.textContent!)).toBe(text(definitionText(entry.definition)));
        expect(doc.querySelector('link[rel=canonical]')!.getAttribute('href')).toBe('https://gameonpaper.com/glossary/expected-turnovers');
        expect(doc.querySelector('.blog-header-logo')!.getAttribute('href')).toBe(prefix || '/');
        const related = [...doc.querySelectorAll('#term-related a')].map((a) => a.getAttribute('href'));
        expect(related).toEqual([`${prefix}/glossary/turnover-luck`, `${prefix}/glossary/havoc-rate`]);
        expect(html).toContain(`href="${prefix}/glossary/#expected-turnovers"`);
        expect(doc.querySelector('.breadcrumb a[href$="/glossary/"]')!.getAttribute('href')).toBe(`${prefix}/glossary/`);
        expect(withoutRoot(doc.querySelector('[data-flag=glossary-term-pages]')!.outerHTML)).not.toMatch(/NaN|undefined|null|\[object/);
        const ld = [...doc.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent!)).flat().find((n) => n['@type'] === 'DefinedTerm');
        expect(ld).toMatchObject({ '@id': 'https://gameonpaper.com/glossary/#expected-turnovers', url: 'https://gameonpaper.com/glossary/expected-turnovers', name: entry.term });
    });

    test('its links keep an admin override', async () => {
        const { doc } = await page(lg, 'expected-turnovers', undefined, '?flags=glossary-term-pages:on');
        const links = [...doc.querySelectorAll('.breadcrumb a, [data-flag=glossary-term-pages] a[href*="/glossary/"]')].map((a) => a.getAttribute('href')!);
        expect(links.length).toBeGreaterThan(3);
        for (const href of links) expect(new URL(href, 'https://gameonpaper.com').searchParams.get('flags'), href).toBe('glossary-term-pages:on');
    });

    test('is the 404 with the flag off for the viewer, and for a term the glossary does not list', async () => {
        expect((await open(lg, 'expected-turnovers', { preview: false })).missing).toBe(true);
        expect((await open(lg, 'no-such-term')).missing).toBe(true);
    });
});

test('every listed term renders, and only a short definition is kept out of search', async () => {
    for (const t of glossaryTerms()) {
        const { doc, robots } = await page('cfb', t.slug);
        expect(doc.querySelector('h1')!.textContent, t.slug).toBe(t.term);
        expect(robots === 'noindex', t.slug).toBe(!termIndexed(t));
    }
}, 60_000);

test('a definition of 200 characters is indexed, one of 199 is not', () => {
    const of = (n: number) => termIndexed({ ...glossaryTerm('expected-turnovers')!, definition: 'x'.repeat(n) });
    expect([of(199), of(200)]).toEqual([false, true]);
});

test('metric pages are linked only for a viewer who has them', async () => {
    Object.assign(FLAGS, { [FLAG]: 'on' });
    expect((await page('cfb', 'epa-per-play-epa-play', { preview: false })).html).not.toContain('href="/metrics/');
    expect((await page('cfb', 'epa-per-play-epa-play')).html).toContain('href="/metrics/');
});

describe('the glossary page', () => {
    const hub = async (load: () => Promise<{ default: any }>, path: string, locals: Partial<App.Locals>) => {
        const { default: Page } = await load();
        return container.renderToString(Page, { request: new Request(`https://gameonpaper.com${path}`), locals: renderLocals(locals) });
    };
    test('links each term to its page in the reader league when the flag is on, and nothing when off', async () => {
        const nfl = () => import('../src/pages/nfl/glossary.astro');
        const on = await hub(nfl, '/nfl/glossary', { preview: true });
        for (const t of glossaryTerms()) expect(on, t.slug).toContain(`href="/nfl${termPath(t)}"`);
        // a basketball term listed for a preview viewer only has no page yet, so no link
        const linked = [...on.matchAll(/href="\/nfl\/glossary\/([a-z0-9-]+)"/g)].map((m) => m[1]);
        expect(linked.filter((s) => !glossaryTerm(s))).toEqual([]);
        const off = await hub(nfl, '/nfl/glossary', { preview: false });
        expect(off).not.toContain(FLAG);
        expect(off).not.toMatch(/href="[^"]*\/glossary\/[a-z]/);
    });
});

test('the sitemap lists the pages worth finding once the flag is public, and none before', async () => {
    const { GET } = await import('../src/pages/sitemap.xml');
    const terms = async () => [...(await ((GET as any)({}) as Response).text()).matchAll(/<loc>https:\/\/gameonpaper\.com(\/glossary\/[^<]+)<\/loc>/g)].map((m) => m[1]);
    Object.assign(FLAGS, { [FLAG]: 'preview' });
    expect(await terms()).toEqual([]);
    Object.assign(FLAGS, { [FLAG]: 'on' });
    expect(await terms()).toEqual(glossaryTerms().filter(termIndexed).map(termPath));
});
