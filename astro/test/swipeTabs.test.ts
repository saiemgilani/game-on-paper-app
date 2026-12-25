import { JSDOM } from 'jsdom';
import { describe, expect, test } from 'vitest';
import { bindSwipeTabs, swipeAxis, swipeStep } from '../src/utils/swipeTabs';

// 'game-swipe-tabs' (NM-0238): the gesture rules and the wiring in utils/swipeTabs.ts. The render contract (gating,
// byte-for-byte flag-off page) is in gameSwipeTabs.render.test.ts.

describe('gesture rules', () => {
    test('the axis locks only after 10 px, and only clearly sideways is x', () => {
        expect(swipeAxis(6, 6)).toBeNull();
        expect(swipeAxis(20, 0)).toBe('x');
        expect(swipeAxis(-20, 10)).toBe('x');
        // a slightly diagonal scroll (|dx| <= 1.3|dy|) stays a scroll
        expect(swipeAxis(13, 10)).toBe('y');
        expect(swipeAxis(0, 30)).toBe('y');
    });

    test('commits past 70 px, or a flick past 35 px; left is next', () => {
        expect(swipeStep(-71, 1000)).toBe(1);
        expect(swipeStep(71, 1000)).toBe(-1);
        expect(swipeStep(-70, 1000)).toBe(0);
        // 40 px in 50 ms (0.8 px/ms) is a flick; in 200 ms (0.2 px/ms) it is not
        expect(swipeStep(-40, 50)).toBe(1);
        expect(swipeStep(-40, 200)).toBe(0);
        // too short to count however fast
        expect(swipeStep(30, 1)).toBe(0);
        expect(swipeStep(0, 0)).toBe(0);
    });
});

// The phone block's shape (GamePhoneBlock.astro / GamePhoneTabs.astro / GamePhoneTeams.astro / GenericPanel.astro), with
// a stand-in for the block's click handler: a click makes that button the active one.
function setup(phone = true) {
    const dom = new JSDOM(`<div data-gp-phone data-tab="box" data-team="away">
        <div id="team-stats"><div class="panel-body">
            <div class="gp-tabs">${['box', 'advanced', 'drives', 'st'].map((k, i) => `<button data-gp-tab="${k}"${i ? '' : ' class="active"'}></button>`).join('')}</div>
            <astro-island style="display: contents"><div id="tables"><p id="cell">Box</p></div></astro-island>
            <div id="wide" style="overflow-x: auto"><div id="wide-cell">wide</div></div>
            <input id="field">
        </div></div>
        <div id="player-stats">
            <div class="gp-teams"><button data-gp-team="away" class="active"></button><button data-gp-team="home"></button></div>
            <div id="away-col"><p id="away-cell">Away</p></div><div id="home-col"></div>
        </div>
    </div>`);
    const doc = dom.window.document;
    const root = doc.querySelector<HTMLElement>('[data-gp-phone]')!;
    root.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement).closest('button')!;
        for (const b of btn.parentElement!.children) b.classList.toggle('active', b === btn);
        if (btn.dataset.gpTab) root.dataset.tab = btn.dataset.gpTab;
        if (btn.dataset.gpTeam) root.dataset.team = btn.dataset.gpTeam;
    });
    // the wide block scrolls sideways (JSDOM lays nothing out)
    const wide = doc.getElementById('wide')!;
    Object.defineProperty(wide, 'scrollWidth', { value: 600 });
    Object.defineProperty(wide, 'clientWidth', { value: 340 });
    bindSwipeTabs(root, { matches: phone });

    let clock = 0;
    const fire = (id: string, type: string, points: [number, number][], ms = 16) => {
        clock += ms;
        const ev = new dom.window.Event(type, { bubbles: true });
        const touches = points.map(([clientX, clientY]) => ({ clientX, clientY }));
        Object.defineProperty(ev, 'touches', { value: type === 'touchend' || type === 'touchcancel' ? [] : touches });
        Object.defineProperty(ev, 'timeStamp', { value: clock });
        doc.getElementById(id)!.dispatchEvent(ev);
    };
    /** one finger from x=200 to 200+dx at a constant y, in 10 moves of 16 ms */
    const swipe = (id: string, dx: number, end: 'touchend' | 'touchcancel' = 'touchend') => {
        fire(id, 'touchstart', [[200, 300]]);
        for (let i = 1; i <= 10; i++) fire(id, 'touchmove', [[200 + (dx * i) / 10, 300]]);
        fire(id, end, []);
    };
    const moved = () => doc.getElementById('tables')!.style.transform;
    return { root, doc, fire, swipe, moved };
}

describe('bindSwipeTabs', () => {
    test('a swipe left steps to the next tab, a swipe right back; the drag is cleared after', () => {
        const { root, swipe, moved } = setup();
        swipe('cell', -160);
        expect(root.dataset.tab).toBe('advanced');
        swipe('cell', -160);
        expect(root.dataset.tab).toBe('drives');
        swipe('cell', 160);
        expect(root.dataset.tab).toBe('advanced');
        expect(moved()).toBe('');
    });

    test('the content inside a display:contents island follows the finger, never the strip', () => {
        const { doc, fire, moved } = setup();
        fire('cell', 'touchstart', [[200, 300]]);
        fire('cell', 'touchmove', [[150, 300]]);
        expect(moved()).toBe('translateX(-27.5px)'); // 50 px of finger, damped by 0.55
        expect((doc.querySelector('.gp-tabs') as HTMLElement).style.transform).toBe('');
    });

    test('no step past either end, and a short drag snaps back', () => {
        const { root, swipe, moved } = setup();
        swipe('cell', 160);
        expect(root.dataset.tab).toBe('box');
        expect(moved()).toBe('');
        for (let i = 0; i < 5; i++) swipe('cell', -160);
        expect(root.dataset.tab).toBe('st');
        swipe('cell', -160);
        expect(root.dataset.tab).toBe('st');
        swipe('cell', -40); // 40 px over 176 ms: neither far nor fast enough
        expect(root.dataset.tab).toBe('st');
    });

    test('a swipe on the player sections switches team', () => {
        const { root, swipe } = setup();
        swipe('away-cell', -160);
        expect(root.dataset.team).toBe('home');
        expect(root.dataset.tab).toBe('box');
    });

    test('a vertical scroll, a wide table, a form control, a cancel or desktop width never steps', () => {
        const { root, swipe, fire, moved } = setup();
        fire('cell', 'touchstart', [[200, 300]]);
        for (let i = 1; i <= 10; i++) fire('cell', 'touchmove', [[200 - 8 * i, 300 + 20 * i]]);
        fire('cell', 'touchend', []);
        expect(root.dataset.tab).toBe('box');
        swipe('wide-cell', -160);
        swipe('field', -160);
        expect(root.dataset.tab).toBe('box');
        swipe('cell', -160, 'touchcancel');
        expect(root.dataset.tab).toBe('box');
        expect(moved()).toBe('');
        const desktop = setup(false);
        desktop.swipe('cell', -160);
        expect(desktop.root.dataset.tab).toBe('box');
    });

    test('a second finger mid-drag (a pinch) snaps the content back and ends the swipe', () => {
        const { root, fire, moved } = setup();
        fire('cell', 'touchstart', [[200, 300]]);
        fire('cell', 'touchmove', [[120, 300]]);
        expect(moved()).not.toBe('');
        fire('cell', 'touchstart', [[120, 300], [250, 320]]);
        expect(moved()).toBe('');
        fire('cell', 'touchmove', [[40, 300]]);
        fire('cell', 'touchend', []);
        expect(root.dataset.tab).toBe('box');
        expect(moved()).toBe('');
    });
});
