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
    const options = [...select.matchAll(/<option value="([^"]*)"([^>]*)>/g)].map((m) => ({ value: m[1], selected: /\bselected\b/.test(m[2]) }));
    expect(options.map((o) => o.value)).toContain('game-completed');
    expect(options.filter((o) => o.selected)).toEqual([{ value: '', selected: true }]);
}, 60_000);
