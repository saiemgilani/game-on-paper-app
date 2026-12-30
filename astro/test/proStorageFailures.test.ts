import { JSDOM } from 'jsdom';
import { afterEach, expect, test, vi } from 'vitest';
import { reserveRead } from '../src/resources/seasonReadReservation';
import { POST } from '../src/pages/pro/board';
import { refreshCustomers } from '../src/utils/adminCustomersTab';
import { memEnv, PRO_BUCKET, SESSION } from './helpers/memKV';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
    delete memEnv.PRO_DIGEST_ENABLED;
});

test('two new claims racing a full shard can reuse exactly one expired entry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.now();
    const path = 'quota/season-read/ab.json';
    const id = (n: number) => 'ab' + n.toString(16).padStart(62, '0');
    const claims = Object.fromEntries(Array.from({ length: 256 }, (_, i) => [id(i), i ? now + 5000 : now]));
    await PRO_BUCKET.put(path, JSON.stringify(claims));
    const bucket = PRO_BUCKET as unknown as R2Bucket;
    const result = await Promise.all([256, 257].map(n => reserveRead(bucket, id(n), 20)));
    expect(result.filter(Boolean)).toHaveLength(1);
    const stored = JSON.parse(PRO_BUCKET.m.get(path)!.v);
    delete claims[id(0)];
    expect(stored).toEqual({ ...claims, [id(result[0] ? 256 : 257)]: now + 20000 });
});

test('legacy seat rows and their warning use the same active add-on set', async ({ onTestFinished }) => {
    const { window } = new JSDOM('<p id="seat-note"></p><table id="t-seats"></table>');
    onTestFinished(() => { window.close(); });
    vi.stubGlobal('document', window.document);
    const row = { tier: 'program', contract: 'State', team: 'A', expires: '2099-01-01', live: true };
    const seats = [
        { ...row, email: 'a@example.org', addons: ['portal', 'dossier'] },
        { ...row, email: 'b@example.org', addons: ['dossier', 'retired', 'portal', 'portal'] },
        { ...row, email: 'c@example.org', addons: ['portal'], live: false, expires: '2020-01-01' },
        { ...row, email: 'd@example.org' },
    ];
    vi.stubGlobal('fetch', async () => Response.json({ ok: true, seats, rows: [], page: 1, pages: 1 }));
    await refreshCustomers(true);
    expect(window.document.getElementById('seat-note')!.textContent).not.toContain('different add-ons');
    const cells = window.document.querySelectorAll('#t-seats tbody tr td:last-child');
    expect(Array.from(cells, c => c.textContent)).toEqual(['portal, dossier', 'portal, dossier', '—', 'Unknown']);
});

test.each(['filters', 'clear-filters'])('a lost %s receipt asks the subscriber to check saved state', async action => {
    memEnv.PRO_DIGEST_ENABLED = '1';
    const pro = { email: 'local@example.org', tier: 'pro', addons: ['portal'] };
    const key = 'pro:filters:' + pro.email;
    await SESSION.put(key, JSON.stringify({ pos: 'WR' }));
    const store = SESSION.put.bind(SESSION);
    const clear = SESSION.delete.bind(SESSION);
    const failure = new Error('private storage details');
    const put = vi.spyOn(SESSION, 'put').mockImplementationOnce(async (...args) => { await store(...args); throw failure; });
    const del = vi.spyOn(SESSION, 'delete').mockImplementationOnce(async name => { await clear(name); throw failure; });
    const body = new URLSearchParams({ action, pos: 'QB' });
    const request = new Request('https://gameonpaper.com/pro/board', { method: 'POST', body });
    const response = await POST({ request, locals: { pro } } as any);
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.has('Location')).toBe(false);
    const text = await response.text();
    expect(text).toContain('Reload the portal board');
    expect(text).not.toContain('private');
    expect(put.mock.calls.length + del.mock.calls.length).toBe(1);
    expect(await SESSION.get(key, 'json')).toEqual(action === 'filters' ? { pos: 'QB' } : null);
});
