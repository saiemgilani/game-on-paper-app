import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { POST } from '../src/pages/api/csp-report';

const report = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'))['csp-report'];

test('Chromium violations retain useful labels without logging arbitrary bare identifiers', async ({ onTestFinished }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => { warn.mockRestore(); });
    const send = async (body: BodyInit) => {
        const request = new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body });
        expect((await POST({ request } as Parameters<typeof POST>[0])).status).toBe(204);
    };
    const payload = JSON.stringify({ 'csp-report': { ...report, 'effective-directive': 'SCRIPT-SRC-ELEM',
        'source-file': 12345, 'document-uri': '/test/\u202eprivate', 'blocked-uri': 'private_id' } });
    const bytes = new TextEncoder().encode(payload);
    bytes[payload.indexOf('private_id')] = 255;
    await send(bytes);
    expect(warn).not.toHaveBeenCalled();
    await send(payload);
    const entry = (i: number) => JSON.parse(warn.mock.calls[i][0].slice('csp-report '.length));
    expect(entry(0)).toMatchObject({ page: '[invalid]', 'source-file': '[invalid]', 'blocked-uri': '[invalid]',
        'effective-directive': 'script-src-elem' });
    const body = { effectiveDirective: report['effective-directive'], blockedURL: 'wasm-eval' };
    await send(JSON.stringify(['blob:moz-extension://hidden', 'https://bad\n.example/path'].map(documentURL => ({
        type: 'csp-violation', url: report['document-uri'], body: { ...body, documentURL },
    }))));
    expect(warn).toHaveBeenCalledTimes(2);
    expect(entry(1)).toMatchObject({ page: report['document-uri'].split('?')[0], 'blocked-uri': 'wasm-eval' });
});
