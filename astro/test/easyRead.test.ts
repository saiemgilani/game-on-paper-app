// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { addMore, hasMoreRight, NOTES } from '../src/utils/easyRead';

const note = (scroll: number, client: number) => {
    document.body.innerHTML = '<p class="text-muted text-small">Long note.</p>';
    const p = document.querySelector('p')!;
    Object.defineProperties(p, { scrollHeight: { value: scroll }, clientHeight: { value: client } });
    return p;
};

test('only a cut note gets More, once, and it opens the note', () => {
    const fits = note(42, 42); addMore(fits);
    expect(fits.querySelector('button')).toBeNull();
    const cut = note(126, 42); addMore(cut); addMore(cut);
    const buttons = cut.querySelectorAll('button');
    expect([...buttons].map((b) => [b.textContent, b.type])).toEqual([['More', 'button']]);
    buttons[0].click();
    expect(cut.classList.contains('is-open')).toBe(true);
    expect(document.activeElement).toBe(cut);
});

test('a table fades until its last column is in view', () => {
    const at = (scrollLeft: number) => hasMoreRight({ scrollLeft, clientWidth: 360, scrollWidth: 600 });
    expect([at(0), at(120), at(239.5), at(240)]).toEqual([true, true, false, false]);
    expect(hasMoreRight({ scrollLeft: 0, clientWidth: 360, scrollWidth: 360 })).toBe(false);
});

test('messages, warnings and folded or drawn notes are never cut; plain notes and leads are', () => {
    document.body.innerHTML = `<p class="text-muted" data-in="1">Plain.</p><p class="text-muted text-small" id="battles-lead" data-in="1">Lead.</p>
        <p class="text-muted" id="lb-empty">No rows. <a href="/x">Show every class</a></p><p class="text-muted" id="x-unavailable">Later.</p><p class="small text-muted" data-story-partial>Incomplete.</p>
        <p class="text-muted" data-warn>Gap.</p><p class="text-muted" role="status">Loading.</p><details><p class="text-muted">Method.</p></details><astro-island><p class="text-muted">Drawn.</p></astro-island>`;
    expect([...document.querySelectorAll(NOTES)]).toEqual([...document.querySelectorAll('[data-in]')]);
});
