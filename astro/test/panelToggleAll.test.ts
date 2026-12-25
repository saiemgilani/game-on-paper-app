import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import PanelToggleAll from '../src/components/PanelToggleAll.astro';
import GenericPanel from '../src/layouts/panel/GenericPanel.astro';
import { allPanelsOpen, setAllPanels } from '../src/utils/togglePanels';

// 'panel-toggle-all' (ACC-2026-0109): one button for every panel, on the real panel markup
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });
const page = async (shown: Record<string, boolean>) => {
    const panels = await Promise.all(Object.entries(shown).map(([id, show]) => container.renderToString(GenericPanel, { props: { id, title: id, show }, slots: { 'panel-body': `<p>${id}</p>` } })));
    // the header menu and an expandable table row use Bootstrap's collapse too
    const menu = '<button data-bs-toggle="collapse" href="#menu" aria-expanded="false"></button><div id="menu" class="collapse"></div>';
    const row = '<table><tr data-bs-toggle="collapse" href="#row1" aria-expanded="false"></tr><tr id="row1" class="collapse"></tr></table>';
    const dom = new JSDOM(`<body>${menu}${panels.join('')}${row}</body>`);
    return dom.window.document;
};
const open = (doc: Document) => [...doc.querySelectorAll('.collapse.show')].map((e) => e.id);
const expanded = (doc: Document) => [...doc.querySelectorAll('.toggle-link')].map((e) => e.getAttribute('aria-expanded'));

describe('setAllPanels', () => {
    test('opens and closes every panel and its aria-expanded, and nothing else', async () => {
        const doc = await page({ latest: true, 'big-plays': false, drives: false });
        expect(allPanelsOpen(doc)).toBe(false);
        setAllPanels(doc, true);
        expect(open(doc)).toEqual(['latest', 'big-plays', 'drives']);
        expect(expanded(doc)).toEqual(['true', 'true', 'true']);
        expect(allPanelsOpen(doc)).toBe(true);
        setAllPanels(doc, false);
        expect(open(doc)).toEqual([]);
        expect(expanded(doc)).toEqual(['false', 'false', 'false']);
        for (const el of doc.querySelectorAll('button, tr[href]')) expect(el.getAttribute('aria-expanded')).toBe('false');
    });
    test('a page with no panel has nothing to open', () => {
        expect(allPanelsOpen(new JSDOM('<body><p>hi</p></body>').window.document)).toBeNull();
    });
    // Bootstrap swaps the body's classes itself when a slide ends, whatever they were set to on the way
    const slide = (doc: Document, id: string, to: 'shown' | 'hidden') => {
        const body = doc.getElementById(id)!;
        body.classList.remove('collapse', 'show');
        body.classList.add('collapsing');
        return () => {
            body.classList.remove('collapsing');
            body.classList.add('collapse', ...(to === 'shown' ? ['show'] : []));
            body.dispatchEvent(new (doc.defaultView as any).Event(`${to}.bs.collapse`, { bubbles: true }));
        };
    };
    test('a panel still sliding open when all are closed ends closed, and its own link works after', async () => {
        const doc = await page({ a: true, b: false });
        const end = slide(doc, 'b', 'shown');
        setAllPanels(doc, false);
        // a table row inside the panel finishing its own slide is not the panel's end
        const inside = doc.createElement('div');
        doc.getElementById('b')!.append(inside as any);
        inside.dispatchEvent(new (doc.defaultView as any).Event('shown.bs.collapse', { bubbles: true }));
        end();
        expect(open(doc)).toEqual([]);
        slide(doc, 'b', 'shown')();
        expect(open(doc)).toEqual(['b']);
    });
    test('two presses during one slide: the last one stands', async () => {
        const doc = await page({ a: true, b: true });
        const end = slide(doc, 'b', 'hidden');
        setAllPanels(doc, false);
        setAllPanels(doc, true);
        end();
        expect(open(doc)).toEqual(['a', 'b']);
    });
    // each panel is 40px of heading, plus 500px of body when open
    const laidOut = async (scrolled: number) => {
        const doc = await page({ a: true, b: true, c: true });
        const groups = [...doc.querySelectorAll<HTMLElement>('.panel-group')];
        const height = (g: Element) => 40 + (g.querySelector('.collapse')!.classList.contains('show') ? 500 : 0);
        for (const [i, g] of groups.entries()) {
            g.getBoundingClientRect = () => {
                const top = groups.slice(0, i).reduce((s, x) => s + height(x), 0) - scrolled;
                return { top, bottom: top + height(g) } as DOMRect;
            };
        }
        const scrollBy = vi.fn();
        (doc.defaultView as any).scrollBy = scrollBy;
        return { doc, scrollBy };
    };
    test('closing from the middle of a panel leaves its heading just under the nav', async () => {
        const { doc, scrollBy } = await laidOut(700); // inside b, whose heading is 160px above the screen
        setAllPanels(doc, false, 60);
        expect(scrollBy).toHaveBeenCalledWith({ top: 40 - 700 - 60, behavior: 'instant' });
    });
    test('opening keeps the panel on screen where it was, and the top of the page does not move', async () => {
        const { doc, scrollBy } = await laidOut(0);
        setAllPanels(doc, false, 60);
        setAllPanels(doc, true, 60);
        // a is the reading panel until it closes to 40px, all under the 60px nav: then b, which 500px of a pushes down
        expect(scrollBy.mock.calls.map(([o]) => o.top)).toEqual([-60, 500]);
    });
    test('the panel to hold is the topmost on screen, whatever the HTML order, and never a hidden one', async () => {
        const { doc, scrollBy } = await laidOut(0);
        const [a, b, c] = doc.querySelectorAll<HTMLElement>('.panel-group');
        const at = (el: HTMLElement, top: number, bottom: number, after: number) => {
            const boxes = [{ top, bottom }, { top: after, bottom: after + 40 }];
            el.getBoundingClientRect = () => (boxes.length > 1 ? boxes.shift() : boxes[0]) as DOMRect;
        };
        at(a, 900, 1400, 450);
        at(b, 100, 600, 80);
        at(c, 0, 0, 0);
        setAllPanels(doc, false, 60);
        expect(scrollBy).toHaveBeenCalledWith({ top: -20, behavior: 'instant' });
    });
});

describe('the button', () => {
    test('says what it will do before the script runs', async () => {
        const label = async (props: { allOpen?: boolean }) => new JSDOM(await container.renderToString(PanelToggleAll, { props })).window.document.querySelector('button')!;
        expect((await label({})).textContent).toBe('Open all');
        expect((await label({ allOpen: true })).textContent).toBe('Close all');
        expect((await label({ allOpen: true })).getAttribute('aria-label')).toBe('Close all panels');
    });
    test('the pages render it only with the flag on', () => {
        for (const f of ['components/game/GamePage.astro', 'components/nba/game/NbaGamePage.astro', 'components/routes/SeasonTeamRoute.astro']) {
            const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
            expect(src.match(/<PanelToggleAll/g)).toHaveLength(1);
            expect(src).toMatch(/isFeatureEnabled\('panel-toggle-all', Astro\.locals\) && [\s(]*(<div[^>]*>)?<PanelToggleAll/);
        }
    });
});
