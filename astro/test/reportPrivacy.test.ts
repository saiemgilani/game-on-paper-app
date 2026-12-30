import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { memKV } from './helpers/memKV';
import { POST } from '../src/pages/api/csp-report';
import { runFlagReadyNotify } from '../src/resources/flagReadyNotify';
import { BASELINE_KEY, FLAG_EVIDENCE_BASE } from '../src/utils/flagReadyNotify';

vi.mock('../src/utils/adminSession', async importOriginal => ({
    ...await importOriginal<typeof import('../src/utils/adminSession')>(),
    parseAdminAccounts: () => ({ accounts: [{ u: 'review', name: 'Reviewer', role: 'owner' }] }),
}));
afterEach(() => { vi.restoreAllMocks(); });

test('both CSP formats drop HTTP userinfo from all three URI fields', async () => {
    const event = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'))['csp-report'];
    const uri = 'https://discard:private@example.org/report?query#fragment';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const payload of [
        { 'csp-report': { ...event, 'document-uri': uri, 'blocked-uri': uri, 'source-file': uri } },
        [{ type: 'csp-violation', url: uri, body: { effectiveDirective: event['effective-directive'], sourceFile: uri, blockedURL: uri } }],
    ]) {
        const request = new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body: JSON.stringify(payload) });
        expect((await POST({ request } as any)).status).toBe(204);
    }
    expect(warn).toHaveBeenCalledTimes(2);
    for (const [line] of warn.mock.calls) {
        expect(line).not.toMatch(/discard|private|query|fragment/);
        const safe = 'https://example.org/report';
        expect(JSON.parse(line.slice('csp-report '.length))).toMatchObject({ page: safe, 'source-file': safe, 'blocked-uri': safe });
    }
});

test('a passing review card cannot distribute images from a private or entitled manifest', async () => {
    const card = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/slate-sorts-2026-12-04.json', import.meta.url), 'utf8'));
    const kv = memKV();
    await kv.put(BASELINE_KEY, JSON.stringify({ flags: {} }));
    const send = vi.fn(async () => true);
    const run = (extra: object) => runFlagReadyNotify({
        kv: kv as unknown as KVNamespace, send, flags: { [card.flag]: 'preview' }, accountsRaw: undefined,
        emailsRaw: JSON.stringify({ review: 'review@example.org' }),
        fetchFn: async url => {
            if (String(url) === FLAG_EVIDENCE_BASE + 'index.json') return Response.json({ flags: { [card.flag]: card } });
            if (String(url) !== FLAG_EVIDENCE_BASE + card.flag + '/evidence.json') throw new Error('unexpected fixture request');
            return Response.json({ ...card, manifest: { ...card.manifest, ...extra } });
        },
    });
    for (const patch of [{ privateShots: true }, { viewer: 'plus' }]) {
        expect((await run(patch)).sent).toBe(0);
        expect([...kv.m.keys()]).toEqual([BASELINE_KEY]);
    }
    expect(send).not.toHaveBeenCalled();
    expect((await run({})).sent).toBe(1);
    expect(send).toHaveBeenCalledOnce();
});
