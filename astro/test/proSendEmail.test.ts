// sendEmail (resources/pro.ts): its error log never carries an address, even one the 300-character cut runs through,
// and an idempotency key goes to Resend as the Idempotency-Key header (any 409 for it counts as failed).
import { afterEach, describe, expect, test, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ env: { RESEND_API_KEY: 'test-key' }, WorkerEntrypoint: class {} }));

import { redactAddresses, sendEmail } from '../src/resources/pro';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the Resend error log', () => {
    test('redacts every address', () => {
        expect(redactAddresses('to: "reviewer.private@example.com", cc <a.b@c.org>')).toBe('to: "<address>", cc <<address>>');
    });
    test('redacts before it cuts, so no local part is left at the end of the line', async () => {
        const body = `${'x'.repeat(284)} reviewer.private@example.com is not allowed`;
        vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 422 })));
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await sendEmail({ to: 'reviewer.private@example.com', subject: 's', text: 't' })).toBe(false);
        const line = String(err.mock.calls[0][0]);
        expect(line).toContain('[pro email] Resend 422: ');
        expect(line).not.toContain('reviewer.private');
        expect(line).toContain(`${'x'.repeat(284)} <address> is n`);
    });
    test("redacts the envelope's own addresses as written, an apostrophe or a quoted local part included", async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const cases = [
            ["reviewer.private'team@example.com", '"owner.secret"@example.com'],
            ['"jack.secret"@example.com', undefined],
            ['a"b.secret@example.com', undefined],
            // the recipient inside the reply-to: the longer one goes first, so no "private." prefix is left behind
            ['team@example.com', 'private.team@example.com'],
        ] as const;
        // Resend's error bodies are JSON, so a " in the address comes back escaped; the plain-text body repeats it raw
        for (const json of [true, false]) {
            for (const [to, replyTo] of cases) {
                const message = `Invalid \`to\` field: ${to}; reply_to ${replyTo ?? '-'}`;
                const body = json ? JSON.stringify({ statusCode: 422, name: 'validation_error', message }) : message;
                vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 422 })));
                expect(await sendEmail({ to, subject: 's', text: 't', ...(replyTo ? { replyTo } : {}) })).toBe(false);
            }
        }
        const lines = err.mock.calls.map((c) => String(c[0]));
        expect(lines).toHaveLength(8);
        for (const line of lines) expect(line).not.toMatch(/private|secret|a\\?"b/);
        expect(lines[0]).toBe('[pro email] Resend 422: {"statusCode":422,"name":"validation_error","message":"Invalid `to` field: <address>; reply_to <address>"}');
        expect(lines[4]).toBe('[pro email] Resend 422: Invalid `to` field: <address>; reply_to <address>');
    });
});

describe('the Resend request', () => {
    const request = async (msg: Parameters<typeof sendEmail>[0]) => {
        const fetchFn = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{"id":"x"}'));
        vi.stubGlobal('fetch', fetchFn);
        expect(await sendEmail(msg)).toBe(true);
        return new Headers(fetchFn.mock.calls[0][1]!.headers);
    };
    test('an idempotency key is sent as the Idempotency-Key header', async () => {
        const h = await request({ to: 'a@example.com', subject: 's', text: 't', idempotencyKey: 'flag-ready/nba/jack/abc' });
        expect(h.get('Idempotency-Key')).toBe('flag-ready/nba/jack/abc');
        expect(h.get('Authorization')).toBe('Bearer test-key');
    });
    test('without one, no header', async () => {
        expect((await request({ to: 'a@example.com', subject: 's', text: 't' })).has('Idempotency-Key')).toBe(false);
    });
});

describe("a 409 for an idempotency key", () => {
    // Resend's error bodies (resend.com/docs/api-reference/errors)
    const reused = JSON.stringify({ statusCode: 409, name: 'invalid_idempotent_request', message: 'This idempotency key has been used ... but the request body was modified' });
    const running = JSON.stringify({ statusCode: 409, name: 'concurrent_idempotent_requests', message: 'Same idempotency key used while original request is still in progress' });
    const send = async (body: string, idempotencyKey?: string) => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 409 })));
        vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'info').mockImplementation(() => {});
        return sendEmail({ to: 'a@example.com', subject: 's', text: 't', ...(idempotencyKey ? { idempotencyKey } : {}) });
    };
    test('used before with another body, or still running: not sent (Resend does not say a failed request leaves no key)', async () => {
        expect(await send(reused, 'flag-ready/nba/jack/abc')).toBe(false);
        expect(await send(running, 'flag-ready/nba/jack/abc')).toBe(false);
        expect(await send(reused)).toBe(false);
    });
});
