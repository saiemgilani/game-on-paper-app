import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { apiHeaders, gopStorage, createCollector, rateKey, sendToIngest } from '../src/utils/telemetry';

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
            'X-GOP-Origin': 'k1', 'X-GOP-Client-IP': '67.183.195.118', 'X-GOP-Client-Net': '67.183.195.118',
            'X-GOP-Client-UA': 'ua/1', 'X-GOP-Page': '/game/1',
        });
    });
});

test('rateKey: IPv4 as is, IPv6 cut to its /64, anything odd unchanged', () => {
    expect(rateKey('67.183.195.118')).toBe('67.183.195.118');
    expect(rateKey('2001:db8:aa:bb:1:2:3:4')).toBe('2001:db8:aa:bb::/64');
    expect(rateKey('2001:0db8:00aa:00bb::1')).toBe('2001:db8:aa:bb::/64');
    expect(rateKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(rateKey('2001:db8::1')).toBe(rateKey('2001:db8:0:0:ffff::9'));
    expect(rateKey('::1')).toBe('0:0:0:0::/64');
    expect(rateKey('::ffff:10.1.2.3')).toBe('10.1.2.3');
    expect(rateKey('not:an:ip')).toBe('not:an:ip');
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

test('sendToIngest logs a refused batch instead of dropping it silently', async () => {
    vi.stubGlobal('fetch', async () => new Response('no', { status: 403 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await sendToIngest([{ table: 'client_event', row: {} }], { url: 'https://api.example/gop/ingest', key: 'ik', origin: 'bad' });
    expect(warn).toHaveBeenCalledWith('[gop ingest] 403: 1 events dropped');
    warn.mockRestore();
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
    const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
    // A tripwire, pinned per file: [fetch calls of any kind, apiHeaders( or origin: uses]. A new or removed fetch in
    // one of these files changes the first number: check whether it goes to the API and sends apiHeaders(), then
    // update the pin. python.ts: the two card fetches share one `auth` (7 fetches, 6 uses). espn.ts: three fetches go to
    // ESPN. uptime.ts: one goes to Discord. dailyDigest.ts: one goes to Discord, and its sendToIngest takes `origin`
    // from the cron's env (no getSecret there), so of its three only the digest fetch counts as a use.
    const PINNED: Record<string, [number, number]> = {
        'resources/python.ts': [7, 6], 'resources/espn.ts': [4, 1], 'resources/playoff.ts': [1, 1],
        'resources/uptime.ts': [2, 1], 'pages/admin/api/version.ts': [1, 1], 'pages/admin/api/[name].ts': [1, 1],
        'middleware.ts': [1, 1], 'pages/api/client-log.ts': [1, 1],
        'pages/admin/api/customers.ts': [1, 1], 'resources/signinLog.ts': [1, 1],
        'pages/admin/api/queries.ts': [1, 1], 'resources/dailyDigest.ts': [3, 1],
        'utils/telemetry.ts': [6, 1], // the definitions: sendToIngest, wrappedFetch, timedFetch, apiHeaders
    };
    const seen: Record<string, [number, number]> = {};
    for (const f of files) {
        const s = readFileSync(f, 'utf8');
        if (!s.includes('PYTHON_HTTP_URL') || !/[fF]etch\(|sendToIngest\(/.test(s)) continue;
        const rel = f.slice(join(__dirname, '../src').length + 1).replace(/\\/g, '/');
        seen[rel] = [count(s, /[fF]etch\(|sendToIngest\(/g), count(s, /apiHeaders\(|origin: getSecret\('GOP_ORIGIN_KEY'\)/g)];
    }
    expect(seen).toEqual(PINNED);
});
