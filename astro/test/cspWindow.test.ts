import { expect, test, vi } from 'vitest';
import { summarizeCsp } from '../scripts/cspWindow';
import { POST } from '../src/pages/api/csp-report';
import { CSP_POLICY, EMBED_CSP_POLICY } from '../src/utils/securityHeaders';

const end = '2026-01-08';
const week = () => Array.from({ length: 7 }, (_, i) => ({
    date: '2026-01-0' + (i + 1), complete: true, messages: [] as string[],
}));

test('only seven complete distinct days with no samples are quiet, never an enforcement decision', () => {
    const days = week();
    expect(summarizeCsp(days, end)).toMatchObject({ status: 'quiet', enforcementAuthorized: false });
    expect(summarizeCsp(days.slice(1), end)).toMatchObject({ status: 'incomplete', missingDays: 1 });
    days[0].complete = false;
    expect(summarizeCsp(days, end).status).toBe('incomplete');
    expect(() => summarizeCsp([...days.slice(1), days[1]], end)).toThrow();
    expect(() => summarizeCsp(days, end, Date.parse(end) - 1)).toThrow();
    expect(() => summarizeCsp(days, '2026-02-30')).toThrow();
});

test('aggregate actual sanitized Worker messages, retaining uncertainty without copying paths', async () => {
    const days = week();
    const messages = days[1].messages;
    const log = vi.spyOn(console, 'warn').mockImplementation((message) => { messages.push(message); });
    const submit = async (body: unknown) => {
        const request = new Request('https://fixture.invalid/api/csp-report', {
            method: 'POST', body: JSON.stringify(body), headers: { 'cf-connecting-ip': '192.0.2.41' },
        });
        await POST({ request } as Parameters<typeof POST>[0]);
    };
    try {
        await submit({ 'csp-report': { 'original-policy': CSP_POLICY, 'violated-directive': 'script-src',
            disposition: 'report', 'document-uri': 'https://fixture.invalid/private' } });
        const report = (originalPolicy?: string, disposition?: string) => ({
            type: 'csp-violation', body: { originalPolicy, disposition, effectiveDirective: 'img-src' },
        });
        await submit([report(EMBED_CSP_POLICY, 'enforce')]);
        await submit([report('default-src none'), report(CSP_POLICY, 'report')]);
        await submit([report()]);
        await submit([report(CSP_POLICY)]);
    } finally {
        log.mockRestore();
    }
    expect(messages).toHaveLength(5);
    messages.push('csp-report {', 'csp-report {"policy":"current"}', 'untrusted private text');
    for (const message of messages) {
        const isolated = week();
        isolated[2].messages.push(message);
        expect(summarizeCsp(isolated, end, Date.parse(end)).status).toBe('investigate');
    }
    const result = summarizeCsp(days, end);
    expect(result).toEqual({ status: 'investigate', enforcementAuthorized: false, missingDays: 0,
        counts: { currentReport: 1, currentEnforce: 1, currentUnknown: 1, other: 1, unlabelled: 1, invalid: 3 } });
    expect(JSON.stringify(result)).not.toMatch(/private|fixture|script-src/);
});
