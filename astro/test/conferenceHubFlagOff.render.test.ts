/**
 * TFD-4: with 'cfb-conference-hub' off (overridden off, since the flag is public), what the flag touches renders byte
 * for byte what it did before the flag existed. The snapshots under __snapshots__/conference-hub-flag-off/ were cut by
 * THIS file run on the conference ladder's tree before the hub (PR #563's head 37c86444c), and this tree must reproduce
 * them exactly: both football headers, the sitemap (as its sha256 and length) and the conference ladder with its own
 * flag on (no row of hub links while the hub is off). Only the random astro-island uid and the checkout's path are
 * normalized. A later, intentional change to one of these refreshes them with `vitest -u`. Refreshed since:
 * conferences.html (the ladder page, its flag on) by #576, the minimum-size rule's caption sentences; the headers and
 * the sitemap, what a public viewer sees, are still the originals.
 */
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF, withFootballDec22Preview } from './helpers/footballOff';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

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
const digest = (s: string) => `${createHash('sha256').update(s).digest('hex')} ${s.length}\n`;

// 'cfb-conference-ladder' and 'cfb-conference-hub' are public, so the public render turns them off by override (the
// snapshots predate both). The sitemap reads FLAGS (no per-request override), so its render sets both back to 'preview'.
const CONFERENCES_OFF = { 'cfb-conference-ladder': false, 'cfb-conference-hub': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF };
async function withConferenceFlagsPreview<T>(fn: () => Promise<T>): Promise<T> {
    const { FLAGS } = await import('../src/utils/features');
    // 'cfb-deserved-wins' (on) adds its board to the sitemap, so it goes back to 'preview' here too
    const was = [FLAGS['cfb-conference-ladder'], FLAGS['cfb-conference-hub'], FLAGS['cfb-deserved-wins']];
    FLAGS['cfb-conference-ladder'] = 'preview';
    FLAGS['cfb-conference-hub'] = 'preview';
    FLAGS['cfb-deserved-wins'] = 'preview';
    try { return await fn(); } finally { [FLAGS['cfb-conference-ladder'], FLAGS['cfb-conference-hub'], FLAGS['cfb-deserved-wins']] = was; }
}

describe('flag off: what it touches is unchanged', () => {
    for (const league of ['cfb', 'nfl']) {
        test(`${league} header`, async () => {
            const { default: Header } = await import('../src/components/Header.astro');
            const html = await container.renderToString(Header, {
                request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/teams`),
                locals: { league, flagOverrides: CONFERENCES_OFF } as any,
            });
            await expect(normalize(html)).toMatchFileSnapshot(`./__snapshots__/conference-hub-flag-off/${league}-header.html`);
        }, 30_000);
    }

    test('/sitemap.xml', async () => {
        const { GET } = await import('../src/pages/sitemap.xml');
        const body = await withFootballDec22Preview(() => withConferenceFlagsPreview(async () => (await (GET as any)({ request: new Request('https://gameonpaper.com/sitemap.xml') })).text()));
        await expect(digest(body)).toMatchFileSnapshot('./__snapshots__/conference-hub-flag-off/sitemap.sha256');
    }, 30_000);

    test('/conferences, the ladder on and the hub off', async () => {
        const { conferenceSeasons } = await import('../src/utils/conferenceLadder');
        const { default: Page } = await import('../src/components/conferences/ConferenceLadderPage.astro');
        const stats = conferenceSeasons(loadGzJson('cfb-conference-ladder.json.gz').data);
        const html = await container.renderToString(Page, {
            props: { stats, stamp: null },
            request: new Request('https://gameonpaper.com/conferences'),
            // 'cfb-conference-hub' is public, so it is turned off by override here (no row of hub links)
            locals: { league: 'cfb', flagOverrides: { 'cfb-conference-ladder': true, 'cfb-conference-hub': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF } } as any,
        });
        await expect(normalize(html)).toMatchFileSnapshot('./__snapshots__/conference-hub-flag-off/conferences.html');
    }, 30_000);
});
