import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';

import Header from '../src/components/Header.astro';
import ProNav from '../src/components/pro/ProNav.astro';
import { PLUS_HINT_KEY } from '../src/utils/myTeams';
import { PLUS_HINT_CLEAR, PLUS_HINT_SET, PLUS_LOGO_SRC, PLUS_LOGO_SWAP, plusHintSync } from '../src/utils/plusLogo';

// 'plus-gold-logo' (utils/plusLogo.ts): the gold GP+ shield as the Header logo for a browser signed into Plus.
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
// the NBA Cup entry depends on the month: off, so the render does not depend on the day
const header = (locals: Record<string, unknown>, flags: Record<string, boolean> = {}) =>
    container.renderToString(Header, { locals: { league: 'cfb', ...locals, flagOverrides: { 'bball-nba-cup': false, ...flags } } as any });
const logo = (html: string) => html.match(/<a [^>]*class="fs-4 blog-header-logo[^"]*"[^>]*>(.*?)<\/a>/s)![1];
const ON = { 'plus-gold-logo': true, 'gop-plus': true };
const PLUS_VIEWER = { email: 'reader@example.com', tier: 'plus', expires: '2099-01-01T00:00:00.000Z' };

describe('the Header logo', () => {
    test('flag off: the blue shield alone, as today, even for a Plus viewer or a preview viewer', async () => {
        for (const locals of [{}, { plus: PLUS_VIEWER }]) {
            const html = await header(locals, { 'plus-gold-logo': false });
            expect(logo(html)).toBe('<img src="/assets/img/favicon.svg" height="25px" class="align-self-center me-2">Game on Paper');
            expect(html).not.toContain('favicon-plus');
            expect(html).not.toContain(PLUS_HINT_KEY);
        }
        // the public render (no preview, no overrides) is the flag-off one
        expect(logo(await header({}))).toBe(logo(await header({}, { 'plus-gold-logo': false })));
    });

    test("flag on with 'gop-plus' off: a Plus viewer's page is everyone's, logo included", async () => {
        const flags = { 'plus-gold-logo': true, 'gop-plus': false };
        expect(await header({ plus: PLUS_VIEWER, preview: true }, flags)).toBe(await header({ preview: true }, flags));
        expect(logo(await header({ plus: PLUS_VIEWER }, flags))).toBe(logo(await header({}, { 'plus-gold-logo': false })));
    });

    test('flag on, a render that may be cached: the blue shield, then the script that swaps it from the hint', async () => {
        const inner = logo(await header({}, ON));
        expect(inner).toBe(`<img src="/assets/img/favicon.svg" height="25px" class="align-self-center me-2" data-flag="plus-gold-logo">Game on Paper<script>${PLUS_LOGO_SWAP}</script>`);
        // never the img's closing quote then a script tag, which test/agentDemo.render.test.ts reads as an echoed injection
        expect(inner).not.toContain('"><script>');
    });

    test("flag on, a Plus viewer's own render: the gold shield, and the hint kept", async () => {
        const inner = logo(await header({ plus: PLUS_VIEWER }, ON));
        expect(inner).toBe(`<img src="${PLUS_LOGO_SRC}" height="25px" class="align-self-center me-2" data-flag="plus-gold-logo">Game on Paper<script>${PLUS_HINT_SET}</script>`);
    });

    test('a Pro viewer counts (every Pro tier includes Plus), as on /pro and a Pro game page', async () => {
        expect(logo(await header({ pro: { ...PLUS_VIEWER, tier: 'pro' } }, ON))).toBe(logo(await header({ plus: PLUS_VIEWER }, ON)));
    });

    test('a preview viewer (the cookie, every preview flag on) gets it with no overrides, so the preview link shows it', async () => {
        const html = await container.renderToString(Header, { locals: { league: 'cfb', preview: true, plus: PLUS_VIEWER, flagOverrides: { 'bball-nba-cup': false } } as any });
        expect(logo(html)).toContain(`src="${PLUS_LOGO_SRC}"`);
    });
});

describe('the inline scripts', () => {
    const store = (hint: string | null, broken = false) => {
        const data = new Map<string, string>(hint === null ? [] : [[PLUS_HINT_KEY, hint]]);
        const guard = () => { if (broken) throw new Error('storage off'); };
        return {
            data,
            getItem: (k: string) => { guard(); return data.get(k) ?? null; },
            setItem: (k: string, v: string) => { guard(); data.set(k, v); },
            removeItem: (k: string) => { guard(); data.delete(k); },
        };
    };
    const swap = (localStorage: ReturnType<typeof store>) => {
        const img = { src: '/assets/img/favicon.svg' };
        new Function('localStorage', 'document', PLUS_LOGO_SWAP)(localStorage, { currentScript: { previousElementSibling: img } });
        // (in the page the link text sits between them, and previousElementSibling skips text)
        return img.src;
    };

    test('the swap turns the shield gold only for the hint', () => {
        expect(swap(store('1'))).toBe(PLUS_LOGO_SRC);
        expect(swap(store(null))).toBe('/assets/img/favicon.svg');
        expect(swap(store('0'))).toBe('/assets/img/favicon.svg');
        expect(swap(store('1', true))).toBe('/assets/img/favicon.svg'); // storage off: no error, the blue shield
    });

    test('set and clear write the hint the swap and the scoreboard read, and never throw', () => {
        const s = store(null);
        new Function('localStorage', PLUS_HINT_SET)(s);
        expect(s.data.get(PLUS_HINT_KEY)).toBe('1');
        new Function('localStorage', PLUS_HINT_CLEAR)(s);
        expect(s.data.has(PLUS_HINT_KEY)).toBe(false);
        for (const code of [PLUS_HINT_SET, PLUS_HINT_CLEAR]) expect(() => new Function('localStorage', code)(store(null, true))).not.toThrow();
    });
});

describe('sign-out drops the hint', () => {
    const pro = { email: 'reader@example.com', tier: 'pro', expires: '2099-01-01T00:00:00.000Z', addons: [] };
    const nav = (flags: Record<string, boolean>) => container.renderToString(ProNav, { locals: { pro, flagOverrides: { pro: true, ...flags } } as any });

    test('the Pro nav form clears it with the flag on, and is unchanged with it off', async () => {
        expect(await nav(ON)).toContain(`action="/pro/logout" class="ms-auto mb-0 d-flex align-items-center gap-2" onsubmit="${PLUS_HINT_CLEAR}">`);
        const off = await nav({ 'plus-gold-logo': false });
        expect(off).toContain('action="/pro/logout" class="ms-auto mb-0 d-flex align-items-center gap-2">');
        expect(off).not.toContain('onsubmit');
    });
});

describe('the pages that know the entitlement keep the hint', () => {
    // /account and /plus read KV and a session, so their wiring is checked in the source; the scripts themselves are above
    const src = (p: string) => readFileSync(new URL(`../src/pages/${p}`, import.meta.url), 'utf8');
    test('/account sets or drops it from the plan and fixes the shield; its sign-out form drops it', () => {
        expect(src('account.astro')).toContain('{goldLogo && <script is:inline set:html={plusHintSync(hasPlus(ent))}></script>}');
        expect(src('account.astro')).toContain('action="/pro/logout" class="ms-auto mb-0 d-flex align-items-center gap-2" onsubmit={goldLogo ? PLUS_HINT_CLEAR : undefined}>');
    });
    test("/plus's sign-out form drops it", () => {
        expect(src('plus/index.astro')).toContain('action="/pro/logout" class="ms-auto mb-0 d-flex align-items-center gap-2" onsubmit={plusGoldLogo(Astro.locals) ? PLUS_HINT_CLEAR : undefined}>');
    });
    test('plusHintSync writes the hint and points the shield at the plan', () => {
        for (const has of [true, false]) {
            const s = { data: new Map<string, string>(has ? [] : [[PLUS_HINT_KEY, '1']]), setItem(k: string, v: string) { this.data.set(k, v); }, removeItem(k: string) { this.data.delete(k); } };
            const img = { src: has ? '/assets/img/favicon.svg' : PLUS_LOGO_SRC };
            new Function('localStorage', 'document', plusHintSync(has))(s, { querySelector: (q: string) => (q === 'img[data-flag="plus-gold-logo"]' ? img : null) });
            expect(s.data.get(PLUS_HINT_KEY) ?? null).toBe(has ? '1' : null);
            expect(img.src).toBe(has ? PLUS_LOGO_SRC : '/assets/img/favicon.svg');
        }
    });
});

describe('the gold shield file', () => {
    const svg = readFileSync(new URL('../public/assets/img/favicon-plus.svg', import.meta.url), 'latin1');
    test('is as light as the blue one (headerLogoWeight.test.ts)', () => {
        expect(svg.length).toBeLessThan(32 * 1024);
    });
    test('is the blue shield widened for the "+" coin, drawn from an image at least 3x its 25px height', () => {
        expect(svg).toMatch(/^<svg [^>]*width="824" height="878" viewBox="0 0 824 878">/);
        const png = Buffer.from(svg.match(/base64,([A-Za-z0-9+/=]+)"/)![1], 'base64');
        expect(png.subarray(1, 4).toString()).toBe('PNG');
        const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
        expect(h).toBeGreaterThanOrEqual(25 * 3);
        expect(Math.abs(w / h - 824 / 878)).toBeLessThan(0.01);
    });
});
