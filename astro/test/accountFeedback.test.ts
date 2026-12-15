import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// POST /account/feedback ('feedback-inbox', ACC-2026-0182): a paying subscriber's report, filed in #gop-inbox with
// their own signed-in address as the sender (never a name the form picks), past the same checks as the team's.

const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_0123456789-ABCDEFG';
const secrets: Record<string, string | undefined> = {};
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
const kv = new Map<string, string>();
vi.mock('cloudflare:workers', () => ({
    env: { ESPN_API_CACHE: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); } } },
}));
let viewer: { tier: string; expires: string; email: string } | null = null;
let viewerFails = false;
vi.mock('../src/resources/pro', () => ({
    plusViewer: async () => { if (viewerFails) throw new Error('kv down'); return viewer; },
}));

import { POST } from '../src/pages/account/feedback';

function form(over: Record<string, string> = {}): FormData {
    const fd = new FormData();
    const fields = { type: 'idea', title: 'Sort the board by EPA', message: 'A sort on the season board would help.', page: 'https://gameonpaper.com/plus', viewport: '390x844', ...over };
    for (const [k, v] of Object.entries(fields)) fd.append(k, v);
    return fd;
}
async function post(locals: Record<string, unknown> = {}, body: FormData = form(), headers: Record<string, string> = {}) {
    const request = new Request('https://gameonpaper.com/account/feedback', { method: 'POST', body, headers: { cookie: 'gop_pro=x', ...headers } });
    const res = await (POST as any)({ locals: { preview: true, ...locals }, request });
    return { res, json: await res.json() };
}
const sentPayload = (fetchMock: ReturnType<typeof vi.fn>) => JSON.parse((fetchMock.mock.calls[0][1].body as FormData).get('payload_json') as string);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    kv.clear();
    viewer = { tier: 'plus', expires: '2099-01-01T00:00:00Z', email: 'fan@example.com' };
    viewerFails = false;
    secrets.DISCORD_INBOX_WEBHOOK_URL = HOOK;
    fetchMock = vi.fn(async () => new Response('{"id":"1","channel_id":"2"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('who may post', () => {
    test('a subscriber posts; the sender is their address, whatever the form says', async () => {
        const { res, json } = await post({}, form({ from: 'Saiem' }));
        expect(res.status).toBe(200);
        expect(json.ok).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(String(fetchMock.mock.calls[0][0])).toBe(`${HOOK}?wait=true`);
        const content = sentPayload(fetchMock).content as string;
        expect(content).toContain('From: fan@example.com (customer, plus)');
        expect(content).not.toContain('Saiem');
        expect(res.headers.get('cache-control')).toBe('no-store');
    });

    test("a subscriber's page goes without its query string (a /pro/auth?t= link is a live token)", async () => {
        const { res } = await post({}, form({ page: 'https://gameonpaper.com/pro/auth?t=abc123#top' }));
        expect(res.status).toBe(200);
        const content = sentPayload(fetchMock).content as string;
        expect(content).toContain('Page: <https://gameonpaper.com/pro/auth>');
        expect(content).not.toContain('abc123');
    });

    test('signed out or lapsed: 401, nothing sent', async () => {
        viewer = null;
        const { res } = await post();
        expect(res.status).toBe(401);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('an entitlement read that fails reads as none: 401, not a 500', async () => {
        viewerFails = true;
        expect((await post()).res.status).toBe(401);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('the flag off: 404, nothing sent', async () => {
        const { res } = await post({ flagOverrides: { 'feedback-inbox': false } });
        expect(res.status).toBe(404);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('a cross-site Origin: 403, nothing sent', async () => {
        const { res } = await post({}, form(), { origin: 'https://evil.example' });
        expect(res.status).toBe(403);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    test('no webhook: 503 that names no secret', async () => {
        secrets.DISCORD_INBOX_WEBHOOK_URL = undefined;
        const { res, json } = await post();
        expect(res.status).toBe(503);
        expect(json.error).not.toMatch(/DISCORD|webhook/i);
    });
});

describe('limits and failures', () => {
    test('10 reports per address per window, then 429', async () => {
        for (let i = 0; i < 10; i++) expect((await post()).res.status).toBe(200);
        const { res } = await post();
        expect(res.status).toBe(429);
        expect(fetchMock).toHaveBeenCalledTimes(10);
    });

    test("Discord's refusal reaches the subscriber without Discord's detail or the channel's name", async () => {
        fetchMock.mockImplementation(async () => new Response('{"code":50035,"message":"Invalid Form Body","errors":{}}', { status: 400 }));
        const { res, json } = await post();
        expect(res.status).toBe(502);
        expect(json.error).not.toMatch(/Discord|gop-inbox|50035/);
    });
});
