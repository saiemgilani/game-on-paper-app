import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { transformSync } from 'esbuild';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { FLAGS } from '../src/utils/features';

// 'game-phone-layout' (#540 review, follow-up 4): on phones, Team Stats as tabs, one sticky span bar and an away/home
// player toggle (components/game/GamePhoneLayout.astro). The contract:
// - off, nothing of it renders: no wrapper, bar, tabs, toggle, script, `data-ptab` or island prop;
// - on, everything it adds is phone-only, and the page with those additions taken out is the flag-off page byte for
//   byte, so from 768px up (where they are display:none or unstyled) the page is today's.
// Real processed games (fixtures/README.md): two with quarter/half spans (cfb 401752696, nfl 401873094) and two
// from before the processor sent them (cfb 401729745, nfl 401772944), where there is no bar to render.
const CASES = {
    cfb: { league: 'cfb', id: 401752696, file: 'game-401752696.json.gz' },
    nfl: { league: 'nfl', id: 401873094, file: 'game-401873094-nfl.json.gz' },
    'cfb-nospans': { league: 'cfb', id: 401729745, file: 'game-401729745.json.gz' },
    'nfl-nospans': { league: 'nfl', id: 401772944, file: 'game-401772944-nfl.json.gz' },
} as const;
type Case = keyof typeof CASES;
const payload = Object.fromEntries(Object.values(CASES).map((c) => [c.id, gunzipSync(readFileSync(new URL(`./fixtures/${c.file}`, import.meta.url))).toString()]));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const hit = Object.values(CASES).find((c) => String(url).includes(`/${c.league}/${c.id}/process`));
        if (!hit) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(payload[hit.id], { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
}));

let container: AstroContainer;
const games: Record<string, any> = {};
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    for (const [k, c] of Object.entries(CASES)) games[k] = await retrieveProcessedGame(c.id, 30, c.league === 'nfl' ? 'nfl' : undefined);
});

async function render(k: Case, on: boolean, flags: Record<string, boolean> = {}) {
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const { league, id } = CASES[k];
    const prefix = league === 'nfl' ? '/nfl' : '';
    const html = await container.renderToString(Page, {
        props: { id, game: structuredClone(games[k]) },
        request: new Request(`https://gameonpaper.com${prefix}/game/${id}`),
        // the Print button's styles ('print-export') name this layout's classes, on or off
        locals: { league, flagOverrides: { 'print-export': false, 'game-phone-layout': on, ...flags } } as any,
    });
    // an island's uid is random per render
    return html.replace(/ uid="[^"]*"/g, ' uid=""');
}

const PHONE_SCRIPT = /<script type="module" src="[^"]*\/GamePhoneBlock\.astro\?[^"]*"><\/script>/;
const PHONE_PROP = ',&quot;phoneTabs&quot;:[0,true]';

/**
 * The flag-on page with everything the flag adds taken out, by source offsets (so the rest is untouched bytes): the
 * wrapper's tags (its children stay), the head style, layout marker, noscript and bar, the tab strip, the team toggle, every `data-ptab`
 * attribute, the island's `phoneTabs` prop and the block's script.
 */
function withoutPhone(html: string): string {
    const dom = new JSDOM(html, { includeNodeLocations: true });
    const doc = dom.window.document;
    const cuts: [number, number][] = [];
    const whole = (el: Element) => { const l = dom.nodeLocation(el)!; cuts.push([l.startOffset, l.endOffset]); };
    const styles = doc.head.querySelectorAll('style[data-gp-styles]');
    expect(styles).toHaveLength(1);
    whole(styles[0]);
    const wrappers = [...doc.querySelectorAll('[data-gp-phone]')];
    expect(wrappers).toHaveLength(1);
    const wrap = wrappers[0];
    const cutAttribute = (el: Element, name: string) => {
        // jsdom returns a generic node location, but parse5 also supplies attribute ranges for elements.
        const loc = dom.nodeLocation(el)!;
        const attr = (loc as typeof loc & { attrs: Record<string, typeof loc> }).attrs[name];
        cuts.push([attr.startOffset - 1, attr.endOffset]); // with the space before it
    };
    cutAttribute(wrap.parentElement!, 'data-gp-layout');
    const wl = dom.nodeLocation(wrap) as any;
    cuts.push([wl.startTag.startOffset, wl.startTag.endOffset], [wl.endTag.startOffset, wl.endTag.endOffset]);
    for (const el of wrap.querySelectorAll(':scope > noscript, :scope > .gp-bar')) whole(el);
    for (const el of doc.querySelectorAll('.gp-tabs, .gp-teams, [data-gp-explain]')) whole(el);
    // the fourth-down explainer's id, which the toggle names
    for (const el of doc.querySelectorAll('caption#decision-summary-explainer')) {
        cutAttribute(el, 'id');
    }
    for (const el of doc.querySelectorAll('[data-ptab]')) cutAttribute(el, 'data-ptab');
    // each cut also takes the indentation and line break the component's tag sat on, as Astro left them
    let out = html;
    for (const [s, e] of cuts.sort((a, b) => b[0] - a[0])) {
        let start = s, end = e;
        const lineStart = out.lastIndexOf('\n', start - 1) + 1;
        if (/^[ \t]*$/.test(out.slice(lineStart, start)) && out[end] === '\n') { start = lineStart; end += 1; }
        out = out.slice(0, start) + out.slice(end);
    }
    expect(out.split(PHONE_PROP)).toHaveLength(2);
    expect(out).toMatch(PHONE_SCRIPT);
    return out.replace(PHONE_PROP, '').replace(PHONE_SCRIPT, '');
}

// Parse the actual phone breakpoint so a CSS comment or a different media query cannot satisfy the checks.
function phoneRules(style: HTMLStyleElement) {
    const { CSSMediaRule } = style.ownerDocument.defaultView!;
    const phone = [...style.sheet!.cssRules].find((rule): rule is CSSMediaRule =>
        rule instanceof CSSMediaRule && rule.media.mediaText === '(max-width: 767.98px)');
    return [...phone!.cssRules].map(rule => rule.cssText);
}

describe('game-phone-layout', () => {
    test('is on', () => {
        expect(FLAGS['game-phone-layout']).toBe('on');
    });

    for (const league of Object.keys(CASES) as Case[]) {
        const spans = !league.endsWith('nospans');
        test(`[${league}] off: nothing of it renders`, async () => {
            const off = await render(league, false);
            for (const needle of ['data-gp-styles', 'data-gp-layout', 'data-gp-phone', 'gp-phone', 'gp-bar', 'gp-tabs', 'gp-teams', 'data-gp-tab', 'data-gp-team', 'data-ptab', 'phoneTabs', 'id="gp-span"', 'GamePhoneBlock', 'data-gp-explain', 'decision-summary-explainer']) {
                expect(off, needle).not.toContain(needle);
            }
        });

        test(`[${league}] on: the page minus its phone-only additions is the flag-off page, byte for byte`, async () => {
            const [on, off] = await Promise.all([render(league, true), render(league, false)]);
            expect(on).not.toBe(off);
            expect(withoutPhone(on)).toBe(off);
        });

        test(`[${league}] on, player-quarter-filter off: the same, and the bar still drives Team Stats`, async () => {
            const flags = { 'player-quarter-filter': false };
            const [on, off] = await Promise.all([render(league, true, flags), render(league, false, flags)]);
            expect(withoutPhone(on)).toBe(off);
            expect(on.includes('id="gp-span"')).toBe(spans);
            expect(on).not.toContain('data-player-span=');
        });

        test(`[${league}] on: every addition is phone-only and the server state is the script's start`, async () => {
            const html = await render(league, true);
            const doc = new JSDOM(html).window.document;
            const wrap = doc.querySelector('[data-gp-phone]')!;
            // Box Score tab, away team, full game: what the script assumes, so nothing moves when it runs
            expect(wrap.getAttribute('data-tab')).toBe('box');
            expect(wrap.getAttribute('data-team')).toBe('away');
            // the wrapper holds Team Stats, the decision summary and the player sections, in today's order
            const rows = [...wrap.querySelectorAll(':scope > .row')].map((r) => r.id || r.querySelector('[id$="-panel"]')?.id);
            expect(rows.filter((id) => id !== 'fourth-down-panel' && id !== 'decision-summary-panel')).toEqual(['team-stats-panel', 'player-stats']);
            // the visible additions are all hidden from md up
            for (const el of wrap.querySelectorAll('.gp-bar, .gp-tabs, .gp-teams')) expect(el.classList.contains('d-md-none'), el.className).toBe(true);
            // every style rule is inside a phone-width media query (the noscript one too)
            const css = doc.head.querySelector('style[data-gp-styles]')!.textContent!
                + (wrap.querySelector(':scope > noscript')?.textContent ?? '');
            const outside = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(max-width: 767\.98px\)( and \((prefers-color-scheme: dark|prefers-reduced-motion: no-preference)\))? \{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').replace(/<\/?style>/g, '').trim();
            expect(outside).toBe('');
            // the bar's options are the Team Stats select's, in its order; a game without spans has no bar (and keeps its
            // one-option select, as the page had)
            const opts = (sel: string) => [...doc.querySelectorAll(`${sel} option`)].map((o) => `${o.getAttribute('value')}:${o.textContent}`);
            expect(wrap.classList.contains('gp-has-bar')).toBe(spans);
            if (spans) {
                expect(opts('#gp-span').length).toBeGreaterThan(1);
                expect(opts('#gp-span')).toEqual(opts('#span-stats'));
                expect(doc.querySelector('#gp-span option[selected]')?.getAttribute('value')).toBe('all');
                // and the player windows' lists (player-quarter-filter is on)
                const playerSelects = [...doc.querySelectorAll('[data-player-span-bar] select')];
                expect(playerSelects).toHaveLength(2);
                for (const sel of playerSelects) expect([...sel.querySelectorAll('option')].map((o) => `${o.getAttribute('value')}:${o.textContent}`)).toEqual(opts('#gp-span'));
            } else {
                expect(doc.querySelector('#gp-span')).toBeNull();
            }
            // tabs: Box Score first and pressed; every tab names tables, every tagged table names a tab
            const tabs = [...wrap.querySelectorAll('[data-gp-tab]')];
            expect(tabs.map((b) => b.textContent)).toEqual(['Box Score', 'Advanced', 'Drives', 'Special Teams']);
            // ARIA tabs: one tab stop, the first selected, all naming the Team Stats body they switch
            expect(wrap.querySelector('.gp-tabs [role="tablist"]')).not.toBeNull();
            expect(tabs.map((b) => [b.getAttribute('role'), b.getAttribute('aria-selected'), b.getAttribute('tabindex'), b.getAttribute('aria-controls')]))
                .toEqual(tabs.map((_, i) => ['tab', String(i === 0), i === 0 ? '0' : '-1', 'team-stats']));
            // the server leaves the tabpanel role to the script (phone-only: desktop shows every table)
            expect(doc.querySelector('#team-stats')!.hasAttribute('role')).toBe(false);
            const tagged = new Set([...wrap.querySelectorAll('[data-ptab]')].map((t) => t.getAttribute('data-ptab')));
            expect([...tagged].sort()).toEqual(tabs.map((b) => b.getAttribute('data-gp-tab')).sort());
            // every Team Stats table is in a tab
            const teamStats = doc.querySelector('#team-stats')!;
            const untagged = [...teamStats.querySelectorAll('.table-responsive')].filter((t) => !t.closest('[data-ptab]'));
            expect(untagged.map((t) => t.querySelector('caption, th')?.textContent?.trim())).toEqual([]);
            // the team toggle: away first, pressed, one button per player section
            const teams = [...wrap.querySelectorAll('[data-gp-team]')];
            expect(teams.map((b) => [b.getAttribute('data-gp-team'), b.getAttribute('aria-pressed')])).toEqual([['away', 'true'], ['home', 'false']]);
            expect(wrap.querySelector('#player-stats #away-stats-panel')).not.toBeNull();
            expect(wrap.querySelector('#player-stats #home-stats-panel')).not.toBeNull();
            // ACC-2026-0145: the fourth-down explainer folds behind a phone-only toggle that starts closed and names it
            const explain = wrap.querySelector('[data-gp-explain]');
            if (doc.querySelector('#decision-summary-panel')) {
                expect(explain?.tagName).toBe('BUTTON');
                expect(explain!.classList.contains('d-md-none')).toBe(true);
                expect(explain!.getAttribute('aria-expanded')).toBe('false');
                const caption = doc.getElementById(explain!.getAttribute('aria-controls')!);
                expect(caption?.tagName).toBe('CAPTION');
                // right after the table, which the folding rule reads (table:has(+ toggle) > caption)
                expect(explain!.previousElementSibling).toBe(caption!.parentElement);
                // With scripts disabled the button is hidden, so the caption must undo the closed state.
                const fallback = phoneRules(wrap.querySelector<HTMLStyleElement>(':scope > noscript > style')!);
                expect(fallback).toContain('#decision-summary-explainer { display: table-caption; position: static; width: auto; height: auto; overflow: visible; clip-path: none; white-space: normal; }');
                expect(fallback).toContain('.gp-phone [data-gp-explain] { display: none !important; }');
            }
            expect(html).toMatch(PHONE_SCRIPT);
        });

        test(`[${league}] on: the phone order is CSS only -- EPA chart, Team Stats (Overall box, then Box Score), then Deserved Win %`, async () => {
            const html = await render(league, true);
            const doc = new JSDOM(html).window.document;
            // Only the response prefix through the chart can have arrived when it first paints.
            const screen = doc.head.querySelectorAll<HTMLStyleElement>('style[media="screen"]');
            const rules = [...screen].flatMap(style => [...style.sheet!.cssRules]);
            expect(rules.some(rule => rule instanceof doc.defaultView!.CSSStyleRule
                && rule.selectorText === 'html' && rule.style.getPropertyValue('scrollbar-gutter') === 'stable')).toBe(true);
            const prefix = html.slice(0, html.indexOf('id="ep-section"'));
            // The first column can paint before the EP sibling arrives. An auto
            // margin here shifts WP by half the viewport when the row fills.
            const firstChart = doc.querySelector('#wp-section')!;
            expect(prefix).toContain('id="wp-section"');
            expect(firstChart.classList.contains('col-lg-6')).toBe(true);
            expect(firstChart.className).not.toMatch(/\bm[lsx]?-(?:\w+-)?auto\b/);
            expect(prefix).toContain('<div class="container-fluid" data-gp-layout="true">');
            expect(prefix).not.toContain('data-gp-phone');
            const css = phoneRules(doc.head.querySelector<HTMLStyleElement>('style[data-gp-styles]')!);
            expect(css).toContain('#ep-section { margin-top: 1.5rem; }');
            expect(html.match(/#ep-section\s*\{/g)).toHaveLength(1);
            // the HTML keeps today's order (the byte-for-byte test above); the reorder is these rules, phone-only
            expect(css).toContain('.container-fluid[data-gp-layout] { display: flex; flex-direction: column; }');
            expect(css).toContain('.container-fluid[data-gp-layout] > .row:has(#paper-index-panel, #game-story-panel) { order: 1; }');
            expect(css).toContain('.container-fluid[data-gp-layout] > .gp-phone ~ * { order: 2; }');
            // the Overall box is lifted, so with or without the script it leads ESPN's Box Score copy and the rest
            expect(css).toContain('.gp-phone #team-stats .row > div > [data-ptab="box"]:not(.d-md-none) { order: -1; }');
            // what those rules move is where they expect it: the block is a child of the container the charts are in,
            // Deserved Win % (when shown) a row of that container, and in the Box Score tab the phone Box Score copy
            // shares a column with the Overall (Binion) box
            const block = doc.querySelector('[data-gp-phone]')!;
            const container = block.parentElement!;
            expect(container.matches('.container-fluid[data-gp-layout]')).toBe(true);
            expect(container.querySelector(':scope > .row #ep-section')).not.toBeNull();
            const paper = doc.querySelector('#paper-index-panel');
            if (paper) expect(paper.closest('.container-fluid > .row')?.parentElement).toBe(container);
            const phoneBox = block.querySelector('#team-stats .d-md-none[data-ptab="box"]')!;
            const lifted = [...phoneBox.parentElement!.querySelectorAll(':scope > [data-ptab="box"]:not(.d-md-none)')];
            // a game with quarter windows has the phone's "By period" button above it ('quarter-heat-matrix')
            expect(lifted.map((el) => el.querySelector('[data-period-matrix-open]') !== null)).toEqual(spans ? [true, false] : [false]);
            expect(lifted.at(-1)!.querySelector('a[href*="robert_binion"]')).not.toBeNull();
        });
    }

    // the block's own script, run against the server render (no island: the event it sends is what Team Stats follows)
    const BLOCK_SCRIPT = (() => {
        const src = readFileSync(new URL('../src/components/game/GamePhoneBlock.astro', import.meta.url), 'utf8');
        // the script's one import, inlined: jsdom evals a classic script
        const hold = readFileSync(new URL('../src/utils/holdCollapseScroll.ts', import.meta.url), 'utf8').replace('export function', 'function');
        const script = src.slice(src.lastIndexOf('<script>') + 8, src.lastIndexOf('</script>'))
            .replace("import { holdCollapseScroll } from '../../utils/holdCollapseScroll';", () => hold);
        return transformSync(script, { loader: 'ts' }).code;
    })();
    async function run(k: Case, flags: Record<string, boolean> = {}) {
        const dom = new JSDOM(await render(k, true, flags), { runScripts: 'outside-only', pretendToBeVisual: true });
        const w = dom.window as any;
        const media: { matches: boolean, listeners: (() => void)[] } = { matches: true, listeners: [] };
        w.matchMedia = () => ({ get matches() { return media.matches; }, addEventListener: (_: string, f: () => void) => media.listeners.push(f) });
        w.scrollTo = () => {};
        w.requestAnimationFrame = (f: () => void) => { f(); return 0; };
        const spans: string[] = [];
        w.document.addEventListener('gop:span', (e: any) => spans.push(e.detail));
        w.eval(BLOCK_SCRIPT);
        const doc = w.document as Document;
        return { w, doc, root: doc.querySelector('[data-gp-phone]') as HTMLElement, media, spans };
    }

    test('[cfb] the script: a jump into another tab (4th Downs, under Drives with decision-in-team-stats) switches to it first', async () => {
        const { w, doc, root, media } = await run('cfb', { 'decision-in-team-stats': true });
        const target = doc.getElementById('decision-summary-panel')!;
        expect(target.closest('[data-ptab]')?.getAttribute('data-ptab')).toBe('drives');
        expect(root.dataset.tab).toBe('box');
        // the section picker (NavScroller.astro) on a phone; the block hears it first, in the capture phase
        const picker = doc.createElement('select');
        picker.id = 'game-section-picker';
        picker.innerHTML = '<option value="#decision-summary-panel">4th Downs</option><option value="#team-stats-panel">Team Stats</option>';
        doc.body.appendChild(picker);
        let tabAtScroll = '';
        picker.addEventListener('change', () => { tabAtScroll = root.dataset.tab!; });
        picker.value = '#decision-summary-panel';
        picker.dispatchEvent(new w.Event('change', { bubbles: true }));
        expect(tabAtScroll).toBe('drives');
        // a target outside every tab leaves the tab alone; so does a jump from 768px up, where every table shows
        picker.value = '#team-stats-panel';
        picker.dispatchEvent(new w.Event('change', { bubbles: true }));
        expect(root.dataset.tab).toBe('drives');
        root.querySelector<HTMLElement>('[data-gp-tab="box"]')!.click();
        media.matches = false;
        const link = doc.createElement('a');
        link.href = '#decision-summary-panel';
        doc.body.appendChild(link);
        link.click();
        expect(root.dataset.tab).toBe('box');
        media.matches = true;
        link.click();
        expect(root.dataset.tab).toBe('drives');
    });

    test('[cfb] the script: tabs, team toggle, the bar driving Team Stats and both player windows, and a rotation', async () => {
        const { w, doc, root, media, spans } = await run('cfb');
        const pressed = (sel: string, attr = 'aria-pressed') => [...root.querySelectorAll(sel)].filter((b) => b.getAttribute(attr) === 'true').map((b) => b.textContent);
        const panel = doc.querySelector('#team-stats')!;
        // at phone width the Team Stats body is the tabpanel, labelled by the selected tab
        expect([panel.getAttribute('role'), panel.getAttribute('aria-labelledby')]).toEqual(['tabpanel', 'gp-tab-box']);
        // every tab has its hiding rule, so a typo in a key or a selector shows here
        const css = doc.head.querySelector('style[data-gp-styles]')!.textContent!;
        for (const b of root.querySelectorAll<HTMLElement>('[data-gp-tab]')) {
            const k = b.dataset.gpTab;
            expect(css).toContain(`.gp-phone[data-tab="${k}"] [data-ptab]:not([data-ptab="${k}"])`);
        }
        root.querySelector<HTMLElement>('[data-gp-tab="advanced"]')!.click();
        expect(root.dataset.tab).toBe('advanced');
        expect(pressed('[data-gp-tab]', 'aria-selected')).toEqual(['Advanced']);
        expect([...root.querySelectorAll('[data-gp-tab]')].map((b) => b.getAttribute('tabindex'))).toEqual(['-1', '0', '-1', '-1']);
        expect(panel.getAttribute('aria-labelledby')).toBe('gp-tab-advanced');
        // arrow keys move along the tabs (wrapping), Home / End to the ends, and focus follows
        const key = (k: string) => root.querySelector('.gp-tabs')!.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true }));
        key('ArrowRight');
        expect(root.dataset.tab).toBe('drives');
        expect(doc.activeElement?.getAttribute('data-gp-tab')).toBe('drives');
        key('End');
        expect(root.dataset.tab).toBe('st');
        key('ArrowRight');
        expect(root.dataset.tab).toBe('box');
        key('ArrowLeft');
        expect(root.dataset.tab).toBe('st');
        key('Home');
        expect(root.dataset.tab).toBe('box');
        root.querySelector<HTMLElement>('[data-gp-tab="st"]')!.click();
        expect(root.dataset.tab).toBe('st');

        // picking the home team shows it and opens its section (one tap)
        expect(doc.querySelector('#home-stats-panel')!.classList.contains('show')).toBe(false);
        root.querySelector<HTMLElement>('[data-gp-team="home"]')!.click();
        expect(root.dataset.team).toBe('home');
        expect(pressed('[data-gp-team]')).toHaveLength(1);
        expect(doc.querySelector('#home-stats-panel')!.classList.contains('show')).toBe(true);

        // the bar: Team Stats gets the event (and window.gopSpan for an island not hydrated yet), both teams' windows flip
        const bar = doc.querySelector('#gp-span') as unknown as HTMLSelectElement;
        const span = [...bar.options].map((o) => o.value).find((v) => v !== 'all')!;
        bar.value = span;
        bar.dispatchEvent(new w.Event('change', { bubbles: true }));
        expect(spans).toEqual([span]);
        expect(w.gopSpan).toBe(span);
        const shown = () => [...doc.querySelectorAll<HTMLElement>('[data-player-span]')].filter((x) => !x.hidden).map((x) => x.dataset.playerSpan);
        expect(shown()).toEqual([span, span]);
        expect([...doc.querySelectorAll('[data-player-span-bar] select')].map((s) => (s as unknown as HTMLSelectElement).value)).toEqual([span, span]);

        // from 768px up the page's own selects rule; back at phone width the bar takes Team Stats' span for everything
        media.matches = false;
        for (const f of media.listeners) f();
        expect(spans).toHaveLength(1);
        expect(panel.hasAttribute('role')).toBe(false);
        const teamStats = doc.querySelector('#span-stats') as unknown as HTMLSelectElement;
        const other = [...teamStats.options].map((o) => o.value).find((v) => v !== 'all' && v !== span)!;
        teamStats.value = other;
        media.matches = true;
        for (const f of media.listeners) f();
        expect(bar.value).toBe(other);
        expect(panel.getAttribute('role')).toBe('tabpanel');
        expect(spans.at(-1)).toBe(other);
        expect(shown()).toEqual([other, other]);
    });

    test('[cfb] the script: the fourth-down explainer opens and folds', async () => {
        const { root } = await run('cfb');
        const btn = root.querySelector<HTMLElement>('[data-gp-explain]')!;
        btn.click();
        expect(btn.getAttribute('aria-expanded')).toBe('true');
        btn.click();
        expect(btn.getAttribute('aria-expanded')).toBe('false');
    });

    test('[cfb] the script: the section nav hides reading down, comes back on a scroll up, on focus, and off a phone', async () => {
        const { w, doc, root, media } = await run('cfb');
        const html = doc.documentElement;
        const nav = doc.querySelector<HTMLElement>('.game-nav-sticky')!;
        let y = 0;
        Object.defineProperty(w, 'scrollY', { get: () => y, configurable: true });
        const scrollTo = (to: number) => { y = to; w.dispatchEvent(new w.Event('scroll')); };
        // jsdom lays nothing out: the header ends 100px down the page (and the nav is 0 tall), so the nav stays until 100
        (nav.previousElementSibling as HTMLElement).getBoundingClientRect = () => ({ bottom: 100 - y } as DOMRect);
        // a page that scrolls to 3000
        Object.defineProperty(html, 'scrollHeight', { get: () => 3000 + w.innerHeight, configurable: true });
        scrollTo(0);
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
        scrollTo(90);
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
        scrollTo(400);
        expect(html.classList.contains('gp-nav-hidden')).toBe(true);
        // the strips under it take the top of the screen
        expect(root.style.getPropertyValue('--gp-nav-h')).toBe('0px');
        // any scroll up shows it, even a small one
        scrollTo(398);
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
        scrollTo(404); // a downward step inside the dead band: no change
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
        scrollTo(900);
        expect(html.classList.contains('gp-nav-hidden')).toBe(true);
        // keyboard focus in the nav brings it back and keeps it while scrolling down
        const control = nav.querySelector<HTMLElement>('select, a[href]')!;
        w.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Tab' }));
        control.focus();
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
        scrollTo(1200);
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
        // a tap (pointer) after that is not keyboard focus, even though focus is still in the nav: it hides again
        w.dispatchEvent(new w.Event('pointerdown'));
        scrollTo(1500);
        expect(html.classList.contains('gp-nav-hidden')).toBe(true);
        // an overscroll bounce past the end (iOS) is not a scroll up
        scrollTo(3100);
        scrollTo(3000);
        expect(html.classList.contains('gp-nav-hidden')).toBe(true);
        // a tab switch with the strip stuck jumps back up to the section's top: that jump is not a reader's scroll up, so
        // the nav stays away and the strips stay at the top instead of re-sticking lower over the new tab's first rows
        // The instant jump changes scrollY before dispatching its scroll event. Chromium can round the target down.
        w.scrollTo = (o: ScrollToOptions) => { y = Math.round(o.top!); };
        (root.querySelector('.gp-tabs')!.parentElement as HTMLElement).getBoundingClientRect = () => ({ top: -499.6875 } as DOMRect);
        root.querySelector<HTMLElement>('[data-gp-tab="drives"]')!.click();
        expect(y).toBe(2500);
        w.dispatchEvent(new w.Event('scroll'));
        expect(html.classList.contains('gp-nav-hidden')).toBe(true);
        // leaving phone width shows it, and scrolling there never hides it
        media.matches = false;
        for (const f of media.listeners) f();
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
        scrollTo(2500);
        expect(html.classList.contains('gp-nav-hidden')).toBe(false);
    });

    test('the nav hides by transform, and every animation is under no-preference for reduced motion', () => {
        const src = readFileSync(new URL('../src/components/game/GamePhoneStyles.astro', import.meta.url), 'utf8');
        expect(src).toContain('html.gp-nav-hidden .game-nav-sticky { transform: translateY(-100%); }');
        // each @media block's query and body, by brace depth
        const css = src.replace(/\/\*[\s\S]*?\*\//g, '');
        const blocks = [...css.matchAll(/@media ([^{]*)\{/g)].map((m) => {
            let depth = 1, i = m.index! + m[0].length;
            for (; depth > 0; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
            return [m[1].trim(), css.slice(m.index! + m[0].length, i)];
        });
        expect(css.split('transition:').length - 1).toBe(blocks.filter(([, b]) => b.includes('transition:')).reduce((n, [, b]) => n + b.split('transition:').length - 1, 0));
        const transitions = blocks.filter(([, b]) => b.includes('transition:')).map(([q]) => q);
        expect(transitions).toEqual(['(max-width: 767.98px) and (prefers-reduced-motion: no-preference)']);
    });
});
