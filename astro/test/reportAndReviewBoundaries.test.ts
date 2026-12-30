import { readFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { slug } from '../scripts/lib/evidence-shot.mjs';
import { POST } from '../src/pages/api/csp-report';
import { reviewShots } from '../src/utils/flagReadyNotify';

test('CSP limits bytes even when a stream splits one multibyte character', async ({ onTestFinished }) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    onTestFinished(() => { warn.mockRestore(); });
    const report = JSON.parse(readFileSync(new URL('./fixtures/csp-chromium-report.json', import.meta.url), 'utf8'));
    const raw = new TextEncoder().encode(JSON.stringify({ ...report, ignored: '€' }));
    const split = raw.lastIndexOf(0xe2) + 1;
    const padding = new Uint8Array(8192 - raw.length).fill(32);
    const send = (extra: boolean, cancel = vi.fn()) => {
        const body = new ReadableStream({ start(controller) {
            controller.enqueue(raw.slice(0, split));
            controller.enqueue(raw.slice(split));
            controller.enqueue(padding);
            if (extra) controller.enqueue(new Uint8Array([32]));
            else controller.close();
        }, cancel });
        return POST({ request: { headers: new Headers(), body } } as any);
    };
    expect((await send(false)).status).toBe(204);
    const cancel = vi.fn();
    expect((await send(true, cancel)).status).toBe(413);
    expect(cancel).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
});

test('a preview filename matching a dot-segment path cannot stand for the page after normalization', async () => {
    const card = JSON.parse(readFileSync(new URL('./fixtures/flag-evidence/slate-sorts-2026-12-04.json', import.meta.url), 'utf8'));
    const pair = card.checks.E5.shots.slice(0, 2);
    const check = (route: string) => {
        const shots = pair.map((s: { path: string }) => ({ ...s, route, path: s.path.replace('/home/', '/' + slug(route) + '/') }));
        return reviewShots({ ...card, manifest: { routes: [route] }, checks: { E5: { complete: true, shots } } });
    };
    for (const route of ['/team/../game', '/team/./game', '/team/%2e%2E/game', '/team/.%2e/game']) {
        expect(await check(route)).toBeNull();
    }
    expect(await check('/team/game?from=/a/../b')).toHaveLength(2);
});
