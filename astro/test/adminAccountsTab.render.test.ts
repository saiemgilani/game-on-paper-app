import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// The Accounts tab ('admin-accounts', ACC-2026-0141) renders for the owner with the flag enabled for them, and for
// nobody else; the password page asks a pending UI account for its invite password, a signed-in UI account for its
// current one, and sends the secret's accounts to the script.
const h = vi.hoisted(() => ({ accounts: '' }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => ({ ADMIN_SESSION_SECRET: 'x'.repeat(40), ADMIN_ACCOUNTS: h.accounts } as Record<string, string>)[k] }));
vi.mock('cloudflare:workers', () => ({ env: {} }));

const B64_16 = btoa('a'.repeat(16)), B64_32 = btoa('b'.repeat(32));
h.accounts = JSON.stringify([{ u: 'saiem', name: 'Saiem', role: 'owner', salt: B64_16, hash: B64_32, iter: 100000 }]);

const OWNER = { user: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' };
const JACK = { user: 'jack', name: 'Jack', role: 'reviewer', source: 'ui' };
const REV = { user: 'rev', name: 'Rev', role: 'reviewer', source: 'secret' };

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

async function admin(locals: Record<string, unknown>) {
    const { default: Page } = await import('../src/pages/admin/index.astro');
    return container.renderToString(Page, { locals: { adminAuthed: true, league: 'cfb', ...locals } as unknown as App.Locals });
}
async function password(locals: Record<string, unknown>) {
    const { default: Page } = await import('../src/pages/admin/password.astro');
    return container.renderToString(Page, { locals: { league: 'cfb', ...locals } as unknown as App.Locals });
}

test('only the preview dashboard flags an unconfigured shared sign-in', async () => {
    const notice = 'Named accounts are not configured';
    expect(await admin({ adminUser: OWNER, preview: true })).not.toContain(notice);
    const named = h.accounts;
    try {
        h.accounts = '';
        expect(await admin({ preview: true })).toContain(notice);
        expect(await admin({ preview: false })).not.toContain(notice);
    } finally {
        h.accounts = named;
    }
});

describe('the Accounts tab', () => {
    test('the owner with the flag enabled gets the tab, its section and the add form', async () => {
        const html = await admin({ adminUser: OWNER, preview: true });
        expect(html).toContain('data-t="accounts"');
        expect(html).toContain('data-flag="admin-accounts"');
        expect(html).toContain('id="acct-add"');
        // M2: the address field, the grant warning (owner 2026-12-12, Q3), the change list and the invite lifetime
        // the Accounts Add form's own field (other admin forms also have a name="email" input)
        expect(html).toMatch(/<form id="acct-add"[\s\S]*?name="email"[^>]*placeholder="email for flag-ready emails \(optional\)"[\s\S]*?<\/form>/);
        expect(html).toContain('A reviewer can grant paid access (any tier) and vote on flags');
        expect(html).toContain('id="t-account-log"');
        expect(html).toContain('good for 14 days');
    });
    test('a reviewer, or the owner without the preview, gets neither', async () => {
        for (const locals of [{ adminUser: JACK, preview: true }, { adminUser: REV, preview: true }, { adminUser: OWNER, preview: false }]) {
            const html = await admin(locals);
            expect(html).not.toContain('data-t="accounts"');
            expect(html).not.toContain('id="acct-add"');
            expect(html).not.toContain('id="t-account-log"');
        }
    });
    test('a UI account gets a Change password link; a secret account does not', async () => {
        expect(await admin({ adminUser: JACK })).toContain('href="/admin/password"');
        expect(await admin({ adminUser: OWNER })).not.toContain('href="/admin/password"');
    });
});

describe('the Customers tab', () => {
    test('the owner gets the tab and its section, with no flag to enable', async () => {
        const html = await admin({ adminUser: OWNER });
        expect(html).toContain('data-t="customers"');
        expect(html).toContain('id="cust-filter"');
        expect(html).toContain('id="t-signins"');
        // and the Queries tab, the owner's too
        expect(html).toContain('data-t="queries"');
        expect(html).toContain('id="q-form"');
        expect(html).toContain('id="t-query"');
    });
    test('a reviewer and the service account get neither', async () => {
        for (const adminUser of [JACK, REV, { user: 'svc:admin', name: 'Service account', role: 'service' }]) {
            const html = await admin({ adminUser, preview: true });
            expect(html).not.toContain('data-t="customers"');
            expect(html).not.toContain('data-t="queries"');
            expect(html).not.toContain('id="q-form"');
            expect(html).not.toContain('id="cust-filter"');
        }
    });
});

describe('the password page', () => {
    test('a pending UI account chooses its password from the invite', async () => {
        const html = await password({ adminPending: JACK });
        expect(html).toContain('Choose your password');
        expect(html).toContain('Temporary password (from your invite)');
        expect(html).toContain('action="/admin/api/password"');
    });
    test('a signed-in UI account changes its password', async () => {
        const html = await password({ adminAuthed: true, adminUser: JACK });
        expect(html).toContain('Change your password');
        expect(html).toContain('Current password');
    });
    test('a secret account is sent to the script', async () => {
        const html = await password({ adminAuthed: true, adminUser: OWNER });
        expect(html).not.toContain('action="/admin/api/password"');
        expect(html).toContain('admin-accounts.ps1');
    });
});
