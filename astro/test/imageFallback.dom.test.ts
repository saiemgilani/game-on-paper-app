// @vitest-environment jsdom
// ACC-2026-0153 ('image-fallback'): the Footer's inline script, run in a DOM exactly as the page runs it
// (imageFallbackScript(INSTALL)). A failed ESPN logo or headshot gets the grey art once; a failed art stops there (no loop);
// other images are left alone. Synthetic <img>s: the events are dispatched by hand, nothing loads.
import { beforeAll, describe, expect, test } from 'vitest';
import { canvasFallback, FALLBACK_SRC, imageFallbackScript } from '../src/utils/imageFallback';
import { retryLightLogoOnce } from '../src/utils/league';
import INSTALL from '../src/utils/imageFallback.inline.js?raw';

const LOGO = 'https://a.espncdn.com/combiner/i?img=/i/teamlogos/ncaa/500/333.png&h=80&w=80';
const SHOT = 'https://a.espncdn.com/i/headshots/college-football/players/full/4433970.png';
const abs = (p: string) => new URL(p, location.href).href;

/** an <img> in the page; `loaded` is its state when the script runs (for the sweep): not yet, failed, or loaded */
const img = (src: string, attrs: Record<string, string> = {}, loaded: 'pending' | 'failed' | 'ok' = 'pending') => {
    const el = document.createElement('img');
    for (const [k, v] of Object.entries({ width: '28', height: '28', alt: '', ...attrs })) el.setAttribute(k, v);
    el.setAttribute('src', src);
    Object.defineProperty(el, 'complete', { value: loaded !== 'pending' });
    Object.defineProperty(el, 'naturalWidth', { value: loaded === 'ok' ? 80 : 0 });
    document.body.append(el);
    return el;
};
/** how many times its src was written */
const srcWrites = (el: HTMLImageElement) => {
    const writes: string[] = [];
    new MutationObserver((rs) => rs.forEach(() => writes.push(el.getAttribute('src')!))).observe(el, { attributeFilter: ['src'] });
    return writes;
};
const fail = (el: Element) => el.dispatchEvent(new Event('error'));
const flush = () => new Promise((r) => setTimeout(r, 0));

let early: HTMLImageElement, earlyOk: HTMLImageElement, earlyGeneric: HTMLImageElement;
beforeAll(() => {
    expect(canvasFallback('team')).toBeNull(); // before the script runs, canvas code keeps today's behaviour
    early = img(LOGO, {}, 'failed');
    earlyOk = img(LOGO, {}, 'ok');
    earlyGeneric = img('https://a.espncdn.com/combiner/i?img=/i/headshots/nophoto.png&w=150&scale=crop', {}, 'ok');
    new Function(imageFallbackScript(INSTALL))();
});

describe('the swap', () => {
    test('a failed team logo gets the shield once, keeping its box and alt', () => {
        const el = img(LOGO, { alt: 'Texas A&M', class: 'team-logo-333' });
        fail(el);
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
        expect(el.getAttribute('data-fallback-shown')).toBe('team');
        expect([el.getAttribute('width'), el.getAttribute('height'), el.alt, el.className]).toEqual(['28', '28', 'Texas A&M', 'team-logo-333']);
        expect(el.style.getPropertyValue('content')).toBe('normal'); // DarkModeLogos' content: url() no longer wins
    });

    test('a failed headshot gets the silhouette; data-fallback beats the URL', () => {
        const shot = img(SHOT);
        fail(shot);
        expect(shot.getAttribute('src')).toBe(FALLBACK_SRC.player);
        const hinted = img('https://cdn.example.com/x.png', { 'data-fallback': 'player' });
        fail(hinted);
        expect(hinted.getAttribute('src')).toBe(FALLBACK_SRC.player);
    });

    test('the art failing too does not loop: one write, then nothing', async () => {
        const el = img(LOGO);
        const writes = srcWrites(el);
        fail(el);
        await flush();
        expect(writes).toEqual([FALLBACK_SRC.team]);
        for (let i = 0; i < 5; i++) fail(el); // the shield's own load fails, again and again
        await flush();
        expect(writes).toEqual([FALLBACK_SRC.team]);
    });

    test('an image that is neither a logo nor a headshot is left alone', async () => {
        const el = img('/assets/img/favicon.svg');
        const writes = srcWrites(el);
        fail(el);
        await flush();
        expect(writes).toEqual([]);
        expect(el.hasAttribute('data-fallback-shown')).toBe(false);
    });

    test('a srcset and a <picture>\'s sources no longer win over the art', () => {
        const pic = document.createElement('picture');
        pic.innerHTML = `<source media="(prefers-color-scheme: dark)" srcset="${LOGO.replace('/500/', '/500-dark/')}">`;
        document.body.append(pic);
        const el = img(LOGO, { srcset: `${LOGO} 2x` });
        pic.append(el);
        fail(el);
        expect(el.hasAttribute('srcset')).toBe(false);
        expect(pic.querySelector('source')).toBeNull();
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
    });

    test('ESPN\'s generic art that loads is swapped too; a real logo that loads is not', () => {
        const generic = img('https://a.espncdn.com/i/teamlogos/default-team-logo-500.png');
        generic.dispatchEvent(new Event('load'));
        expect(generic.getAttribute('src')).toBe(FALLBACK_SRC.team);
        const real = img(LOGO);
        real.dispatchEvent(new Event('load'));
        expect(real.getAttribute('src')).toBe(LOGO);
    });

    test('the sweep: an image that failed before the script ran is swapped; a loaded one is not', () => {
        expect(early.getAttribute('src')).toBe(FALLBACK_SRC.team);
        expect(earlyOk.getAttribute('src')).toBe(LOGO);
        expect(earlyGeneric.getAttribute('src')).toBe(FALLBACK_SRC.player);
    });
});

describe('canvas logos (the win probability chart, the sprite atlas)', () => {
    test('canvasFallback names the art once the script ran', () => {
        expect(document.documentElement.hasAttribute('data-image-fallback')).toBe(true);
        expect(canvasFallback('team')).toBe(FALLBACK_SRC.team);
        expect(canvasFallback('player')).toBe(FALLBACK_SRC.player);
    });

    test('a dark logo that fails tries the light one, then the shield, then stops', () => {
        let value = 'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/333.png';
        const writes: string[] = [];
        const el = { get src() { return value; }, set src(v: string) { writes.push(v); value = abs(v); } };
        const light = 'https://a.espncdn.com/i/teamlogos/ncaa/500/333.png';
        for (let i = 0; i < 4; i++) retryLightLogoOnce(el, light, location.href);
        expect(writes).toEqual([light, FALLBACK_SRC.team]);
    });
});
