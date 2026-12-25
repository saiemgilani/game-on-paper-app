import { JSDOM } from 'jsdom';
import { describe, expect, test } from 'vitest';
import { holdCollapseScroll } from '../src/utils/holdCollapseScroll';

// Opening a team's section on the phone game page: scroll anchoring is off while the section moves, and back after.
const setup = (matches = true) => {
    const { window } = new JSDOM('<div id="root"><div id="home"></div><div id="away"></div></div><div id="other"></div>');
    const frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb) => frames.push(cb);
    const { document } = window;
    holdCollapseScroll(document.getElementById('root')!, { matches });
    return {
        // <html> and <body> together: Chrome can ignore the one without the other
        anchor: () => {
            const [html, body] = [document.documentElement, document.body].map((el) => (el.style as any).overflowAnchor ?? '');
            expect(body).toBe(html);
            return html;
        },
        fire: (id: string, type: string) => document.getElementById(id)!
            .dispatchEvent(new window.Event(`${type}.bs.collapse`, { bubbles: true, cancelable: true })),
        frame: () => { for (const cb of frames.splice(0)) cb(0); },
        document,
    };
};

describe('holdCollapseScroll', () => {
    test.each([['show', 'shown'], ['hide', 'hidden']])('off from %s, back two frames after %s', (start, end) => {
        const p = setup();
        expect(p.anchor()).toBe('');
        p.fire('home', start);
        expect(p.anchor()).toBe('none');
        p.fire('home', end);
        p.frame();
        expect(p.anchor()).toBe('none'); // the final height is not painted yet
        p.frame();
        expect(p.anchor()).toBe('');
    });

    test('two sections moving at once: back only when both are done', () => {
        const p = setup();
        p.fire('home', 'show');
        p.fire('away', 'hide');
        p.fire('away', 'hidden');
        p.frame(); p.frame();
        expect(p.anchor()).toBe('none');
        p.fire('home', 'shown');
        p.frame(); p.frame();
        expect(p.anchor()).toBe('');
    });

    test('a section reopened before the frames pass stays held', () => {
        const p = setup();
        p.fire('home', 'show');
        p.fire('home', 'shown');
        p.fire('home', 'hide');
        p.frame(); p.frame();
        expect(p.anchor()).toBe('none');
    });

    test('nothing at desktop width, outside the block, or for a collapse another handler stopped', () => {
        const wide = setup(false);
        wide.fire('home', 'show');
        expect(wide.anchor()).toBe('');
        const p = setup();
        p.fire('other', 'show');
        expect(p.anchor()).toBe('');
        const home = p.document.getElementById('home')!;
        home.addEventListener('show.bs.collapse', (e) => e.preventDefault());
        p.fire('home', 'show');
        expect(p.anchor()).toBe('');
    });
});
