// The admin Accounts tab ('admin-accounts', ACC-2026-0141): the client half. accountRows is pure
// (test/adminAccountsUi.test.ts); refreshAccounts and wireAccounts connect it to /admin/api/accounts.
// The invite a new or reset account gets is shown once in the tab and never kept: reload and it is gone.

import type { AccountLogEntry, AccountView } from './adminAccounts';

const stamp = (at?: string) => (at ? at.slice(0, 16).replace('T', ' ') : '—');

export type AccountRow = {
    user: string;
    /** username, name, role, where it is kept, flag-ready email */
    cells: string[];
    /** the last change and who made it (UI accounts) */
    change: string;
    state: { cls: 'good' | 'warn' | 'crit'; label: string };
    actions: { action: 'reset' | 'end-sessions' | 'remove' | 'set-email'; label: string; cls: string }[];
};
export const ACCOUNT_HEAD = ['Username', 'Name', 'Role', 'Kept in', 'Email', 'State', 'Last change', ''];

/** The account table's rows as plain text (the DOM is built with textContent, never innerHTML): who, where it is
 * kept, its state, and the actions the owner may take on it. */
export function accountRows(accounts: AccountView[], me: string): AccountRow[] {
    return accounts.map((a) => {
        const ui = a.source === 'ui';
        const actions: AccountRow['actions'] = [];
        if (ui && !a.shadowed) actions.push({ action: 'reset', label: 'Reset password', cls: 'btn-outline-warning' });
        if (ui && !a.shadowed) actions.push({ action: 'set-email', label: 'Set email', cls: 'btn-outline-secondary' });
        if (a.u !== me && !a.shadowed) actions.push({ action: 'end-sessions', label: 'End sessions', cls: 'btn-outline-secondary' });
        if (ui) actions.push({ action: 'remove', label: 'Remove', cls: 'btn-outline-danger' });
        return {
            user: a.u,
            // a secret account's address is in FLAG_REVIEW_EMAILS, which the tab can't read
            cells: [`${a.u}${a.u === me ? ' (you)' : ''}`, a.name, a.role, ui ? 'Accounts tab' : 'site configuration (script)',
                ui ? (a.email ?? 'none: no flag-ready emails') : 'FLAG_REVIEW_EMAILS'],
            state: a.shadowed ? { cls: 'crit', label: 'hidden by the configuration: remove it' }
                : ui && a.expired ? { cls: 'crit', label: 'invite expired: reset it' }
                : ui && a.mustChange ? { cls: 'warn', label: 'first sign-in pending' } : { cls: 'good', label: 'active' },
            change: ui ? `${stamp(a.updated)}${a.updatedBy ? ` by ${a.updatedBy}` : ''}` : '—',
            actions,
        };
    });
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
}

/** Fill the table from accountRows, with DOM nodes and text only. */
export function fillAccounts(table: HTMLTableElement, rows: AccountRow[]) {
    const thead = el('thead'), htr = el('tr');
    for (const h of ACCOUNT_HEAD) htr.appendChild(el('th', h));
    thead.appendChild(htr);
    const tbody = el('tbody');
    for (const r of rows) {
        const tr = el('tr');
        tr.appendChild(el('td', r.cells[0], 'mono'));
        for (const c of r.cells.slice(1)) tr.appendChild(el('td', c));
        const st = el('td');
        st.appendChild(el('span', r.state.label, `pill ${r.state.cls}`));
        tr.appendChild(st);
        tr.appendChild(el('td', r.change, 'mono'));
        const act = el('td', undefined, 'text-end text-nowrap');
        for (const a of r.actions) {
            const b = el('button', a.label, `btn btn-sm ${a.cls} ms-1`);
            b.type = 'button';
            b.dataset.acctAction = a.action;
            b.dataset.acctUser = r.user;
            act.appendChild(b);
        }
        tr.appendChild(act);
        tbody.appendChild(tr);
    }
    table.replaceChildren(thead, tbody);
}

/** The "Account changes" list's rows: when, who, what (plain text). */
export function logRows(log: AccountLogEntry[]): string[][] {
    return log.map((e) => [stamp(e.ts), e.actor, e.detail]);
}
export const LOG_HEAD = ['When (UTC)', 'By', 'Change'];

function fillLog(table: HTMLTableElement, rows: string[][], unavailable = false) {
    const thead = el('thead'), htr = el('tr');
    for (const h of LOG_HEAD) htr.appendChild(el('th', h));
    thead.appendChild(htr);
    const tbody = el('tbody');
    if (!rows.length) { const tr = el('tr'); tr.appendChild(el('td', unavailable ? 'Unavailable: the account store could not be read.' : 'No changes yet.')); tbody.appendChild(tr); }
    for (const r of rows) {
        const tr = el('tr');
        r.forEach((c, i) => tr.appendChild(el('td', c, i === 0 ? 'mono' : undefined)));
        tbody.appendChild(tr);
    }
    table.replaceChildren(thead, tbody);
}

const CONFIRM: Record<string, (u: string) => string> = {
    reset: (u) => `Give ${u} a new password? Their sessions end and they choose a new password at sign-in.`,
    remove: (u) => `Remove ${u}? Their sessions end and they can no longer sign in.`,
    'end-sessions': (u) => `Sign ${u} out on every device?`,
};

async function post(body: Record<string, string>): Promise<{ ok: boolean; error?: string; invite?: string; warning?: string }> {
    const form = new FormData();
    for (const [k, v] of Object.entries(body)) form.set(k, v);
    // a network failure or a non-JSON answer (a sign-in redirect) is a refusal, never a stuck button
    let r: Response;
    try { r = await fetch('/admin/api/accounts', { method: 'POST', body: form }); }
    catch { return { ok: false, error: 'network error: try again' }; }
    try { return await r.json(); } catch { return { ok: false, error: `HTTP ${r.status}` }; }
}

function showInvite(text: string | undefined) {
    const box = document.getElementById('acct-invite');
    const area = document.getElementById('acct-invite-text') as HTMLTextAreaElement | null;
    if (!box || !area) return;
    area.value = text ?? '';
    box.hidden = !text;
}

function say(msg: string, ok: boolean) {
    const el = document.getElementById('acct-result');
    if (!el) return;
    el.textContent = msg;
    el.className = `small ${ok ? 'admin-muted' : 'text-danger'}`;
}

export async function refreshAccounts() {
    type Listing = { ok: boolean; error?: string; me: string; accounts: AccountView[]; log?: AccountLogEntry[]; logError?: boolean; storeError?: string };
    const d: Listing = await fetch('/admin/api/accounts').then((r) => r.json() as Promise<Listing>)
        .catch(() => ({ ok: false, error: 'the account list could not be loaded', me: '', accounts: [] }));
    const lt = document.getElementById('t-account-log') as HTMLTableElement | null;
    if (lt) fillLog(lt, logRows(d.ok ? d.log ?? [] : []), !d.ok || d.logError === true);
    const t = document.getElementById('t-accounts') as HTMLTableElement | null;
    if (!t) return;
    if (!d.ok) {
        const tb = el('tbody'), tr = el('tr');
        tr.appendChild(el('td', d.error ?? 'unavailable'));
        tb.appendChild(tr);
        t.replaceChildren(tb);
        return;
    }
    fillAccounts(t, accountRows(d.accounts, d.me));
    const warn = document.getElementById('acct-store');
    if (warn) { warn.textContent = d.storeError ?? ''; warn.hidden = !d.storeError; }
}

/** Hook up the add form, the row buttons and the invite's copy button (once). */
export function wireAccounts() {
    const add = document.getElementById('acct-add') as HTMLFormElement | null;
    if (!add || add.dataset.wired) return;
    add.dataset.wired = '1';
    add.addEventListener('submit', async (e) => {
        e.preventDefault();
        const submit = add.querySelector('button[type=submit]') as HTMLButtonElement | null;
        if (submit?.disabled) return;  // one add at a time: a double submit would mint two invites for one name
        if (submit) submit.disabled = true;
        const fd = new FormData(add);
        const user = String(fd.get('user') ?? '').trim().toLowerCase();
        const d = await post({ action: 'add', user, name: String(fd.get('name') ?? ''), email: String(fd.get('email') ?? '') });
        say(d.ok ? `Added ${user}. Send them the invite below; it is shown only once.` : d.error ?? 'failed', d.ok);
        // a refused or invite-less action never clears an invite the owner may not have sent yet (Clear does)
        if (d.ok && d.invite) showInvite(d.invite);
        if (d.ok) add.reset();
        if (submit) submit.disabled = false;
        await refreshAccounts();
    });
    document.getElementById('t-accounts')?.addEventListener('click', async (e) => {
        const b = (e.target as HTMLElement).closest('button[data-acct-action]') as HTMLButtonElement | null;
        if (!b) return;
        const action = b.dataset.acctAction!, user = b.dataset.acctUser!;
        let email: string | null = null;
        if (action === 'set-email') {
            email = prompt(`Flag-ready emails for ${user} go to (leave empty for none):`);
            if (email === null) return;
            email = email.trim();
        } else if (!confirm(CONFIRM[action](user))) return;
        b.disabled = true;
        const d = await post(email === null ? { action, user } : { action, user, email });
        const done = { reset: `Reset ${user}. Send them the invite below; it is shown only once.`, remove: `Removed ${user}.`, 'end-sessions': `Ended ${user}'s sessions.`, 'set-email': email ? `Saved ${user}'s email.` : `Cleared ${user}'s email.` }[action];
        say(d.ok ? `${done}${d.warning ? ` (${d.warning})` : ''}` : d.error ?? 'failed', d.ok);
        if (d.ok && d.invite) showInvite(d.invite);
        await refreshAccounts();
    });
    document.getElementById('acct-invite-copy')?.addEventListener('click', async () => {
        const area = document.getElementById('acct-invite-text') as HTMLTextAreaElement | null;
        if (!area) return;
        try { await navigator.clipboard.writeText(area.value); say('Invite copied.', true); }
        catch { area.select(); say('Select the invite and copy it.', true); }
    });
    document.getElementById('acct-invite-clear')?.addEventListener('click', () => showInvite(undefined));
}
