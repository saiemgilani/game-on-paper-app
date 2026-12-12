/**
 * The Header's Prediction Tracker link ('prediction-tracker'): it carries an admin's ?view= / ?flags= override, as the
 * league switch does (utils/adminView.ts carryAdminParams), so an admin who turned the flag on only in the query string
 * lands on the page, not on the 404 the middleware serves without the override.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test } from 'vitest';
import { FLAGS } from '../src/utils/features';

async function header(search: string, locals: Record<string, unknown>) {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Header } = await import('../src/components/Header.astro');
    return container.renderToString(Header, { request: new Request(`https://gameonpaper.com/${search}`), locals: { league: 'cfb', ...locals } as any });
}
const link = (html: string) => html.match(/<a href="([^"]*)" class="dropdown-item" id="nav-prediction-tracker">/)?.[1];

describe('the Prediction Tracker link', () => {
    test("keeps an admin's ?flags= and ?view= override", async () => {
        const flags = await header('?flags=prediction-tracker:on', { adminAuthed: true, flagOverrides: { 'prediction-tracker': true } });
        expect(link(flags)).toBe('/predictions?flags=prediction-tracker%3Aon');
        const view = await header('?admin_view=preview', { adminAuthed: true, preview: true });
        expect(link(view)).toBe('/predictions?admin_view=preview');
    }, 60_000);

    test('a preview-cookie viewer gets the bare link; flag off, no link', async () => {
        expect(link(await header('', { preview: true }))).toBe('/predictions');
        expect(await header('', {})).not.toContain('nav-prediction-tracker');
    }, 60_000);

    test("once public, every league's Tools menu links its own page; in preview only college football's does", async () => {
        expect(await header('', { preview: true, league: 'nfl' })).not.toContain('nav-prediction-tracker');
        const [flag, bb] = [FLAGS['prediction-tracker'], FLAGS['bball-pregame-projection']];
        FLAGS['prediction-tracker'] = 'on';
        try {
            expect(link(await header('', { league: 'nfl' }))).toBe('/nfl/predictions');
            // and only where the league's pregame number is public too
            FLAGS['bball-pregame-projection'] = 'preview';
            expect(await header('', { league: 'wbb' })).not.toContain('nav-prediction-tracker');
            FLAGS['bball-pregame-projection'] = 'on';
            expect(link(await header('', { league: 'wbb' }))).toBe('/wbb/predictions');
        } finally { FLAGS['prediction-tracker'] = flag; FLAGS['bball-pregame-projection'] = bb; }
    }, 60_000);
});
