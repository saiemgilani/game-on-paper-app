import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { apiHeaders, gopStorage, createCollector, sendToIngest } from '../src/utils/telemetry';

// nginx on api.gameonpaper.com answers 403 to a call without X-GOP-Origin (ClaudeCowork tools/gop-monitoring),
// so a call site that forgets the key breaks once nginx enforces it.

afterEach(() => vi.unstubAllGlobals());

test('apiHeaders sends the key and the visitor, and nothing when unset outside a request', () => {
    expect(apiHeaders(undefined)).toEqual({});
    expect(apiHeaders('k1')).toEqual({ 'X-GOP-Origin': 'k1' });
    const c = createCollector();
    c.client = { ip: '67.183.195.118', ua: 'ua/1', page: '/game/1' };
    gopStorage.run(c, () => {
        expect(apiHeaders('k1')).toEqual({
            'X-GOP-Origin': 'k1', 'X-GOP-Client-IP': '67.183.195.118', 'X-GOP-Client-UA': 'ua/1', 'X-GOP-Page': '/game/1',
        });
    });
});

test('sendToIngest carries the key only when set', async () => {
    const seen: Record<string, string>[] = [];
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => { seen.push(init.headers as Record<string, string>); return new Response('ok'); });
    const ev = [{ table: 'client_event' as const, row: {} }];
    await sendToIngest(ev, { url: 'https://api.example/gop/ingest', key: 'ik', origin: 'ok1' });
    await sendToIngest(ev, { url: 'https://api.example/gop/ingest', key: 'ik' });
    expect(seen[0]['X-GOP-Origin']).toBe('ok1');
    expect('X-GOP-Origin' in seen[1]).toBe(false);
});

test('every src file that fetches from PYTHON_HTTP_URL sends GOP_ORIGIN_KEY', () => {
    const files: string[] = [];
    const walk = (d: string) => {
        for (const n of readdirSync(d)) {
            const p = join(d, n);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.(ts|astro)$/.test(n)) files.push(p);
        }
    };
    walk(join(__dirname, '../src'));
    const callers = files.filter((f) => { const s = readFileSync(f, 'utf8'); return s.includes('PYTHON_HTTP_URL') && /[fF]etch\(|sendToIngest\(/.test(s); });
    expect(callers.length).toBeGreaterThanOrEqual(8);
    expect(callers.filter((f) => !readFileSync(f, 'utf8').includes('GOP_ORIGIN_KEY'))).toEqual([]);
});
