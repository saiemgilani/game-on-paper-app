/**
 * 'bball-broadcast-delay', and football's 'game-broadcast-delay' (ACC-2026-0495): the reader's choice to run a live game page
 * some seconds behind, so it doesn't give away a play their broadcast hasn't shown. The choice is localStorage only, so a page's HTML is the same for every
 * viewer. Two parts: HOLD_SCRIPT covers the page for that long as it loads (what it was rendered with may be ahead of the
 * TV), and `heldSwaps` keeps each refetched render that long before it is swapped in
 * (basketball's Latest strip, or football's whole page: utils/liveRefresh.ts).
 */
import { selectElement } from '../utils/selectElement';

export const DELAY_KEY = 'gop:broadcast-delay';
export const DELAY_CHOICES = [15, 30, 45, 60, 90, 120];
export const HOLD_ID = 'broadcast-hold';
const HOLD_ATTR = 'data-broadcast-hold';
const SEEN_KEY = 'gop:broadcast-seen';

/** A game ends on the feed before it does on a delayed TV, so a page opened this soon after tip-off is held too. */
export const RECENT_TIP_MS = 5 * 3600_000;

export const mayHold = (live: boolean, tip: string, now: number): boolean => live || (now >= Date.parse(tip) && now < Date.parse(tip) + RECENT_TIP_MS);

/** The chosen delay in seconds; 0 when there is none, it isn't one of the choices, or storage is off. */
export function readDelay(getStore: () => Pick<Storage, 'getItem'>): number {
    try {
        const n = Number(getStore().getItem(DELAY_KEY));
        return DELAY_CHOICES.includes(n) ? n : 0;
    } catch { return 0; }
}

/** Everything after the cover is hidden but keeps its width, so a chart that measures itself while held draws right. */
export const HOLD_CSS = `[${HOLD_ATTR}] #${HOLD_ID}~*{visibility:hidden!important;height:0!important;min-height:0!important;margin:0!important;padding-top:0!important;padding-bottom:0!important;border:0!important;overflow:hidden!important}`;

/**
 * Runs in place, right after the cover and before the score below it is parsed, and stands alone: it also lifts the cover, so a page
 * whose module scripts fail to load is never left hidden. The cover's `data-title` names no score; the page's own title is put back, and a #link is followed again, since the held page had no height to scroll.
 */
export const HOLD_SCRIPT = `(function(){var c=document.getElementById('${HOLD_ID}'),s=0;try{s=Number(localStorage.getItem('${DELAY_KEY}'));if(sessionStorage.getItem('${SEEN_KEY}')===location.pathname){sessionStorage.removeItem('${SEEN_KEY}');return}}catch(e){}
if(!c||${JSON.stringify(DELAY_CHOICES)}.indexOf(s)<0||!(c.hasAttribute('data-live')||Date.now()<Number(c.getAttribute('data-until'))))return;
var h=document.documentElement,n=c.querySelector('[data-left]'),t=document.title,end=Date.now()+s*1000,i;
function show(){clearInterval(i);if(!h.hasAttribute('${HOLD_ATTR}'))return;h.removeAttribute('${HOLD_ATTR}');c.hidden=true;document.title=t;var a=location.hash&&document.getElementById(location.hash.slice(1));if(a)a.scrollIntoView()}
function tick(){var left=Math.ceil((end-Date.now())/1000);if(left>0&&left<=s)n.textContent=left;else show()}
h.setAttribute('${HOLD_ATTR}','');document.title=c.getAttribute('data-title');c.hidden=false;tick();i=setInterval(tick,250);
c.querySelector('button').addEventListener('click',show)})()`;

/** A page that waited out its final and now reloads into it: HOLD_SCRIPT lets that one load through, once. */
export function skipNextHold(getStore: () => Pick<Storage, 'setItem'>, path: string): void {
    try { getStore().setItem(SEEN_KEY, path); } catch { /* storage off: the page waits once more */ }
}

/**
 * Holds each arrival for the delay chosen at the time it is due, then hands over the newest one that is old enough (a later
 * page has every play an earlier one had). `check` runs on a new choice: a shorter delay lets go of what it no longer covers.
 */
export function heldSwaps<T>(delay: () => number, apply: (item: T) => void): { add: (item: T) => void; check: () => void; cancel: () => void } {
    let held: { at: number; item: T }[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
        clearTimeout(timer);
        const ms = delay() * 1000;
        const due = held.filter((h) => Date.now() - h.at >= ms);
        held = held.filter((h) => !due.includes(h));
        if (due.length > 0) apply(due[due.length - 1].item);
        if (held.length > 0) timer = setTimeout(check, Math.max(0, held[0].at + ms - Date.now()));
    };
    const cancel = () => { clearTimeout(timer); held = []; };
    return { add: (item) => { held.push({ at: Date.now(), item }); check(); }, check, cancel };
}

// A score push and a full render must observe the same choice, including
// changes made in another tab. Re-read storage to avoid replaying stale events.
export function watchDelay(picker: HTMLSelectElement, getStore: () => Pick<Storage, 'getItem'>, changed: (seconds: number) => void) {
    const view = picker.ownerDocument.defaultView;
    const sync = (event: StorageEvent) => {
        if (event.key !== DELAY_KEY && event.key !== null) return;
        let seconds: number;
        try {
            const store = getStore();
            if (event.storageArea && event.storageArea !== store) return;
            seconds = Number(store.getItem(DELAY_KEY));
        } catch { return; } // do not release held scores when storage is unavailable
        if (seconds !== 0 && !DELAY_CHOICES.includes(seconds)) return;
        if (![...picker.options].some(option => option.value === String(seconds))) return;
        picker.value = String(seconds);
        changed(seconds);
    };
    view?.addEventListener('storage', sync);
    return () => view?.removeEventListener('storage', sync);
}

/** The Latest panel's picker: shows the saved choice, saves a new one and calls `changed`. Answers a reader of the current choice. */
export function initDelayPicker(doc: Document, getStore: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, changed: () => void): () => number {
    const picker = selectElement(doc, '[data-broadcast-delay] select');
    if (!picker) return () => 0;
    let delay = readDelay(getStore);
    picker.value = String(delay);
    watchDelay(picker, getStore, seconds => { delay = seconds; changed(); });
    picker.addEventListener('change', () => {
        const value = Number(picker.value);
        if (value !== 0 && !DELAY_CHOICES.includes(value)) { picker.value = String(delay); return; }
        delay = value;
        // storage off: the choice holds for this page only
        try { if (delay) getStore().setItem(DELAY_KEY, String(delay)); else getStore().removeItem(DELAY_KEY); } catch { /* as above */ }
        changed();
    });
    picker.closest<HTMLElement>('[data-broadcast-delay]')!.hidden = false;
    return () => delay;
}
