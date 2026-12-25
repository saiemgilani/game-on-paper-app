/**
 * Keep the page where it is while a Bootstrap collapse inside `root` opens or folds at phone width.
 *
 * Browsers with scroll anchoring (Chrome, Android's included) pick something on screen and scroll to keep it still. On
 * the phone game page that something is the content under the player sections, so opening a team's section carried the
 * reader to its end: 3,600 px down on a college game, 6,100 px on an NFL one. Anchoring is off from the collapse's
 * start to its end only, so it still covers content that loads above the reader the rest of the time.
 */
export function holdCollapseScroll(root: HTMLElement, phone: Pick<MediaQueryList, 'matches'>): void {
    const { documentElement, body, defaultView } = root.ownerDocument;
    // on <html> alone Chrome can keep the anchor it already chose (seen on an NFL final), so <body> is set as well
    const anchoring = (value: '' | 'none') => { for (const el of [documentElement, body]) el.style.overflowAnchor = value; };
    const moving = new Set<EventTarget | null>();
    const start = (e: Event) => {
        if (!phone.matches || e.defaultPrevented) return;
        moving.add(e.target);
        anchoring('none');
    };
    // Bootstrap fires the end event before the browser lays out the panel's final height, which on a slow phone is most of
    // it: anchoring comes back two frames later, once that height is painted
    const frame = (then: () => void) => defaultView!.requestAnimationFrame(then);
    const end = (e: Event) => {
        if (!moving.delete(e.target)) return;
        frame(() => frame(() => {
            if (moving.size === 0) anchoring('');
        }));
    };
    for (const type of ['show.bs.collapse', 'hide.bs.collapse']) root.addEventListener(type, start);
    for (const type of ['shown.bs.collapse', 'hidden.bs.collapse']) root.addEventListener(type, end);
}
