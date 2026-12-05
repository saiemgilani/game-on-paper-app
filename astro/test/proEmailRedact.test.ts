// sendEmail's error log (resources/pro.ts) never carries an address, even one the 300-character cut runs through.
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
});
