/**
 * 'pwa' (NM-0385) on the real scoreboard render (fixtures/README.md: cfb/scoreboard-2026-w13.json). Off, the page is
 * today's: site.webmanifest and no install line. On, the only differences are the manifest link and the Footer's install
 * line with its script.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { beforeAll, expect, test, vi } from 'vitest';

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

async function installPage() {
    const html = await scoreboard({ flagOverrides: { pwa: true } });
    const { window } = new JSDOM(html.match(LINE)![0], { runScripts: 'outside-only' });
    const { promise, resolve } = Promise.withResolvers<void>();
    Object.defineProperty(window.navigator, 'serviceWorker', { value: { ready: promise, register: async () => {} } });
    Object.defineProperty(window, 'matchMedia', { value: () => ({ matches: false }) });
    window.eval(window.document.querySelector('script')!.textContent!);
    const row = window.document.querySelector('p')!;
    const offer = (prompt: () => Promise<void>) => window.dispatchEvent(
        Object.assign(new window.Event('beforeinstallprompt', { cancelable: true }), { prompt }));
    return { window, row, offer, button: row.querySelector('button')!, activate: async () => { resolve(); await promise; } };
}

test('a completed install cannot resurface when worker activation arrives late', async () => {
    const { window, row, offer, activate } = await installPage();
    expect(offer(vi.fn())).toBe(false);
    window.dispatchEvent(new window.Event('appinstalled'));
    await activate();
    expect(offer(vi.fn())).toBe(true);
    expect(row.hidden).toBe(true);
    window.close();
});

test('a rejected prompt is consumed once and a fresh offer can be used', async () => {
    const { window, row, offer, button, activate } = await installPage();
    const warn = vi.spyOn(window.console, 'warn').mockImplementation(() => {});
    const prompt = vi.fn().mockRejectedValueOnce(new Error('expired')).mockResolvedValue(undefined);
    await activate();
    offer(prompt);
    button.click();
    button.click();
    await vi.waitFor(() => expect(warn).toHaveBeenCalledOnce());
    expect(prompt).toHaveBeenCalledOnce();
    expect(row.hidden).toBe(true);
    offer(prompt);
    expect(row.hidden).toBe(false);
    button.click();
    expect(prompt).toHaveBeenCalledTimes(2);
    window.close();
});

test('the app manifest names its icons, scope and display', () => {
    const m = JSON.parse(readFileSync(new URL('../public/app.webmanifest', import.meta.url), 'utf8'));
    expect(m).toMatchObject({ id: '/', start_url: '/', scope: '/', display: 'standalone' });
    for (const i of m.icons) expect(() => readFileSync(new URL(`../public${i.src}`, import.meta.url))).not.toThrow();
    expect(m.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
});
