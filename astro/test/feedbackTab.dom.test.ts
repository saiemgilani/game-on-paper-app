// @vitest-environment jsdom
// The Feedback tab's browser script, in a DOM: a half-typed edit survives every redraw (a filter, a
// background refresh that lands while it is typed) and the save of its own form, which stays locked
// until the save answers. Synthetic entries, no network: fetch is stubbed.
import { selectElement } from '../src/utils/selectElement';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { FeedbackEntry } from '../src/utils/feedbackTracker';

const entry = (id: string, over: Partial<FeedbackEntry> = {}): FeedbackEntry => ({
    id, created_at: '2026-12-01T13:37:00.000Z', page: '', kind: 'idea', title: `Report ${id}`, text: '', sender: 'Jack',
    status: 'new', status_at: '2026-12-01T13:37:00.000Z', prs: [], acc: null, roadmap: null,
    log: [], rev: 1, panel_at: null, updated_at: '2026-12-01T13:37:00.000Z', updated_by: 'sweep', ...over,
});
const A = '1577317696507355168';
const B = '1577315760563429449';

let gets: ((v: unknown) => void)[];
let posts: ((v: unknown) => void)[];
let tab: typeof import('../src/utils/adminFeedback');

const json = (body: unknown) => ({ json: async () => body });
const form = (id: string) => document.querySelector<HTMLFormElement>(`form[data-id="${id}"]`)!;
const field = (id: string, name: string) => form(id).elements.namedItem(name) as HTMLInputElement;
const type = (id: string, name: string, value: string) => {
    const el = field(id, name);
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
};
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
    vi.resetModules();
    localStorage.clear();
    gets = [];
    posts = [];
    document.body.innerHTML = `<section id="feedback" class="on">
        <select id="fb-who" data-user="Saiem"></select><select id="fb-status"></select><select id="fb-kind"></select>
        <button id="fb-reload"></button><button id="fb-resync"></button><span id="fb-resync-msg"></span>
        <p id="fb-summary"></p><div id="fb-list"></div></section>`;
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((resolve) => {
        (init?.method === 'POST' ? posts : gets).push((body) => resolve(json(body)));
    })));
    tab = await import('../src/utils/adminFeedback');
    const first = tab.refreshFeedback();
    gets.shift()!({ ok: true, entries: [entry(A), entry(B, { kind: 'bug' })] });
    await first;
});

describe('the Feedback tab keeps half-typed edits', () => {
    test('across a filter that hides the entry and one that shows it again, with the rev it was drawn from', async () => {
        type(A, 'note', 'half a thought');
        const kind = selectElement(document, '#fb-kind')!;
        kind.value = 'bug';
        kind.dispatchEvent(new Event('change'));
        expect(document.querySelector(`form[data-id="${A}"]`)).toBeNull();
        kind.value = '';
        kind.dispatchEvent(new Event('change'));
        expect(field(A, 'note').value).toBe('half a thought');
        expect(form(A).dataset.dirty).toBe('1');
        expect(form(A).dataset.rev).toBe('1');
    });

    test('when a background refresh comes back after typing began', async () => {
        (document.activeElement as HTMLElement | null)?.blur();
        const refresh = tab.refreshFeedback();
        type(A, 'note', 'typed while it loaded');
        const before = form(A);
        gets.shift()!({ ok: true, entries: [entry(A, { rev: 2, status: 'triaged' }), entry(B)] });
        await refresh;
        expect(form(A)).toBe(before); // not redrawn
        expect(field(A, 'note').value).toBe('typed while it loaded');
    });

    test('a background refresh that fails does not wipe them either', async () => {
        const refresh = tab.refreshFeedback();
        type(A, 'note', 'still here');
        gets.shift()!({ ok: false, error: 'boom' });
        await refresh;
        expect(field(A, 'note').value).toBe('still here');
    });

    test('a refresh whose fetch spans a whole save never draws the entry as it was before the save', async () => {
        const refresh = tab.refreshFeedback();
        type(A, 'status', 'triaged');
        form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        posts.shift()!({ ok: true, entry: entry(A, { rev: 2, status: 'triaged' }), mirrored: true });
        await tick();
        (document.activeElement as HTMLElement | null)?.blur();
        gets.shift()!({ ok: true, entries: [entry(A), entry(B)] }); // read before the save landed
        await refresh;
        expect(form(A).dataset.rev).toBe('2');
        expect(field(A, 'status').value).toBe('triaged');
    });

    test('a 409 shows the entry as it is now, keeps the note, and the next save goes to the new rev', async () => {
        type(A, 'status', 'wont-do');
        type(A, 'note', 'my reason');
        type(B, 'note', 'unrelated');
        form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        posts.shift()!({ ok: false, error: 'Someone changed this report', entry: entry(A, { rev: 3, status: 'in-progress' }) });
        await tick();
        expect(form(A).dataset.rev).toBe('3');
        expect(field(A, 'status').value).toBe('in-progress'); // theirs, not the stale pick
        expect(field(A, 'note').value).toBe('my reason');
        expect(form(A).querySelector('.fb-msg')!.textContent).toMatch(/Someone changed/);
        expect(field(B, 'note').value).toBe('unrelated');
        // and it doesn't stop the refresh
        const refresh = tab.refreshFeedback();
        expect(gets).toHaveLength(1);
        gets.shift()!({ ok: true, entries: [entry(A, { rev: 3, status: 'in-progress' }), entry(B)] });
        await refresh;
        expect(field(A, 'note').value).toBe('my reason');
        form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        expect(JSON.parse(String((fetch as any).mock.calls.at(-1)[1].body))).toMatchObject({ rev: 3, status: 'in-progress', note: 'my reason' });
    });

    test('a focused link or History toggle in the list does not hold the refresh back', async () => {
        const link = document.createElement('a');
        link.href = '#x';
        document.getElementById(A)!.appendChild(link);
        link.focus();
        const refresh = tab.refreshFeedback();
        expect(gets).toHaveLength(1);
        gets.shift()!({ ok: true, entries: [entry(A, { rev: 2 }), entry(B)] });
        await refresh;
        expect(form(A).dataset.rev).toBe('2');
    });

    test('a save that fails while a filter hides its entry shows the error once it is shown again', async () => {
        type(A, 'note', 'n');
        form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        const kind = selectElement(document, '#fb-kind')!;
        kind.value = 'bug';
        kind.dispatchEvent(new Event('change'));
        posts.shift()!({ ok: false, error: 'network error' });
        await tick();
        kind.value = '';
        kind.dispatchEvent(new Event('change'));
        expect(form(A).querySelector('.fb-msg')!.textContent).toBe('network error');
        expect(field(A, 'note').value).toBe('n');
        expect(field(A, 'note').disabled).toBe(false);
    });

    test('a Reload that a save answers during loads again, and a failed one keeps the drafts', async () => {
        type(A, 'status', 'triaged');
        form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        document.getElementById('fb-reload')!.click();
        posts.shift()!({ ok: true, entry: entry(A, { rev: 2, status: 'triaged' }), mirrored: true });
        await tick();
        gets.shift()!({ ok: true, entries: [entry(A), entry(B)] }); // read before the save landed
        await tick();
        expect(gets).toHaveLength(1); // so it asked again
        gets.shift()!({ ok: true, entries: [entry(A, { rev: 2, status: 'triaged' }), entry(B)] });
        await tick();
        expect(form(A).dataset.rev).toBe('2');

        type(B, 'note', 'typed during a reload');
        const refresh = tab.refreshFeedback();
        (document.activeElement as HTMLElement | null)?.blur();
        gets.shift()!({ ok: false, error: 'boom' });
        await refresh;
        gets.length = 0;
        const again = tab.refreshFeedback();
        gets.shift()!({ ok: true, entries: [entry(A, { rev: 2, status: 'triaged' }), entry(B)] });
        await again;
        expect(field(B, 'note').value).toBe('typed during a reload');
    });

    test('a save locks its form until it answers; a failure unlocks it, a success redraws it clean', async () => {
        type(A, 'note', 'first');
        form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        expect(field(A, 'note').disabled).toBe(true);
        expect(field(B, 'note').disabled).toBe(false); // other forms stay editable
        posts.shift()!({ ok: false, error: 'conflict' });
        await tick();
        expect(field(A, 'note').disabled).toBe(false);
        expect(field(A, 'note').value).toBe('first');

        form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        // a filter redraw while the save is out: the redrawn form is locked too
        const status = selectElement(document, '#fb-status')!;
        status.dispatchEvent(new Event('change'));
        expect(field(A, 'note').disabled).toBe(true);
        posts.shift()!({ ok: true, entry: entry(A, { rev: 2, log: [{ at: 'x', by: 'Saiem', note: 'first' }] }), mirrored: true });
        await tick();
        expect(field(A, 'note').disabled).toBe(false);
        expect(field(A, 'note').value).toBe('');
        expect(form(A).dataset.rev).toBe('2');
        expect(form(A).dataset.dirty).toBeUndefined();
        // the saved draft is gone: another redraw doesn't bring the old note back
        status.dispatchEvent(new Event('change'));
        expect(field(A, 'note').value).toBe('');
    });
});

test('an older refresh cannot replace a newer reload', async () => {
    const stale = tab.refreshFeedback();
    document.getElementById('fb-reload')!.click();
    gets.pop()!({ ok: true, entries: [entry(A, { rev: 5 })] });
    await tick();
    gets.shift()!({ ok: true, entries: [entry(A)] });
    await stale;
    expect(form(A).dataset.rev).toBe('5');
});

test('a damaged refresh does not discard typed notes', async () => {
    type(A, 'note', 'survives');
    document.getElementById('fb-reload')!.click();
    type(A, 'note', 'after click');
    gets.shift()!({ ok: true, entries: [null] });
    await tick();
    expect(document.getElementById('fb-list')!.textContent).toContain('could not load');
    const retry = tab.refreshFeedback();
    gets.shift()!({ ok: true, entries: [entry(A)] });
    await retry;
    expect(field(A, 'note').value).toBe('after click');
});

test.each([null, { ok: true, entry: entry(B) }])('a duplicate or mismatched save keeps the original draft %j', async reply => {
    type(A, 'note', 'keep');
    for (let n = 0; n < 2; n++) form(A).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(posts).toHaveLength(1);
    posts.shift()!(reply);
    await tick();
    expect(field(A, 'note').value).toBe('keep');
    expect(form(A).textContent).toContain('Unable to verify');
});

test('lock resync until a valid or invalid response arrives', async () => {
    const button = document.querySelector<HTMLButtonElement>('#fb-resync')!;
    button.click();
    button.click();
    expect(posts).toHaveLength(1);
    posts.shift()!(null);
    await tick();
    expect(button.disabled).toBe(false);
    expect(document.getElementById('fb-resync-msg')!.textContent).toBe('failed');
});
