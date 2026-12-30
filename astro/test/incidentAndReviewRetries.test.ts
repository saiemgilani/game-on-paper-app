import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { memKV } from './helpers/memKV';
import { POST } from '../src/pages/api/csp-report';
import { runFlagReadyNotify, type FlagNotifyDeps } from '../src/resources/flagReadyNotify';
import { BASELINE_KEY, FAILED_BACKOFF_MS, FLAG_EVIDENCE_BASE } from '../src/utils/flagReadyNotify';

vi.mock('../src/utils/adminSession', async importOriginal => ({
    ...await importOriginal<typeof import('../src/utils/adminSession')>(),
    parseAdminAccounts: () => ({ accounts: [{ u: 'review', name: 'Reviewer', role: 'owner' }] }),
}));
afterEach(() => { vi.restoreAllMocks(); });

test('relative report paths cannot place control characters inside a logged page label', async () => {
    const event = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'))['csp-report'];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const control of ['\r\n', '\u0000', '\u001f', '\u007f']) {
        const path = '/report' + control + 'next?private';
        const body = JSON.stringify({ 'csp-report': { ...event, 'document-uri': path, 'source-file': '/ok.js?private' } });
        const request = new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body });
        expect((await POST({ request } as any)).status).toBe(204);
    }
    expect(warn).toHaveBeenCalledTimes(4);
    for (const [line] of warn.mock.calls) {
        expect(JSON.parse(line.slice('csp-report '.length))).toMatchObject({ page: '[invalid]', 'source-file': '/ok.js' });
        expect(line).not.toContain('private');
    }
});

test('retry after an uncertain delivery keeps the original message when the same images are reordered', async () => {
    const card = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/slate-sorts-2026-12-04.json', import.meta.url), 'utf8'));
    const kv = memKV();
    await kv.put(BASELINE_KEY, JSON.stringify({ flags: {} }));
    const attempts: Parameters<FlagNotifyDeps['send']>[0][] = [];
    const run = (now: number) => runFlagReadyNotify({
        kv: kv as unknown as KVNamespace, now, flags: { [card.flag]: 'preview' }, accountsRaw: undefined,
        emailsRaw: JSON.stringify({ review: 'review@example.org' }),
        send: async message => { attempts.push(message); return attempts.length > 1; },
        fetchFn: async url => {
            if (String(url) === FLAG_EVIDENCE_BASE + 'index.json') return Response.json({ flags: { [card.flag]: card } });
            if (String(url) !== FLAG_EVIDENCE_BASE + card.flag + '/evidence.json') throw new Error('unexpected fixture request');
            return Response.json(card);
        },
    });
    const now = Date.now();
    expect((await run(now)).failed).toBe(1);
    card.checks.E5.shots.reverse();
    expect((await run(now + FAILED_BACKOFF_MS)).sent).toBe(1);
    expect(attempts).toHaveLength(2);
    expect(attempts[0].idempotencyKey).toBeTruthy();
    expect(attempts[1]).toEqual(attempts[0]);
});
