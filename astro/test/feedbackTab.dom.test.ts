// @vitest-environment jsdom
// The Feedback tab's browser script, in a DOM: a half-typed edit survives every redraw (a filter, a
// background refresh that lands while it is typed) and the save of its own form, which stays locked
// until the save answers. Synthetic entries, no network: fetch is stubbed.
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
        const kind = document.getElementById('fb-kind') as HTMLSelectElement;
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
        const status = document.getElementById('fb-status') as HTMLSelectElement;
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
