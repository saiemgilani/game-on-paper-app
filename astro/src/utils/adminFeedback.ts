// The admin Feedback tab (components/admin/FeedbackTracker.astro): the client half of the site-feedback
// tracker. renderEntries is pure (test/feedbackTracker.test.ts); refreshFeedback wires it to the page.
// An entry's permalink is /admin?tab=feedback#<threadId> (or #<ACC id>, which the changelog links): the
// tab scrolls to the entry and outlines it.

import { escapeHtml as esc } from './misc';
import { FEEDBACK_SENDERS } from './feedback';
import { threadUrl } from './gopInbox.mjs';
import {
    FEEDBACK_KINDS, FEEDBACK_STATUS_LABELS, FEEDBACK_STATUSES, OPEN_STATUSES, prUrl, type FeedbackEntry, type FeedbackStatus,
} from './feedbackTracker';

export { threadUrl } from './gopInbox.mjs';
export const permalink = (id: string) => `/admin?tab=feedback#${id}`;

const PILL: Record<FeedbackStatus, string> = { new: 'crit', triaged: 'warn', 'in-progress': 'warn', shipped: 'good', 'wont-do': 'muted' };

/** status: '' = all, 'open' = new/triaged/in progress, else one status */
export interface FeedbackFilter { status: string; kind: string }

export const matches = (e: FeedbackEntry, f: FeedbackFilter) =>
    (!f.status || (f.status === 'open' ? OPEN_STATUSES.includes(e.status) : e.status === f.status)) && (!f.kind || e.kind === f.kind);

/** the entry a permalink fragment names: a thread id, or an ACC id the entry carries */
export const targetOf = (entries: FeedbackEntry[], hash: string) =>
    entries.find((e) => e.id === hash) ?? entries.find((e) => e.acc !== null && e.acc === hash);

const options = (values: readonly string[], selected: string, label: (v: string) => string) =>
    values.map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label(v))}</option>`).join('');

const stamp = (at: string) => esc(at.slice(0, 16).replace('T', ' '));

function pagePath(page: string): string {
    try { const u = new URL(page); return u.pathname + u.search; } catch { return page; }
}

export function renderEntry(e: FeedbackEntry): string {
    const refs = [
        e.prs.length ? `PRs ${e.prs.map((p) => `<a href="${esc(prUrl(p))}" target="_blank" rel="noopener">${esc(p)}</a>`).join(', ')}` : '',
        e.acc ? `register <span class="mono">${esc(e.acc)}</span>` : '',
        e.roadmap ? `roadmap <span class="mono">${esc(e.roadmap)}</span>` : '',
    ].filter(Boolean).join(' · ');
    const log = e.log.slice().reverse().map((l) => `<li><span class="mono">${stamp(l.at)}</span> ${esc(l.by)}: `
        + [l.status ? (l.from ? `${esc(FEEDBACK_STATUS_LABELS[l.from])} → ` : '') + `<b>${esc(FEEDBACK_STATUS_LABELS[l.status])}</b>` : '',
            l.note ? esc(l.note) : ''].filter(Boolean).join(' · ') + '</li>').join('');
    return `<article class="card fb-entry mb-2" id="${esc(e.id)}" data-acc="${esc(e.acc ?? '')}">
  <div class="d-flex flex-wrap align-items-center gap-2">
    <span class="pill ${PILL[e.status]}">${esc(FEEDBACK_STATUS_LABELS[e.status])}</span>
    <span class="fb-kind">${esc(e.kind)}</span>
    <b class="fb-title">${esc(e.title)}</b>
    <span class="ms-auto small admin-muted">${esc(e.created_at.slice(0, 10))}${e.sender ? ` · ${esc(e.sender)}` : ''}</span>
  </div>
  <div class="small mt-1 fb-links">
    <a href="${esc(threadUrl(e.id))}" target="_blank" rel="noopener">Discord thread</a>
    ${e.page ? ` · <a href="${esc(e.page)}" target="_blank" rel="noopener">${esc(pagePath(e.page))}</a>` : ''}
    · <a href="${esc(permalink(e.id))}" class="fb-permalink">permalink</a>
    · <span class="admin-muted">last change ${stamp(e.updated_at)} by ${esc(e.updated_by)}</span>
  </div>
  ${e.text ? `<p class="fb-text mb-1 mt-2">${esc(e.text)}</p>` : ''}
  ${refs ? `<div class="small mt-1">${refs}</div>` : ''}
  ${log ? `<details class="small mt-1"><summary>History (${e.log.length})</summary><ul class="fb-log mb-0">${log}</ul></details>` : ''}
  <form class="fb-edit mt-2" data-id="${esc(e.id)}" data-rev="${e.rev}">
    <select name="status" class="form-select form-select-sm" aria-label="Status">${options(FEEDBACK_STATUSES, e.status, (s) => FEEDBACK_STATUS_LABELS[s as FeedbackStatus])}</select>
    <input name="prs" class="form-control form-control-sm" placeholder="PRs: GOP#554 sdv-db#281" value="${esc(e.prs.join(' '))}" aria-label="PRs">
    <input name="acc" class="form-control form-control-sm" placeholder="ACC-2026-0000" value="${esc(e.acc ?? '')}" aria-label="Register id">
    <input name="roadmap" class="form-control form-control-sm" placeholder="roadmap id" value="${esc(e.roadmap ?? '')}" aria-label="Roadmap id">
    <input name="note" class="form-control form-control-sm fb-note" placeholder="note (optional)" aria-label="Note">
    <button class="btn btn-sm btn-primary" type="submit">Save</button>
    <span class="small fb-msg" role="status"></span>
  </form>
</article>`;
}

export function renderEntries(entries: FeedbackEntry[], f: FeedbackFilter): string {
    const shown = entries.filter((e) => matches(e, f));
    return shown.length ? shown.map(renderEntry).join('') : '<p class="admin-muted">No feedback matches.</p>';
}

export function summary(entries: FeedbackEntry[]): string {
    const n = (s: FeedbackStatus) => entries.filter((e) => e.status === s).length;
    return `${entries.length} reports · ` + FEEDBACK_STATUSES.map((s) => `${n(s)} ${FEEDBACK_STATUS_LABELS[s].toLowerCase()}`).join(' · ');
}

// ---- the page ----

const WHO_KEY = 'gop-feedback-who';
let entries: FeedbackEntry[] = [];
let wired = false;
let focused = false;
const $ = <T = HTMLElement>(id: string) => document.getElementById(id) as T;

// a malformed escape (#%E0) is a fragment that names nothing, not an error that stops the tab loading
function fragment(): string {
    try { return decodeURIComponent(location.hash.slice(1)); } catch { return ''; }
}

function filter(): FeedbackFilter {
    return { status: $<HTMLSelectElement>('fb-status').value, kind: $<HTMLSelectElement>('fb-kind').value };
}

/**
 * Unsaved edits by entry id, with the rev their form was drawn from: every redraw (a filter, a permalink,
 * a refresh) puts them back, even after a filter hid them for a while, and a draft of an entry someone
 * changed since still gets its 409 on Save. Dropped by a save that lands, or by Reload. `msg` is the
 * last save's failure, shown on the form wherever it is drawn next.
 */
const drafts = new Map<string, { rev: string; values: Record<string, string>; msg?: string }>();
/** Entries whose save hasn't answered yet: their form stays locked through any redraw. */
const saving = new Set<string>();

const formValues = (f: HTMLFormElement) => {
    const values: Record<string, string> = {};
    for (const el of Array.from(f.elements) as HTMLInputElement[]) if (el.name) values[el.name] = el.value;
    return values;
};

function keepDrafts(): void {
    $('fb-list').querySelectorAll<HTMLFormElement>('form[data-dirty]').forEach((f) => {
        drafts.set(f.dataset.id!, { rev: f.dataset.rev!, values: formValues(f), msg: drafts.get(f.dataset.id!)?.msg });
    });
}

function restoreDrafts(): void {
    $('fb-list').querySelectorAll<HTMLFormElement>('form[data-id]').forEach((f) => {
        if (saving.has(f.dataset.id!)) lock(f, true);
        const d = drafts.get(f.dataset.id!);
        if (!d) return;
        f.dataset.rev = d.rev;
        for (const [n, v] of Object.entries(d.values)) {
            const el = f.elements.namedItem(n) as HTMLInputElement | null;
            if (el) el.value = v;
        }
        if (Object.keys(d.values).length > 0) f.setAttribute('data-dirty', '1');
        const m = f.querySelector('.fb-msg');
        if (m && d.msg) m.textContent = d.msg;
    });
}

const lock = (f: HTMLFormElement, on: boolean) => { for (const c of Array.from(f.elements) as HTMLInputElement[]) c.disabled = on; };

/** Bumped by every keystroke and every save's start and answer: a refresh whose fetch spanned one is stale. */
let edits = 0;
/** Bumped by every save's answer: a Reload whose fetch spanned one loads again. */
let saves = 0;

/**
 * Typing is under way: the cursor is in one of the list's fields. Unsaved forms alone don't hold a
 * refresh back (every redraw puts them back), nor does a focused link or History toggle.
 */
const busy = () => {
    const a = document.activeElement;
    return !!a && $('fb-list').contains(a) && a.matches('input, select, textarea');
};

function draw() {
    keepDrafts();
    $('fb-summary').textContent = summary(entries);
    $('fb-list').innerHTML = renderEntries(entries, filter());
    // the permalink's entry, once: filters cleared if they hide it, then scrolled to and outlined
    const target = focused ? undefined : targetOf(entries, fragment());
    if (target) {
        focused = true;
        if (!matches(target, filter())) {
            $<HTMLSelectElement>('fb-status').value = '';
            $<HTMLSelectElement>('fb-kind').value = '';
            $('fb-list').innerHTML = renderEntries(entries, filter());
        }
        const el = document.getElementById(target.id);
        el?.classList.add('fb-target');
        el?.scrollIntoView({ block: 'start' });
    }
    restoreDrafts();
}

let latestLoad = 0;
function validRow(row: FeedbackEntry | null | undefined): row is FeedbackEntry {
    return !!row && typeof row.id === 'string' && Number.isSafeInteger(row.rev)
        && FEEDBACK_STATUSES.includes(row.status) && Array.isArray(row.log) && Array.isArray(row.prs);
}

async function post(body: Record<string, unknown>): Promise<any> {
    const r = await fetch('/admin/api/feedback-tracker', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
}

/**
 * Fetch and redraw. A background refresh (not `force`) that comes back to an edit begun meanwhile is
 * dropped; a Reload (`force`) that a save answered during loads again, so it never draws the entry as it
 * was before that save.
 */
async function load(force = false): Promise<void> {
    const request = ++latestLoad;
    const seen = edits;
    const seenSaves = saves;
    const d: any = await fetch('/admin/api/feedback-tracker').then((r) => r.json()).catch(() => ({ ok: false, error: 'network error' }));
    if (request !== latestLoad) return;
    if (saves !== seenSaves) return force ? load(true) : undefined;
    // an edit begun, or a save made, while the list loaded: keep it rather than draw what came before it
    if (!force && (busy() || edits !== seen)) return;
    if (d?.ok !== true || !Array.isArray(d.entries) || !d.entries.every(validRow)) {
        keepDrafts();
        $('fb-list').innerHTML = `<p class="admin-muted">${esc(typeof d?.error === 'string' ? d.error : 'could not load the feedback')}</p>`;
        return;
    }
    entries = d.entries;
    draw();
}

function wire() {
    wired = true;
    $('fb-status').innerHTML = '<option value="open">Open</option><option value="">All statuses</option>'
        + options(FEEDBACK_STATUSES, '', (s) => FEEDBACK_STATUS_LABELS[s as FeedbackStatus]);
    $('fb-kind').innerHTML = '<option value="">All kinds</option>' + options(FEEDBACK_KINDS, '', (k) => k);
    const who = $<HTMLSelectElement>('fb-who');
    const signedAs = who.dataset.user;
    if (signedAs) {
        who.innerHTML = options([signedAs], signedAs, (s) => s);
        who.disabled = true;
    } else {
        let remembered = '';
        try { remembered = localStorage.getItem(WHO_KEY) ?? ''; } catch { /* storage unavailable */ }
        who.innerHTML = '<option value="">Who are you?</option>' + options(FEEDBACK_SENDERS, remembered, (s) => s);
    }
    who.addEventListener('change', () => {
        try { localStorage.setItem(WHO_KEY, who.value); } catch { /* use this selection for the current tab */ }
    });
    // a permalink followed from inside the tab (an entry's own link, or a pasted #ACC-…) changes only the
    // fragment, with no page load: find and outline its entry again
    window.addEventListener('hashchange', () => {
        if (!document.getElementById('feedback')?.classList.contains('on')) return;
        focused = false;
        draw();
    });
    $('fb-status').addEventListener('change', draw);
    $('fb-kind').addEventListener('change', draw);
    const list = $('fb-list');
    list.addEventListener('input', (ev) => { edits++; (ev.target as HTMLElement).closest('form')?.setAttribute('data-dirty', '1'); });
    list.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const form = ev.target as HTMLFormElement;
        const val = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value;
        const msg = form.querySelector('.fb-msg')!;
        if (!who.value) { msg.textContent = 'Pick who you are first (top of the tab).'; who.focus(); return; }
        const body = {
            op: 'edit', id: form.dataset.id, rev: Number(form.dataset.rev), as: who.value,
            status: val('status'), prs: val('prs'), acc: val('acc'), roadmap: val('roadmap'), note: val('note'),
        };
        // this form is locked until the save answers, so nothing typed meanwhile is lost to the redraw
        const id = String(body.id);
        if (saving.has(id)) return;
        saving.add(id);
        edits++;
        lock(form, true);
        msg.textContent = 'Saving…';
        const reply = await post(body).catch(() => ({ ok: false, error: 'network error' }));
        // Never clear another entry's draft or advance to an unrelated revision on a mismatched response.
        const d = (reply?.ok === false && !reply.entry) ||
            (typeof reply?.ok === 'boolean' && validRow(reply.entry) && reply.entry.id === id)
            ? reply : { ok: false, error: 'Unable to verify the saved report.' };
        saving.delete(id);
        edits++;
        saves++;
        // the form may have been redrawn while saving (a filter change), or be hidden by one now
        const shown = list.querySelector<HTMLFormElement>(`form[data-id="${CSS.escape(id)}"]`);
        if (!d.ok) {
            lock(form, false);
            if (shown) lock(shown, false);
            const values = formValues(shown ?? form);
            if (d.entry) {
                // a 409 carries the entry as it is now: show that, keep only the note (re-sending the old
                // status or links would undo the other change unseen), and let Save apply to the new rev
                entries = entries.map((e) => (e.id === id ? d.entry : e));
                drafts.set(id, { rev: String(d.entry.rev), values: values.note ? { note: values.note } : {}, msg: d.error });
                const el = document.getElementById(id);
                if (el) el.outerHTML = renderEntry(d.entry);
                $('fb-summary').textContent = summary(entries);
            } else {
                drafts.set(id, { rev: (shown ?? form).dataset.rev!, values, msg: d.error ?? 'failed' });
            }
            restoreDrafts(); // a form a filter hides shows the message once it is drawn again
            return;
        }
        drafts.delete(d.entry.id);
        entries = entries.map((e) => (e.id === d.entry.id ? d.entry : e));
        // redraw this entry only: a half-typed edit in another one survives the save
        $('fb-summary').textContent = summary(entries);
        const old = document.getElementById(d.entry.id);
        if (old) old.outerHTML = renderEntry(d.entry);
        const saved = document.getElementById(d.entry.id)?.querySelector('.fb-msg');
        if (saved) saved.textContent = d.mirrored === false ? 'Saved (Data API copy pending: it is re-sent on the next save)' : 'Saved';
    });
    $('fb-reload').addEventListener('click', () => {
        // Reload is the one way to discard unsaved edits
        drafts.clear();
        list.querySelectorAll('form[data-dirty]').forEach((f) => f.removeAttribute('data-dirty'));
        load(true);
    });
    $('fb-resync').addEventListener('click', async () => {
        const button = $<HTMLButtonElement>('fb-resync');
        if (button.disabled) return;
        button.disabled = true;
        $('fb-resync-msg').textContent = 'Resyncing…';
        const d = await post({ op: 'resync' }).catch(() => ({ ok: false, error: 'network error' }));
        button.disabled = false;
        $('fb-resync-msg').textContent = d?.ok === true && Number.isSafeInteger(d.count) && d.count >= 0 ? `${d.count} copied (${d.mirrored === 'off' ? 'no Data API token set' : 'Data API took them'})` : d?.error ?? 'failed';
    });
}

/** The tab's refresher: skipped while the cursor is in a field, so the 45 s timer never moves it. */
export async function refreshFeedback(): Promise<void> {
    if (!wired) wire();
    if (busy()) return;
    await load();
}
