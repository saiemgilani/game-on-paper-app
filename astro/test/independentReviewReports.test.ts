import { readFileSync } from 'node:fs';
import { afterEach, expect, test, vi } from 'vitest';
import { memKV } from './helpers/memKV';
import { POST } from '../src/pages/api/csp-report';
import { runFlagReadyNotify } from '../src/resources/flagReadyNotify';
import { BASELINE_KEY, FLAG_EVIDENCE_BASE, notifyKey, pendingKey } from '../src/utils/flagReadyNotify';

vi.mock('../src/utils/adminSession', async importOriginal => ({
    ...await importOriginal<typeof import('../src/utils/adminSession')>(),
    parseAdminAccounts: () => ({ accounts: [{ u: 'review', name: 'Reviewer', role: 'owner' }] }),
}));
afterEach(() => { vi.restoreAllMocks(); });

test('an extension name appearing later in a normal HTTPS URL does not suppress the incident', async () => {
    const report = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const separator of ['/', '?from=', '#']) {
        report['csp-report']['blocked-uri'] = 'https://example.org/file' + separator + 'moz-extension://browser';
        const request = new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body: JSON.stringify(report) });
        expect((await POST({ request } as any)).status).toBe(204);
    }
    expect(warn.mock.calls.map(([line]) => JSON.parse(line.slice('csp-report '.length))['blocked-uri'])).toEqual([
        'https://example.org/file/moz-extension://browser', 'https://example.org/file', 'https://example.org/file',
    ]);
});

test('an incomplete first review leaves the single delivery slot for the second captured card', async () => {
    const load = (flag: string) => JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/' + flag + '-2026-12-04.json', import.meta.url), 'utf8'));
    const first = load('slate-sorts'), next = load('nba');
    const cards = { [first.flag]: first, [next.flag]: next };
    first.checks.E5.shots.shift();
    const kv = memKV();
    await kv.put(BASELINE_KEY, JSON.stringify({ flags: {} }));
    const sent: string[] = [];
    const result = await runFlagReadyNotify({
        kv: kv as unknown as KVNamespace, maxEmails: 1, flags: { [first.flag]: 'preview', [next.flag]: 'preview' },
        accountsRaw: undefined, emailsRaw: JSON.stringify({ review: 'review@example.org' }),
        send: async mail => { sent.push(mail.text); return true; },
        fetchFn: async url => {
            if (String(url) === FLAG_EVIDENCE_BASE + 'index.json') return Response.json({ flags: cards });
            for (const card of [first, next]) {
                if (String(url) === FLAG_EVIDENCE_BASE + card.flag + '/evidence.json') return Response.json(card);
            }
            throw new Error('unexpected fixture request');
        },
    });
    expect(result).toMatchObject({ ready: 2, sent: 1, failed: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('/preview/nba/teams');
    expect([...kv.m.keys()]).toEqual([BASELINE_KEY, pendingKey(next.flag, 'review', next.verdict_digest), notifyKey(next.flag, 'review')]);
});
