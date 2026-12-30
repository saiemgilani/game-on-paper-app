import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { POST } from '../src/pages/api/csp-report';
import { previewUrl, reviewShots } from '../src/utils/flagReadyNotify';

test('the same source stays capped through the exact 60-second boundary', async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => { vi.useRealTimers(); warn.mockRestore(); });
    const body = readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8');
    const post = () => POST({ request: new Request('https://gameonpaper.com/api/csp-report', { method: 'POST', body }) } as any);
    const start = Date.now();
    for (let i = 0; i < 31; i++) await post();
    expect(warn).toHaveBeenCalledTimes(30);
    vi.setSystemTime(start + 60_000);
    await post();
    expect(warn).toHaveBeenCalledTimes(30);
    vi.setSystemTime(start + 60_001);
    await post();
    expect(warn).toHaveBeenCalledTimes(31);
});

test('two different image pairs cannot count as two pages for the same preview URL', async () => {
    const card = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/nba-2026-12-04.json', import.meta.url), 'utf8'));
    const pair = card.checks.E5.shots.slice(0, 2);
    const origin = 'https://gameonpaper.com';
    expect(await reviewShots(card)).toHaveLength(4);
    expect(previewUrl(origin, '/nba?')).toBe(previewUrl(origin, '/nba'));
    const alias = pair.map((s: { path: string }) => ({ ...s, route: '/nba?', path: s.path.replace('/nba/', '/nba_/') }));
    const duplicate = { ...card, manifest: { routes: ['/nba', '/nba?'] },
        checks: { E5: { complete: true, shots: [...pair, ...alias] } } };
    expect(await reviewShots(duplicate)).toBeNull();
});
