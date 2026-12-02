/**
 * CFBE-6: with 'cfb-conference-ladder' off (the public viewer while it is 'preview'), what the flag touches renders
 * byte for byte what it did before the flag existed. The snapshots under __snapshots__/conference-ladder-flag-off/
 * were cut by THIS file run on the tree before the flag (origin/main 6d1dd4153, the base this PR was cut from), and
 * this tree must reproduce them exactly: the header of both football leagues (the one shared file the flag adds a
 * menu entry to) and the sitemap. Only the random astro-island uid is normalized. A later, intentional change to one
 * of these refreshes them with `vitest -u`.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));

let container: AstroContainer;
beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T12:00:00Z'));
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterAll(() => { vi.useRealTimers(); });

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '');
const normalize = (html: string) => html
    .replace(/\buid="[^"]*"/g, 'uid=""')
    .replaceAll(ROOT, '<root>')
    .replaceAll(encodeURI(ROOT), '<root>');
// the sitemap is ~800 KB: its digest and length stand in for it
const digest = (s: string) => `${createHash('sha256').update(s).digest('hex')} ${s.length}\n`;

describe('flag off: what it touches is unchanged', () => {
    for (const league of ['cfb', 'nfl']) {
        test(`${league} header`, async () => {
            const { default: Header } = await import('../src/components/Header.astro');
            const html = await container.renderToString(Header, {
                request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/teams`),
                locals: { league } as any,
            });
            await expect(normalize(html)).toMatchFileSnapshot(`./__snapshots__/conference-ladder-flag-off/${league}-header.html`);
        }, 30_000);
    }

    test('/sitemap.xml', async () => {
        const { GET } = await import('../src/pages/sitemap.xml');
        const body = await (await (GET as any)({ request: new Request('https://gameonpaper.com/sitemap.xml') })).text();
        await expect(digest(body)).toMatchFileSnapshot('./__snapshots__/conference-ladder-flag-off/sitemap.sha256');
    }, 30_000);
});
