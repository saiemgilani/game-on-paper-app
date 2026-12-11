// The admin Accounts tab ('admin-accounts', ACC-2026-0141): the client half. renderAccounts is pure
// (test/adminAccountsTab.test.ts); refreshAccounts and wireAccounts connect it to /admin/api/accounts.
// The invite a new or reset account gets is shown once in the tab and never kept: reload and it is gone.

import { escapeHtml as esc } from './misc';
import type { AccountView } from './adminAccounts';

const stamp = (at?: string) => (at ? esc(at.slice(0, 16).replace('T', ' ')) : '—');

/** The account table's rows: who, where it is kept, its state, and the actions the owner may take on it. */
export function renderAccounts(accounts: AccountView[], me: string): string {
    const head = '<thead><tr><th>Username</th><th>Name</th><th>Role</th><th>Kept in</th><th>State</th><th>Last change</th><th></th></tr></thead>';
    const rows = accounts.map((a) => {
        const btn = (action: string, label: string, cls: string) =>
            `<button type="button" class="btn btn-sm ${cls}" data-acct-action="${action}" data-acct-user="${esc(a.u)}">${label}</button>`;
        const actions = [
            a.source === 'ui' ? btn('reset', 'Reset password', 'btn-outline-warning') : '',
            a.u !== me ? btn('end-sessions', 'End sessions', 'btn-outline-secondary') : '',
            a.source === 'ui' ? btn('remove', 'Remove', 'btn-outline-danger') : '',
        ].filter(Boolean).join(' ');
        const state = a.source === 'ui'
            ? (a.mustChange ? '<span class="pill warn">first sign-in pending</span>' : '<span class="pill good">active</span>')
            : '<span class="pill good">active</span>';
        const change = a.source === 'ui' ? `${stamp(a.updated)}${a.updatedBy ? ` · ${esc(a.updatedBy)}` : ''}` : '—';
        return `<tr><td class="mono">${esc(a.u)}${a.u === me ? ' (you)' : ''}</td><td>${esc(a.name)}</td><td>${esc(a.role)}</td>`
            + `<td>${a.source === 'ui' ? 'Accounts tab' : 'site configuration (script)'}</td><td>${state}</td>`
            + `<td class="mono">${change}</td><td class="text-end text-nowrap">${actions}</td></tr>`;
    });
    return head + '<tbody>' + rows.join('') + '</tbody>';
}

const CONFIRM: Record<string, (u: string) => string> = {
    reset: (u) => `Give ${u} a new password? Their sessions end and they choose a new password at sign-in.`,
    remove: (u) => `Remove ${u}? Their sessions end and they can no longer sign in.`,
    'end-sessions': (u) => `Sign ${u} out on every device?`,
};

async function post(body: Record<string, string>): Promise<{ ok: boolean; error?: string; invite?: string; warning?: string }> {
    const form = new FormData();
    for (const [k, v] of Object.entries(body)) form.set(k, v);
    const r = await fetch('/admin/api/accounts', { method: 'POST', body: form });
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
    const d: { ok: boolean; error?: string; me: string; accounts: AccountView[]; storeError?: string } =
        await fetch('/admin/api/accounts').then((r) => r.json());
    const t = document.getElementById('t-accounts');
    if (!t) return;
    if (!d.ok) { t.innerHTML = `<tbody><tr><td>${esc(d.error ?? 'unavailable')}</td></tr></tbody>`; return; }
    t.innerHTML = renderAccounts(d.accounts, d.me);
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
        const fd = new FormData(add);
        const user = String(fd.get('user') ?? '').trim().toLowerCase();
        const d = await post({ action: 'add', user, name: String(fd.get('name') ?? '') });
        say(d.ok ? `Added ${user}. Send them the invite below; it is shown only once.` : d.error ?? 'failed', d.ok);
        showInvite(d.ok ? d.invite : undefined);
        if (d.ok) add.reset();
        await refreshAccounts();
    });
    document.getElementById('t-accounts')?.addEventListener('click', async (e) => {
        const b = (e.target as HTMLElement).closest('button[data-acct-action]') as HTMLButtonElement | null;
        if (!b) return;
        const action = b.dataset.acctAction!, user = b.dataset.acctUser!;
        if (!confirm(CONFIRM[action](user))) return;
        b.disabled = true;
        const d = await post({ action, user });
        const done = { reset: `Reset ${user}. Send them the invite below; it is shown only once.`, remove: `Removed ${user}.`, 'end-sessions': `Ended ${user}'s sessions.` }[action];
        say(d.ok ? `${done}${d.warning ? ` (${d.warning})` : ''}` : d.error ?? 'failed', d.ok);
        showInvite(d.ok ? d.invite : undefined);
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
