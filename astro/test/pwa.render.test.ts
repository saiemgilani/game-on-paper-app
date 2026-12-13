/**
 * 'pwa' (NM-0385) on the real scoreboard render (fixtures/README.md: cfb/scoreboard-2026-w13.json). Off, the page is
 * today's: site.webmanifest and no install line. On, the only differences are the manifest link and the Footer's install
 * line with its script.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { beforeAll, expect, test } from 'vitest';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function scoreboard(locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const games = JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-w13.json', import.meta.url), 'utf8')).content.sbData.events;
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games },
        request: new Request('https://gameonpaper.com/'),
        locals: locals as any,
    });
    return html.replace(/ uid="[^"]*"/g, '');  // Astro's island ids are random per render
}
const LINE = /<p id="pwa-install" data-flag="pwa" hidden>[\s\S]*?<\/script>/;

test('off: the old manifest, no install line, no worker', async () => {
    const off = await scoreboard({});
    expect(off).toContain('<link rel="manifest" href="/site.webmanifest">');
    expect(off).not.toMatch(/app\.webmanifest|sw\.js|data-flag="pwa"/);
});

test('on: the app manifest and the install line, and nothing else differs', async () => {
    const [off, on] = await Promise.all([scoreboard({}), scoreboard({ flagOverrides: { pwa: true } })]);
    expect(on).toContain('<link rel="manifest" href="/app.webmanifest">');
    expect(on).toMatch(LINE);
    expect(on.match(LINE)![0]).toContain("navigator.serviceWorker.register('/sw.js')");
    expect(on.replace('/app.webmanifest', '/site.webmanifest').replace(LINE, '')).toBe(off);
});

test('the app manifest names its icons, scope and display', () => {
    const m = JSON.parse(readFileSync(new URL('../public/app.webmanifest', import.meta.url), 'utf8'));
    expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone' });
    for (const i of m.icons) expect(() => readFileSync(new URL(`../public${i.src}`, import.meta.url))).not.toThrow();
    expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
});
