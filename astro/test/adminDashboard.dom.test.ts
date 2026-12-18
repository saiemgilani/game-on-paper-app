import { JSDOM } from 'jsdom';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../src/admin/api';

afterEach(() => vi.unstubAllGlobals());

test('traffic renders an empty day, escapes route names and preserves the last good rows on a bad read', async () => {
    const { window } = new JSDOM('<table id="t-routes"></table><table id="t-ips"></table><div id="t-vitals"></div>');
    vi.stubGlobal('document', window.document);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { refreshTraffic } = await import('../src/admin/tabs/activity');
    const traffic = { routes: [], ips: [], vitals: [] };
    fetch.mockResolvedValueOnce(Response.json(traffic));
    await refreshTraffic();
    expect(fetch).toHaveBeenCalledWith('/admin/api/traffic', undefined);
    expect(document.getElementById('t-vitals')?.textContent).toContain('no vitals yet');
    fetch.mockResolvedValueOnce(Response.json({
        ...traffic,
        routes: [{ route_pattern: '/<script>', n: 17, p95: null }],
        vitals: [{ name: 'CLS', p75: 0.03 }],
    }));
    await refreshTraffic();
    const routes = document.getElementById('t-routes')!;
    expect(routes.querySelector('script')).toBeNull();
    expect(routes.textContent).toContain('/<script>');
    expect(document.getElementById('t-vitals')?.textContent).toContain('0.030');
    const saved = routes.innerHTML;
    fetch.mockResolvedValueOnce(Response.json({ ...traffic, routes: [{}] }));
    await expect(refreshTraffic()).rejects.toThrow();
    expect(routes.innerHTML).toBe(saved);
    window.close();
});

test('an HTTP failure takes precedence over a valid response body', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ enabled: false }, { status: 503 }));
    await expect(api('preview')).rejects.toThrow('Admin preview returned 503');
});
