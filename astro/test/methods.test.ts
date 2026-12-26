// The method pages ('bball-methods', ACC-2026-0468).
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { expect, test } from 'vitest';
import { METHOD_CHANGES, METHODS, methodsFor, testOf } from '../src/utils/methods';
import { bballOnly } from './helpers/flags';

const LEAGUES = ['nba', 'wnba', 'mbb', 'wbb'] as const;

test('every rating says how it tested in every league that shows it, and names the record its figures come from', () => {
    expect(new Set(METHODS.map((m) => m.id)).size).toBe(METHODS.length);
    for (const l of LEAGUES) for (const m of methodsFor(l)) expect(testOf(m, l).length, `${l} ${m.id}`).toBeGreaterThan(40);
    for (const m of METHODS) {
        expect(m.source, m.id).toMatch(/\.(json|py|md)/);
        // no test is written for a league that does not show the rating
        for (const l of Object.keys(m.test)) if (l !== 'all') expect(m.leagues, m.id).toContain(l);
    }
    for (const c of METHOD_CHANGES) { expect(c.day).toMatch(/^\d{4}-\d{2}-\d{2}$/); for (const id of c.ids) expect(METHODS.map((m) => m.id)).toContain(id); }
    expect(METHOD_CHANGES.map((c) => c.day)).toEqual([...METHOD_CHANGES.map((c) => c.day)].sort().reverse());
});
test('the page: a section a rating, no record\'s file name on it, and the 404 with the flag off', async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const pages = {
        nba: () => import('../src/pages/nba/methods.astro'), wnba: () => import('../src/pages/wnba/methods.astro'),
        mbb: () => import('../src/pages/mbb/methods.astro'), wbb: () => import('../src/pages/wbb/methods.astro'),
    };
    for (const l of LEAGUES) {
        const { default: Page } = await pages[l]();
        const html = await container.renderToString(Page, { request: new Request(`https://gameonpaper.com/${l}/methods`), locals: { preview: true, flagOverrides: bballOnly('bball-methods') } as any });
        for (const m of METHODS) expect(html.includes(`<section id="${m.id}"`), `${l} ${m.id}`).toBe(m.leagues.includes(l));
        const main = html.slice(html.indexOf('id="methods"'), html.indexOf('id="changes"'));
        // each league's own test text, so a college page can't show the other's
        expect(main).toContain(testOf(METHODS.find((m) => m.id === 'team-strength')!, l).replaceAll("'", '&#39;'));
        expect(main).not.toMatch(/\.json|\.py|project-files/);
        // the empty note stands only where no change is listed for the league
        expect(html.includes('changes are listed here yet'), l).toBe(!METHOD_CHANGES.some((c) => c.leagues.includes(l)));
        if (l === 'nba') expect(html).toContain('December 23, 2026: RAPM, BPM and WAR');
        // the container can't serve the rewrite target; that the page asks for /404 is the check
        await expect(container.renderToString(Page, { request: new Request(`https://gameonpaper.com/${l}/methods`), locals: { preview: true, flagOverrides: bballOnly() } as any })).rejects.toThrow('/404');
    }
});
