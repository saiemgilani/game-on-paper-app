// 'game-swipe-tabs' (NM-0238): the phone game page's swipe between tabs (components/game/GameSwipeTabs.astro), taken
// from the Intake Register's swipe (ClaudeCowork notes/2026-12-07-swipe-tabs-experiment.md, rules 2-6). The gesture
// rules are pure functions and the DOM wiring is one function, so both are tested without a browser.

/** Movement (px) before the gesture picks an axis. */
export const SWIPE_LOCK_PX = 10;
/** How much the content follows the finger while dragging: physical, without promising the next tab is there. */
export const SWIPE_DAMPING = 0.55;

/**
 * The axis a gesture locks to once it has moved SWIPE_LOCK_PX: 'x' only when clearly sideways (|dx| > 1.3·|dy|), so
 * a slightly diagonal scroll never changes tabs; null while it has not moved far enough to tell.
 */
export function swipeAxis(dx: number, dy: number): 'x' | 'y' | null {
    if (Math.hypot(dx, dy) < SWIPE_LOCK_PX) return null;
    return Math.abs(dx) > 1.3 * Math.abs(dy) ? 'x' : 'y';
}

/**
 * The tab step a sideways gesture commits to when the finger lifts: +1 (the next tab, a swipe to the left), -1 (the
 * previous one) or 0 (snap back). It commits past 70 px, or past 35 px when the finger moved faster than 0.45 px/ms
 * (a flick).
 */
export function swipeStep(dx: number, ms: number): -1 | 0 | 1 {
    const dist = Math.abs(dx);
    const flick = dist > 35 && dist / Math.max(ms, 1) > 0.45;
    if (dist <= 70 && !flick) return 0;
    return dx < 0 ? 1 : -1;
}

/** [swipe surface, the strip buttons a swipe steps through], inside one 'game-phone-layout' block */
const SURFACES = [['#team-stats', '[data-gp-tab]'], ['#player-stats', '[data-gp-team]']] as const;
const SLIDE = ['gp-swipe-in-next', 'gp-swipe-in-prev', 'gp-swipe-back'];

/**
 * A gesture that starts inside something that scrolls sideways itself (a wide table, a chart) or a form control is
 * that element's, never a swipe.
 */
function ownsGesture(from: EventTarget | null, surface: Element): boolean {
    const view = surface.ownerDocument.defaultView!;
    for (let el = from instanceof view.Element ? from : null; el && el !== surface; el = el.parentElement) {
        if (el.matches('input, select, textarea, [contenteditable]')) return true;
        const ox = view.getComputedStyle(el).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth) return true;
    }
    return false;
}

/**
 * Wire the swipe onto one 'game-phone-layout' block (`[data-gp-phone]`). A committed swipe clicks the strip's next or
 * previous button, so the block's own handler (GamePhoneBlock.astro) does the switching; this adds the gesture only.
 * `phone` is the block's phone-width query: at wider widths, or pinch-zoomed in, nothing is tracked.
 */
export function bindSwipeTabs(root: HTMLElement, phone: Pick<MediaQueryList, 'matches'>): void {
    const view = root.ownerDocument.defaultView!;
    const zoomed = () => (view.visualViewport?.scale ?? 1) > 1.05;
    // pinch-zoomed in, `touch-action: pan-y` would also block panning the zoomed page sideways (CSS gives it back)
    const syncZoom = () => root.classList.toggle('gp-swipe-zoomed', zoomed());
    view.visualViewport?.addEventListener('resize', syncZoom);
    syncZoom();

    for (const [selector, buttons] of SURFACES) {
        const surface = root.querySelector<HTMLElement>(selector);
        if (!surface) continue;
        // what moves with the finger: the strip's siblings (the tables, the team sections), never the sticky strip; an
        // island's <astro-island> is display:contents and takes no transform, so its children move instead
        const movable = (els: Element[]): HTMLElement[] => els.flatMap((c) => !(c instanceof view.HTMLElement) ? []
            : view.getComputedStyle(c).display === 'contents' ? movable([...c.children]) : [c]);
        const content = () => {
            const strip = surface.querySelector('.gp-tabs, .gp-teams');
            return strip?.parentElement ? movable([...strip.parentElement.children].filter((c) => c !== strip)) : [];
        };
        // every inline transform and slide class goes; `cls` then lands on the content showing (a hidden table never
        // fires animationend, so it would keep the class and replay it when a tap shows it later)
        const shift = (px: number | null, cls?: string) => {
            for (const c of content()) {
                c.classList.remove(...SLIDE);
                c.style.transform = px === null ? '' : `translateX(${px}px)`;
                if (cls && c.getClientRects().length > 0) c.classList.add(cls);
            }
        };
        let x0 = 0, y0 = 0, t0 = 0, dx = 0, axis: 'x' | 'y' | null = null, tracking = false;
        // a gesture that stops being a one-finger swipe (a second finger, a cancel) snaps back
        const stop = () => {
            if (tracking && axis === 'x') shift(null, 'gp-swipe-back');
            tracking = false;
        };
        surface.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return stop();
            tracking = phone.matches && !zoomed() && !ownsGesture(e.target, surface);
            if (!tracking) return;
            x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = e.timeStamp; dx = 0; axis = null;
        }, { passive: true });
        surface.addEventListener('touchmove', (e) => {
            if (!tracking) return;
            if (e.touches.length !== 1) return stop();
            dx = e.touches[0].clientX - x0;
            axis ??= swipeAxis(dx, e.touches[0].clientY - y0);
            if (axis === 'y') tracking = false; // a scroll: give up until the finger lifts
            else if (axis === 'x') shift(dx * SWIPE_DAMPING);
        }, { passive: true });
        surface.addEventListener('touchend', (e) => {
            if (!tracking || axis !== 'x') return void (tracking = false);
            const step = swipeStep(dx, e.timeStamp - t0);
            const strip = [...root.querySelectorAll<HTMLElement>(buttons)];
            const at = strip.findIndex((b) => b.classList.contains('active'));
            const next = step && at >= 0 ? strip[at + step] : undefined;
            if (!next) return stop(); // under the threshold, or already the first / last
            tracking = false;
            next.click(); // shows the new content first, so the slide-in lands on it
            shift(null, step > 0 ? 'gp-swipe-in-next' : 'gp-swipe-in-prev');
        });
        surface.addEventListener('touchcancel', stop);
        surface.addEventListener('animationend', (e) => (e.target as HTMLElement).classList.remove(...SLIDE));
    }
}
