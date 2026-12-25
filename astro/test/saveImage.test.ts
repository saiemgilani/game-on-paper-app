// 'bball-save-image' (ACC-2026-0517): the image's title and footer, and the button that is the only thing on the page until it is pressed. The drawing
// itself needs a browser: scripts/walkthroughs/bball-player-table.mjs presses the button and checks the file.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';
import { imageFooter, imageTitle } from '../src/utils/saveImage';
import { bballOnly } from './helpers/flags';

test('the title is the page\'s, with the section when it says something else', () => {
    expect(imageTitle('Teams Tonight | NBA | Game on Paper', 'Costliest  absences')).toBe('Teams Tonight | NBA: Costliest absences');
    expect(imageTitle('Teams Tonight | NBA | Game on Paper', '')).toBe('Teams Tonight | NBA');
    expect(imageTitle('Conferences, 2025-26 | NCAAM | Game on Paper', 'Conferences')).toBe('Conferences, 2025-26 | NCAAM');
});
test('the footer is the address without its query, the day, and how much was left out', () => {
    const day = new Date(2026, 11, 24, 12);
    expect(imageFooter('https://gameonpaper.com/nba/teams/tonight?flags=x:on', day)).toBe('gameonpaper.com/nba/teams/tonight | Dec 24, 2026');
    expect(imageFooter('https://gameonpaper.com/nba/players/table', day, 50, 100)).toBe('gameonpaper.com/nba/players/table | Dec 24, 2026 | First 50 of 100 rows');
    expect(imageFooter('https://gameonpaper.com/nba/players/table', day, 30, 30)).not.toContain('First');
});
test('off, not a byte; on, one button on a basketball page and none on a football one', async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: GenericPage } = await import('../src/layouts/GenericPage.astro');
    const page = (league: string, flagOverrides: Record<string, boolean>, path = '/nba/x') => container.renderToString(GenericPage, {
        props: { title: 'T | NBA | Game on Paper', subtitle: 'S', slug: '/nba', breadcrumbs: [{ title: 'NBA', url: '/nba', active: false }] },
        request: new Request(`https://gameonpaper.com${path}`), locals: { league, preview: true, flagOverrides } as any });
    const enabled = await page('nba', bballOnly('bball-save-image'));
    expect(enabled.match(/id="save-image"/g)).toHaveLength(1);
    const { document } = new JSDOM(enabled).window;
    const save = document.querySelector('#save-image')!;
    expect(save.parentElement?.matches('.d-flex.flex-wrap')).toBe(true);
    expect(save.previousElementSibling?.matches('nav[aria-label="breadcrumb"]')).toBe(true);
    expect(save.classList.contains('position-absolute')).toBe(false);
    expect((await page('nba', bballOnly('bball-save-image'), '/nba/game/401766458')).match(/id="save-image"/g)).toHaveLength(1);
    expect(await page('nba', bballOnly())).not.toContain('save-image');
    expect(await page('cfb', bballOnly('bball-save-image'))).not.toContain('save-image');
});
