import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

// The Overview tab's purge form sends its tag select and its ids box together (/admin/api/purge-game?tags=&ids=).
// With game-completed preselected, an admin who typed only a game id purged every final game page as well.
test('the purge form starts on no tag, so ids alone purge only those games', async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import('../src/pages/admin/index.astro');
    const html = await container.renderToString(Page, {
        request: new Request('https://gameonpaper.com/admin'),
        locals: { adminAuthed: true } as any,
    });
    const select = html.match(/<select[^>]*id="purge-tag"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? '';
    // each option's value and whether it carries the `selected` attribute itself (not data-selected or the like)
    const options = [...select.matchAll(/<option\b([^>]*)>/g)].map(([, attrs]) => ({
        value: attrs.match(/(?:^|\s)value="([^"]*)"/)?.[1],
        selected: /(?:^|\s)selected(?=[\s=/]|$)/.test(attrs),
    }));
    expect(options.map((o) => o.value)).toContain('game-completed');
    // a scheduled game more than a day out carries only game-scheduled-future (utils/config getGameCacheConfig)
    expect(options.map((o) => o.value)).toContain('game-scheduled-future');
    expect(options.filter((o) => o.selected).length).toBeLessThanOrEqual(1);
    // what a browser shows: the option marked selected, else the first
    const shown = options.find((o) => o.selected) ?? options[0];
    expect(shown?.value).toBe('');
}, 60_000);
