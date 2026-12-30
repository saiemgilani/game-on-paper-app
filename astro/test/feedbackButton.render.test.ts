import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// The feedback button ('feedback-inbox') is admin-only: the Footer every page shell renders must
// be byte-for-byte the public footer for anyone without an admin session, so the copy Workers
// Caching keeps never carries the button, and the webhook secret never reaches any page.

const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_0123456789-ABCDEFG';
const secrets: Record<string, string | undefined> = { APP_VERSION: 'test', DISCORD_INBOX_WEBHOOK_URL: HOOK };
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));

const PLUS = { tier: 'plus', expires: '2099-01-01T00:00:00Z', email: 'fan@example.com' };
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });

async function footer(locals: Record<string, unknown>) {
    const { default: Footer } = await import('../src/components/Footer.astro');
    return container.renderToString(Footer, { request: new Request('https://gameonpaper.com/game/401856682'), locals: locals as any });
}

describe('the feedback button in the footer', () => {
    test('an anonymous visitor gets no button, no sheet, no script', async () => {
        const html = await footer({});
        expect(html).not.toContain('feedback');
        expect(html).not.toContain('webhooks');
    });

    test('a preview viewer who is not an admin gets none either', async () => {
        const html = await footer({ preview: true });
        expect(html).not.toContain('feedback');
        // and the footer is the one a preview viewer gets today
        expect(html).toBe(await footer({ preview: true, adminAuthed: false }));
    });

    test('an admin with the flag off gets none', async () => {
        expect(await footer({ adminAuthed: true, flagOverrides: { 'feedback-inbox': false } })).not.toContain('feedback');
        expect(await footer({ adminAuthed: true, preview: true, flagOverrides: { 'feedback-inbox': false } })).not.toContain('feedback');
    });

    test('an admin gets it with no preview cookie (the flag is on)', async () => {
        expect(await footer({ adminAuthed: true })).toContain('data-feedback-inbox');
    });

    test('an admin with the flag on gets the button and the sheet, never the secret', async () => {
        const html = await footer({ adminAuthed: true, preview: true });
        expect(html).toContain('data-feedback-inbox');
        expect(html).toContain('<dialog id="feedback-sheet"');
        expect(html).toContain('accept="image/*"');
        for (const label of ['Bug', 'Idea', 'Link', 'Data', 'Question', 'Jack', 'Akshay', 'Saiem']) expect(html).toContain(`>${label}</option>`);
        expect(html).toContain('/admin/api/feedback');
        // site copy rule: a colon, not a dash
        expect(html).toContain(`"Sent: you'll get a reply in #gop-inbox"`);
        expect(html).not.toContain('webhooks');
        expect(html).not.toContain('data-feedback-unconfigured');
    });

    test('unconfigured: the sheet says so and Send is disabled', async () => {
        secrets.DISCORD_INBOX_WEBHOOK_URL = undefined;
        try {
            const html = await footer({ adminAuthed: true, preview: true });
            expect(html).toContain('data-feedback-unconfigured');
            expect(html).toMatch(/data-feedback-submit[^>]*disabled/);
        } finally {
            secrets.DISCORD_INBOX_WEBHOOK_URL = HOOK;
        }
    });

    // ACC-2026-0182: a paying subscriber gets the button on a render made for their entitlement (always no-store)

    test('a subscriber gets the button posting to /account/feedback, with no team picker and never their address', async () => {
        for (const locals of [{ plus: PLUS, preview: true }, { pro: { ...PLUS, tier: 'pro' }, preview: true }]) {
            const html = await footer(locals);
            expect(html).toContain('data-feedback-inbox');
            expect(html).toContain('data-feedback-endpoint="/account/feedback"');
            expect(html).not.toContain('/admin/api/feedback');
            expect(html).not.toContain('id="feedback-from"');
            for (const name of ['Jack', 'Akshay', 'Saiem']) expect(html).not.toContain(`>${name}</option>`);
            expect(html).toContain('email address are attached, so we can reply');
            expect(html).not.toContain('fan@example.com');
            expect(html).not.toContain('webhooks');
        }
    });

    test('an admin who is also a subscriber keeps the team sheet', async () => {
        const html = await footer({ adminAuthed: true, plus: PLUS });
        expect(html).toContain('data-feedback-endpoint="/admin/api/feedback"');
        expect(html).toContain('id="feedback-from"');
    });

    test('a subscriber gets nothing when the flag is off, Plus and Pro are both off for them, or the webhook is unset', async () => {
        expect(await footer({ plus: PLUS, preview: true, flagOverrides: { 'feedback-inbox': false } })).not.toContain('feedback');
        // the NBA cap sheet reads locals.plus whatever the Plus flags say: no button the route would 404
        expect(await footer({ plus: PLUS })).not.toContain('feedback');
        secrets.DISCORD_INBOX_WEBHOOK_URL = undefined;
        try {
            expect(await footer({ plus: PLUS, preview: true })).not.toContain('feedback');
        } finally {
            secrets.DISCORD_INBOX_WEBHOOK_URL = HOOK;
        }
    });

    test('a signed-in reader with no live entitlement gets none', async () => {
        expect(await footer({ plus: null, pro: null })).toBe(await footer({}));
    });

    test('a render made for a subscriber is never shared: the button lives only in no-store renders', async () => {
        const { isPerViewerRender } = await import('../src/middleware');
        for (const locals of [{ plus: PLUS }, { pro: { ...PLUS, tier: 'pro' } }]) {
            expect(isPerViewerRender({ locals }, new URL('https://gameonpaper.com/game/401856682'))).toBe(true);
        }
        expect(isPerViewerRender({ locals: {} }, new URL('https://gameonpaper.com/account'))).toBe(true);
    });
});


describe('feedback delivery', () => {
    test.each([true, false])('protects the draft during submission (team %s)', async (team) => {
        const html = await footer(team ? { adminAuthed: true, preview: true } : { plus: PLUS, preview: true });
        const url = 'https://gameonpaper.com/game/401856682?t=private&admin_view=preview&flags=example#private';
        const { window } = new JSDOM(html, { url, runScripts: 'outside-only' });
        try {
            const doc = window.document;
            const sheet = doc.querySelector<HTMLDialogElement>('#feedback-sheet')!;
            sheet.showModal = vi.fn();
            sheet.open = true;
            sheet.close = vi.fn();
            const form = sheet.querySelector('form')!;
            form.reportValidity = () => true;
            const title = form.querySelector<HTMLInputElement>('[name=title]')!;
            title.value = 'Game clock';
            const send = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ ok: 'false' }))
                .mockResolvedValueOnce(Response.json(null));
            Object.assign(window, { fetch: send });
            window.eval([...doc.scripts].find(s => s.textContent?.includes('gop-feedback-from'))!.textContent!);
            const post = () => form.dispatchEvent(new window.Event('submit', { cancelable: true }));
            post();
            post();
            expect(send).toHaveBeenCalledTimes(1);
            const [path, options] = send.mock.calls[0];
            expect(path).toBe(team ? '/admin/api/feedback?admin_view=preview&flags=example' : '/account/feedback');
            expect(options.referrerPolicy).toBe('no-referrer');
            expect((options.body as FormData).get('page')).toBe(team ? url : url.split('?')[0]);
            const idle = () => vi.waitFor(() => expect(form.getAttribute('aria-busy')).toBe('false'));
            await idle();
            expect(sheet.querySelector('[data-feedback-error]')?.textContent).toMatch(/confirm delivery/);
            expect(doc.activeElement).toBe(sheet.querySelector('[data-feedback-submit]'));
            post();
            await idle();
            expect(title.value).toBe('Game clock');
            expect(sheet.close).not.toHaveBeenCalled();
            send.mockResolvedValueOnce(Response.json({ ok: true }));
            post();
            await idle();
            expect(sheet.close).toHaveBeenCalledOnce();
            expect(title.value).toBe('');
        } finally {
            window.close();
        }
    });
});
