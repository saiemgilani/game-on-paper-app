import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { POST } from '../src/pages/api/csp-report';
import { reviewShots } from '../src/utils/flagReadyNotify';

test('relative CSP paths cannot smuggle a network authority through URL separators', async ({ onTestFinished }) => {
    const report = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => { warn.mockRestore(); });
    for (const separator of ['\\', '\t/', '\r\n/']) {
        const path = '/' + separator + 'discard:private@example.org/path?query';
        const body = JSON.stringify({ 'csp-report': { ...report['csp-report'], 'document-uri': path,
            'blocked-uri': '/public.js?query', 'source-file': path } });
        const request = new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body });
        expect((await POST({ request } as any)).status).toBe(204);
    }
    expect(warn).toHaveBeenCalledTimes(3);
    for (const [line] of warn.mock.calls) {
        expect(line).not.toMatch(/discard|private|query/);
        expect(JSON.parse(line.slice('csp-report '.length))).toMatchObject({
            page: '[invalid]', 'source-file': '[invalid]', 'blocked-uri': '/public.js',
        });
    }
});

test('a valid image pair cannot hide a contradictory extra preview entry', async () => {
    const card = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/slate-sorts-2026-12-04.json', import.meta.url), 'utf8'));
    const checks = card.checks;
    const { shots } = checks.E5;
    const extra = (patch: object) => reviewShots({ ...card, checks: { ...checks, E5: { ...checks.E5,
        shots: [...shots, { ...shots[0], ...patch }] } } });
    expect(await reviewShots(card)).toHaveLength(6);
    for (const patch of [{ device: 'desktop' }, { path: null }, { route: '/unlisted' }]) {
        expect(await extra(patch)).toBeNull();
    }
});
