/** 'compact-view' (ACC-2026-0617): the switch hides the notes, and only them, and the choice is there before the next page is painted. */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { globSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { COMPACT_HEAD_SCRIPT, COMPACT_KEY, initCompactView } from '../src/utils/compactView';

const render = async (slot: string, locals: Record<string, unknown>) => {
    const { default: GenericPage } = await import('../src/layouts/GenericPage.astro');
    return (await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) })).renderToString(GenericPage, {
        props: { title: 'T', subtitle: 'S', slug: '/x', breadcrumbs: [] }, slots: { default: slot },
        request: new Request('https://gameonpaper.com/kneel'), locals: { league: 'cfb', ...locals } as any,
    });
};
const NOTE = '<p data-intro id="note">How to read this.</p><p id="data">1</p>';
/** a page whose scripts are not run by jsdom: the head script is run by hand, as the browser would */
const open = (html: string, kept: Map<string, string>) => {
    const { window } = new JSDOM(html, { runScripts: 'outside-only', url: 'https://gameonpaper.com/kneel' });
    kept.forEach((v, k) => window.localStorage.setItem(k, v));
    window.eval(COMPACT_HEAD_SCRIPT);
    initCompactView(window.document, () => window.localStorage);
    const button = window.document.querySelector<HTMLButtonElement>('#compact-view button')!;
    const shown = (id: string) => window.getComputedStyle(window.document.getElementById(id)!).display !== 'none';
    return { window, shown, pressed: () => button.getAttribute('aria-pressed'), flip: () => button.click() };
};

test('on: the notes go, the data stays, and the next page starts that way', async () => {
    const html = await render(NOTE, { preview: true });
    expect(html.indexOf(COMPACT_HEAD_SCRIPT)).toBeGreaterThan(0);
    expect(html.indexOf(COMPACT_HEAD_SCRIPT)).toBeLessThan(html.indexOf('</head>'));
    const first = open(html, new Map());
    expect(first.window.document.getElementById('compact-view')!.hidden).toBe(false);
    expect([first.pressed(), first.shown('note'), first.shown('data')]).toEqual(['false', true, true]);
    first.flip();
    expect([first.shown('note'), first.shown('data')]).toEqual([false, true]);
    expect(first.window.localStorage.getItem(COMPACT_KEY)).toBe('1');
    const next = open(html, new Map([[COMPACT_KEY, '1']]));
    expect([next.pressed(), next.shown('note')]).toEqual(['true', false]);
    next.flip();
    expect([next.shown('note'), next.window.localStorage.getItem(COMPACT_KEY)]).toEqual([true, null]);
});
test('a page with no note has no button showing', async () => {
    const { window } = open(await render('<p>1</p>', { preview: true }), new Map());
    expect(window.document.getElementById('compact-view')!.hidden).toBe(true);
});
test('/records: how far back the records go stays in compact view', async () => {
    const { default: Page } = await import('../src/components/teamtools/GameRecords.astro');
    const html = await (await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) })).renderToString(Page, {
        props: { bowls: false, lists: null }, request: new Request('https://gameonpaper.com/records'), locals: { league: 'cfb', preview: true } as any,
    });
    const { window, shown } = open(html, new Map([[COMPACT_KEY, '1']]));
    expect(window.document.documentElement.hasAttribute('data-compact')).toBe(true);
    expect(window.document.getElementById('records-lead')!.textContent).toContain('Older games can beat these.');
    expect(shown('records-lead')).toBe(true);
});
test('off, and on a basketball page: not a byte', async () => {
    for (const locals of [{}, { preview: true, flagOverrides: { 'compact-view': false } }, { preview: true, league: 'nba' }]) expect(await render(NOTE, locals)).not.toMatch(/compact/i);
});
test('nothing a reader must see is marked as a note', () => {
    const files = globSync('src/**/*.{astro,svelte}').filter((f) => !f.includes('CompactView'));
    const notes = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/<(p|span) data-intro(?:=\{[^}]*\})?[^>]*>([\s\S]*?)<\/\1>/g)].map((m) => m[2]));
    expect(notes.length).toBeGreaterThan(35);
    for (const n of notes) expect(n).not.toMatch(/unavailable|could not|try again|No (players|teams) on|creativecommons|left off|Before 20|not considered|does not name|Older games can beat/i);
});
