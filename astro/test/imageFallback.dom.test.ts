// @vitest-environment jsdom
// ACC-2026-0153 ('image-fallback'): the Footer's inline script, run in a DOM exactly as the page runs it
// (imageFallbackScript(INSTALL)). A failed ESPN logo or headshot gets the grey art once; a failed art stops there (no loop);
// other images are left alone. Synthetic <img>s: the events are dispatched by hand, nothing loads.
import { JSDOM } from 'jsdom';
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
    document.body.appendChild(el);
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
        // DarkModeLogos' content: url() no longer wins, even its !important SPECIAL_IMAGES rules
        expect([el.style.getPropertyValue('content'), el.style.getPropertyPriority('content')]).toEqual(['normal', 'important']);
    });

    test('a failed headshot gets the silhouette; data-fallback beats the URL', () => {
        const shot = img(SHOT);
        fail(shot);
        expect(shot.getAttribute('src')).toBe(FALLBACK_SRC.player);
        const hinted = img('https://cdn.example.com/x.png', { 'data-fallback': 'player' });
        fail(hinted);
        expect(hinted.getAttribute('src')).toBe(FALLBACK_SRC.player);
    });

    test('a site-hosted WNBA logo that fails gets the shield', () => {
        const el = img('/assets/img/wnba/uta.png');
        fail(el);
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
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

    test('an island that re-uses the <img> for another team: the swap is undone when its src loads, and can happen again', () => {
        const el = img(LOGO);
        fail(el);
        el.setAttribute('src', LOGO.replace('/333.png', '/99.png'));
        el.dispatchEvent(new Event('load'));
        expect([el.hasAttribute('data-fallback-shown'), el.style.getPropertyValue('content')]).toEqual([false, '']);
        fail(el);
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
    });

    test('an image that is neither a logo nor a headshot is left alone', async () => {
        const el = img('/assets/img/favicon.svg');
        const writes = srcWrites(el);
        fail(el);
        await flush();
        expect(writes).toEqual([]);
        expect(el.hasAttribute('data-fallback-shown')).toBe(false);
    });

    test('a board retries a failed dark source with its light logo before the team shield', () => {
        const pic = document.createElement('picture');
        const light = '/assets/img/gt-old-gold.png';
        const dark = '/assets/img/gt-old-gold-dark.png';
        pic.innerHTML = `<source media="screen and (prefers-color-scheme: dark)" srcset="${dark}">`;
        document.body.appendChild(pic);
        const el = img(light, { 'data-fallback': 'team' });
        pic.appendChild(el);
        Object.defineProperty(el, 'currentSrc', { get: () => pic.querySelector('source') ? dark : el.src });
        fail(el);
        expect(pic.querySelector('source')).toBeNull();
        expect(el.getAttribute('src')).toBe(light);
        expect(el.hasAttribute('data-fallback-shown')).toBe(false);
        fail(el);
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
    });

    test('a srcset and a <picture>\'s sources no longer win over the art', () => {
        const pic = document.createElement('picture');
        pic.innerHTML = `<source media="(prefers-color-scheme: dark)" srcset="${LOGO.replace('/500/', '/500-dark/')}">`;
        document.body.appendChild(pic);
        const el = img(LOGO, { srcset: `${LOGO} 2x` });
        pic.appendChild(el);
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

describe("a logo painted by DarkModeLogos' content: url()", () => {
    // its 404 fires no event on the <img>; the script loads each such URL and drops the content if it fails. In light
    // mode only a SPECIAL_IMAGES logo (team-logo-61 here) is painted that way; in dark mode every logo is.
    const run = (startDark: boolean) => {
        let dark = startDark;
        let onChange: ((e: { matches: boolean }) => void) | undefined;
        const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', url: 'https://gameonpaper.com/' });
        const w = dom.window as any;
        const mk = (id: string) => {
            const el = w.document.createElement('img');
            el.setAttribute('src', `https://a.espncdn.com/i/teamlogos/ncaa/500/${id}.png`);
            el.className = `team-logo-${id}`;
            w.document.body.appendChild(el);
            return el;
        };
        const [missing, fine, special, other] = [mk('333'), mk('99'), mk('61'), w.document.createElement('img')];
        other.setAttribute('src', '/assets/img/favicon.svg');
        w.document.body.appendChild(other);
        const probed: string[] = [];
        w.matchMedia = (q: string) => ({ matches: dark && q.includes('dark'), addEventListener: (_: string, f: typeof onChange) => { onChange = f; } });
        w.getComputedStyle = (el: Element) => {
            const id = /team-logo-(\d+)/.exec(el.className)?.[1];
            if (id === '61') return { content: 'url("/assets/img/ennui-uga.png")' };
            return { content: id && dark ? `url("https://a.espncdn.com/combiner/i?img=/i/teamlogos/ncaa/500-dark/${id}.png&h=120&w=120")` : 'normal' };
        };
        // 333 and 444's dark logos are missing, 555's and the special logo load, the rest never answer
        w.Image = class {
            onerror: (() => void) | null = null;
            onload: (() => void) | null = null;
            set src(v: string) {
                probed.push(v);
                if (/\/(333|444)\.png/.test(v)) queueMicrotask(() => this.onerror?.());
                else if (/ennui|\/555\.png/.test(v)) queueMicrotask(() => this.onload?.());
            }
        };
        w.eval(imageFallbackScript(INSTALL));
        const toDark = () => { dark = true; onChange?.({ matches: true }); };
        const toLight = () => { dark = false; onChange?.({ matches: false }); };
        return { missing, fine, special, probed, toDark, toLight, mk, w };
    };

    test('dark: only the logos are probed; the missing dark one falls back to its light src, the rest keep theirs', async () => {
        const { missing, fine, probed } = run(true);
        expect(probed).toHaveLength(3);
        await flush();
        expect([missing.style.getPropertyValue('content'), missing.style.getPropertyPriority('content')]).toEqual(['normal', 'important']);
        expect(missing.getAttribute('src')).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500/333.png');
        expect(fine.style.getPropertyValue('content')).toBe('');
    });

    test('light: only the special logo is probed', () => {
        expect(run(false).probed).toEqual(['/assets/img/ennui-uga.png']);
    });

    test('a logo an island adds later is probed when it loads, once', async () => {
        const { probed, mk, w } = run(true);
        const late = mk('444');
        late.dispatchEvent(new w.Event('load'));
        late.dispatchEvent(new w.Event('load'));
        expect(probed).toHaveLength(4); // one per URL, however many images or loads share it
        await flush();
        expect(late.style.getPropertyPriority('content')).toBe('important');
    });

    test("a logo whose src fails while its content: url() loads keeps that content; one whose content fails too gets the art", async () => {
        const { missing, special, w } = run(true);
        special.dispatchEvent(new w.Event('error'));
        missing.dispatchEvent(new w.Event('error'));
        await flush();
        expect(special.getAttribute('src')).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500/61.png');
        expect(special.hasAttribute('data-fallback-shown')).toBe(false);
        expect(missing.getAttribute('src')).toBe(FALLBACK_SRC.team);
    });

    test('a failed src hidden by a dark logo that loads gets the art once a switch to light uncovers it', async () => {
        const { toLight, mk, w } = run(true);
        const el = mk('555');
        el.dispatchEvent(new w.Event('error'));
        await flush();
        expect(el.getAttribute('src')).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500/555.png');
        toLight();
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
    });

    test('a failed src whose dark logo is still loading when the viewer switches to light gets the art once it loads', async () => {
        const { toLight, mk, w } = run(true);
        const el = mk('555');
        el.dispatchEvent(new w.Event('error'));
        toLight(); // before the dark logo's check answers: the content: url() it was checking no longer applies
        await flush();
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
    });

    test('a failed src whose dark logo never answers gets the art when a switch to light uncovers it', () => {
        const { toLight, mk, w } = run(true);
        const el = mk('777'); // its dark logo's check never answers
        el.dispatchEvent(new w.Event('error'));
        toLight();
        expect(el.getAttribute('src')).toBe(FALLBACK_SRC.team);
    });

    test('an island that re-uses the <img> while its old check is pending: the late answer does not judge the new team', async () => {
        const { mk, w } = run(true);
        const el = mk('555');
        el.dispatchEvent(new w.Event('error')); // 555's dark logo is checked; it answers on a later microtask
        el.className = 'team-logo-333'; // now another team, whose src loads but whose dark logo is missing
        el.setAttribute('src', 'https://a.espncdn.com/i/teamlogos/ncaa/500/333.png');
        el.dispatchEvent(new w.Event('load'));
        await flush();
        expect(el.getAttribute('src')).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500/333.png');
        expect(el.hasAttribute('data-fallback-shown')).toBe(false);
    });

    test('an island that re-uses a once-failed <img> for a logo that loads: a switch to light leaves it alone', async () => {
        const { toLight, mk, w } = run(true);
        const el = mk('555');
        el.dispatchEvent(new w.Event('error'));
        await flush(); // 555's dark logo loaded: it covers the failed src
        el.className = 'team-logo-99';
        el.setAttribute('src', 'https://a.espncdn.com/i/teamlogos/ncaa/500/99.png');
        el.dispatchEvent(new w.Event('load'));
        toLight();
        expect(el.getAttribute('src')).toBe('https://a.espncdn.com/i/teamlogos/ncaa/500/99.png');
    });

    test('a switch to dark probes the dark logos then; the missing one falls back to its light src', async () => {
        const { missing, fine, probed, toDark } = run(false);
        toDark();
        expect(probed).toHaveLength(3); // the special logo's URL did not change: not probed twice
        await flush();
        expect(missing.style.getPropertyPriority('content')).toBe('important');
        expect(fine.style.getPropertyValue('content')).toBe('');
    });
});
