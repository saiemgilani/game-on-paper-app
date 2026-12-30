import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { slug } from '../scripts/lib/evidence-shot.mjs';
import { POST } from '../src/pages/api/csp-report';
import { previewUrl, reviewShots } from '../src/utils/flagReadyNotify';

test('a malformed document field falls back to a sanitized Reporting API envelope', async ({ onTestFinished }) => {
    const report = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'))['csp-report'];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => { warn.mockRestore(); });
    const send = async (documentURL: unknown) => {
        const body = JSON.stringify([{ type: 'csp-violation', url: report['document-uri'],
            body: { documentURL, effectiveDirective: report['effective-directive'], blockedURL: report['blocked-uri'] } }]);
        const request = new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body });
        expect((await POST({ request } as any)).status).toBe(204);
    };
    for (const field of [{ data: 'sensitive' }, 123, '   ']) await send(field);
    await send('moz-extension://example');
    expect(warn).toHaveBeenCalledTimes(3);
    for (const [line] of warn.mock.calls) {
        expect(line).not.toMatch(/sensitive|trial|private/);
        expect(JSON.parse(line.slice('csp-report '.length)).page).toBe(report['document-uri'].split('?')[0]);
    }
});

test('line breaks and backslashes cannot turn a captured screenshot label into a different preview link', async () => {
    const card = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/nba-2026-12-04.json', import.meta.url), 'utf8'));
    const pair = card.checks.E5.shots.slice(0, 2);
    const check = (route: string) => {
        const shots = pair.map((s: { path: string }) => ({ ...s, route, path: s.path.replace('/nba/', '/' + slug(route) + '/') }));
        return reviewShots({ ...card, manifest: { routes: [route] }, checks: { E5: { complete: true, shots } } });
    };
    expect(await check('/nba')).toHaveLength(2);
    for (const route of ['/nba\\teams', '/nb\na', '/nba?view=team\r\nextra', '/nb\ta']) {
        expect(previewUrl('https://gameonpaper.com', route)).toBeNull();
        expect(await check(route)).toBeNull();
    }
});

test('admin comparisons keep verified public and preview shots paired on partial captures', async () => {
    const { adminShots } = await import('../src/utils/flagReadyNotify');
    const card = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/nba-2026-12-04.json', import.meta.url), 'utf8'));
    const [phone, desk, beforePhone, beforeDesk] = card.checks.E5.shots;
    const view = (shots: unknown[], extra = {}) => adminShots({ ...card, ...extra, checks: { E5: { shots } } }, ['/nba']);
    expect(await view([desk, phone, beforeDesk, beforePhone])).toEqual([beforePhone, phone, beforeDesk, desk]);
    expect(await view([phone, phone, desk, beforeDesk])).toEqual([beforeDesk, desk]);
    for (const change of [{ device: 'desktop' }, { route: '/wnba' }, { surface: 'public' }, { path: 'shots/nba/preview-mobile.jpg' }]) {
        expect(await view([null, { ...phone, ...change }, desk])).toEqual([desk]);
    }
    for (const manifest of [{ viewer: 'plus' }, { privateShots: true }]) {
        expect(await view([phone, desk], { manifest })).toEqual([]);
    }
});

test('one remaining admin image still needs the suffix for a shared route stem', async () => {
    const { adminShots } = await import('../src/utils/flagReadyNotify');
    const routes = ['/a/b', '/a-b'];
    const view = (suffix: string) => {
        const phone = { route: routes[0], surface: 'preview', device: 'mobile', path: 'shots/a-b' + suffix + '/preview-mobile.jpg' };
        return adminShots({ method: 'production-preview', manifest: { routes }, checks: { E5: { shots: [phone] } } }, routes);
    };
    expect(await view('')).toEqual([]);
    expect(await view('_71b7c48b')).toEqual([]);
    expect(await view('_a51458f8')).toHaveLength(1);
});
