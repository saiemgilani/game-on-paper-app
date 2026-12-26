import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { JSDOM } from 'jsdom';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// /report-error ('data-error-report', ACC-2026-0614): a reader's report of a wrong number, filed in the feedback forum
// as public and unverified, past the limits a public form needs.

const HOOK = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_0123456789-ABCDEFG';
const h = vi.hoisted(() => ({ secrets: {} as Record<string, string | undefined>, env: {} as Record<string, unknown>, slot: 'taken', released: 0 }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => h.secrets[k] }));
vi.mock('cloudflare:workers', () => ({ env: h.env }));
vi.mock('../src/resources/pro', async (real) => ({ ...await real<object>(), claimDataReportSlot: async () => h.slot, releaseDataReportSlot: async () => { h.released++; } }));

import { dataReport, readDataReport, reportedPage, DATA_REPORT_FIELDS } from '../src/utils/dataReport';
import { discordPayload } from '../src/utils/feedback';
import { prepareDataReport, type DataReportPrep } from '../src/routes/dataReport';

const ORIGIN = 'https://gameonpaper.com';
const good = { page: '/nfl/team/12?season=2025', wrong: 'EPA per play says 0.41', right: '0.14', source: 'https://example.com/box' };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    h.secrets = { DISCORD_INBOX_WEBHOOK_URL: HOOK };
    for (const k of Object.keys(h.env)) delete h.env[k];
    h.slot = 'taken'; h.released = 0;
    fetchMock = vi.fn(async () => new Response('{"id":"1","channel_id":"2"}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

const post = (over: Record<string, string> = {}, headers: Record<string, string> = {}) => new Request(`${ORIGIN}/report-error`, {
    method: 'POST', body: new URLSearchParams({ ...good, ...over }), headers: { 'cf-connecting-ip': '203.0.113.9', 'user-agent': 'SecretBrowser/1', ...headers },
});
const run = async (request: Request, preview = true) => {
    const response = { headers: new Headers(), status: 200 };
    const out = await prepareDataReport({ request, response, locals: { preview }, url: new URL(request.url) } as any);
    return { out, prep: out as DataReportPrep, headers: response.headers };
};
const payload = () => JSON.parse((fetchMock.mock.calls[0][1].body as FormData).get('payload_json') as string);

describe('the page a reader names', () => {
    test.each([
        ['/nfl/team/12?season=2025', `${ORIGIN}/nfl/team/12?season=2025`],
        ['gameonpaper.com/game/401', `${ORIGIN}/game/401`],
        ['https://www.gameonpaper.com/game/401#wp', `${ORIGIN}/game/401`],
        ['https://gameonpaper.com/preview/nba', `${ORIGIN}/nba`],
        ['/pro/auth?t=token', `${ORIGIN}/pro/auth`],
        ['/preview/account?email=a@example.com', `${ORIGIN}/account`],
        ['/leaders?season=2025&preview_key=abc&sort=pass_epa', `${ORIGIN}/leaders?season=2025&sort=pass_epa`],
        ['/players?q=a@example.com&x=0123456789abcdef0123456789abcdef&pos=QB', `${ORIGIN}/players?pos=QB`],
        ['/players?ask=best+defenses+since+2015&sig=ab12', `${ORIGIN}/players?ask=best+defenses+since+2015`],
    ])('%s', (raw, url) => { expect(reportedPage(raw, ORIGIN)).toBe(url); });
    test.each(['', 'the Ohio State page', 'https://example.com/game/1', '//example.com/x', '/\\example.com', 'https://gameonpaper.com.example.com/', 'https://a:b@gameonpaper.com/x', 'javascript:alert(1)'])(
        'refused: %s', (raw) => { expect(reportedPage(raw, ORIGIN)).toBeNull(); });
    test('a local or preview deploy takes its own pages', () => {
        expect(reportedPage('/teams', 'http://localhost:4321')).toBe('http://localhost:4321/teams');
    });
});

describe('the report', () => {
    test('says it is unverified, and shows the words as plain text whatever is in them', () => {
        const { values, page } = readDataReport((k) => ({ ...good, wrong: '``` @everyone [x](https://evil.example)' } as Record<string, string>)[k], ORIGIN);
        const p = discordPayload(dataReport(values, page)) as { content: string; thread_name: string; allowed_mentions: object };
        expect(p.thread_name).toBe('Data error: /nfl/team/12');
        expect(p.content).toContain('Public report, not checked.');
        expect(p.content).toContain('From: Visitor (public form, unverified)');
        expect(p.content.match(/```/g)).toHaveLength(2);
        expect(p.content.indexOf('evil.example')).toBeLessThan(p.content.lastIndexOf('```'));
        expect(p.allowed_mentions).toEqual({ parse: [] });
    });
    test('every field at its longest still closes the block inside one Discord message', () => {
        const long = Object.fromEntries(Object.entries(DATA_REPORT_FIELDS).map(([k, n]) => [k, k === 'page' ? `/${'p'.repeat(n - 1)}` : 'w'.repeat(n + 50)]));
        const { values, page } = readDataReport((k) => long[k], ORIGIN);
        const { content } = discordPayload(dataReport(values, page)) as { content: string };
        expect(content.length).toBeLessThanOrEqual(2000);
        expect(content.match(/```/g)).toHaveLength(2);
        expect(content).not.toContain('…');
    });
});

describe('POST /report-error', () => {
    test('files a data report with nothing about the sender, never cached or indexed', async () => {
        const { prep, headers } = await run(post());
        expect(prep.state).toBe('sent');
        expect(headers.get('cache-control')).toBe('no-store');
        expect(headers.get('x-robots-tag')).toBe('noindex');
        expect(String(fetchMock.mock.calls[0][0])).toBe(`${HOOK}?wait=true`);
        const { content } = payload();
        expect(content).toContain('Looks wrong: EPA per play says 0.41\nShould be: 0.14\nSource: https://example.com/box');
        expect(content).not.toMatch(/SecretBrowser|203\.0\.113\.9|User agent/);
    });
    test('a mistake sends nothing and keeps what was typed', async () => {
        const { prep } = await run(post({ page: 'https://example.com' }));
        expect(prep.state).toEqual({ invalid: 'Give the address of a page on this site.' });
        expect(prep.values).toEqual({ ...good, page: 'https://example.com' });
        expect((await run(post({ wrong: '  ' }))).prep.state).toEqual({ invalid: 'Say which number looks wrong.' });
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test('a filled hidden field is dropped quietly', async () => {
        expect((await run(post({ website: 'bot' }))).prep.state).toBe('sent');
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test('another site cannot post it', async () => {
        const { out } = await run(post({}, { origin: 'https://example.com' }));
        expect((out as Response).status).toBe(403);
    });
    test('the per-IP limit answers before the body is read; a broken limiter lets it through', async () => {
        const keys: string[] = [];
        h.env.DATA_REPORT_RATE = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } };
        const req = post({}, { 'cf-connecting-ip': '2001:db8:1:2::1' });
        const { out } = await run(req);
        expect((out as Response).status).toBe(429);
        expect((out as Response).headers.get('retry-after')).toBe('60');
        expect(req.bodyUsed).toBe(false);
        expect(keys).toEqual(['data-report:2001:db8:1:2::/64']);
        h.env.DATA_REPORT_RATE = { limit: async () => { throw new Error('down'); } };
        expect((await run(post())).prep.state).toBe('sent');
    });
    test('over 16 KB: 413', async () => {
        expect(((await run(post({ wrong: 'x'.repeat(17_000) }))).out as Response).status).toBe(413);
    });
    test('the day is full, no person check, no webhook: nothing sent, and the form says why', async () => {
        h.slot = 'spent';
        expect((await run(post())).prep).toMatchObject({ state: 'full', values: good });
        h.slot = 'busy';  // a burst: the day is not full, so the form says to try again
        expect((await run(post())).prep.state).toBe('failed');
        h.slot = 'taken';
        h.secrets.TURNSTILE_SITE_KEY = 'site'; h.secrets.TURNSTILE_SECRET_KEY = 'secret';
        expect((await run(post())).prep.state).toBe('human');
        h.secrets = {};
        expect((await run(post())).prep.state).toBe('failed');
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test("without Turnstile's keys only a preview viewer can send one", async () => {
        expect((await run(post(), false)).prep.state).toBe('failed');
        expect(fetchMock).not.toHaveBeenCalled();
        expect((await run(post())).prep.state).toBe('sent');
    });
    test('Discord refusing or not answering is told apart, and only a refusal gives the slot back', async () => {
        fetchMock.mockImplementation(async () => new Response('{}', { status: 500 }));
        expect((await run(post())).prep.state).toBe('failed');
        expect(h.released).toBe(1);
        fetchMock.mockImplementation(async () => { throw new Error('timeout'); });
        expect((await run(post())).prep.state).toBe('unsure');
        expect(h.released).toBe(1);
    });
});

describe('the page and its link', () => {
    const selectors = FLAG_EVIDENCE['data-error-report'].selectors!;
    const footer = async (locals: object) => (await AstroContainer.create())
        .renderToString((await import('../src/components/Footer.astro')).default, { locals: { league: 'nfl', ...locals } as any });
    test('the footer links it only while the flag is on', async () => {
        const html = await footer({ preview: true });
        expect(html).toContain('href="/report-error"');
        const links = JSDOM.fragment(html);
        expect(links.querySelector(selectors['/teams'])).not.toBeNull();
        expect(links.querySelector(selectors['/report-error'])).toBeNull();
        const off = await footer({ preview: true, flagOverrides: { 'data-error-report': false } });
        expect(off).not.toContain('report-error');
    }, 60_000);
    test('the form, and a refused post with the words still in it', async () => {
        const { default: Page } = await import('../src/pages/report-error.astro');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const locals = { league: 'cfb', preview: true } as any;
        const fresh = await container.renderToString(Page, { request: new Request(`${ORIGIN}/report-error`), locals });
        expect(fresh).toContain('data-flag="data-error-report"');
        expect(JSDOM.fragment(fresh).querySelector(selectors['/report-error'])).not.toBeNull();
        for (const name of [...Object.keys(DATA_REPORT_FIELDS), 'website']) expect(fresh).toContain(`name="${name}"`);
        expect(fresh).not.toContain('report-problem');
        const refused = await container.renderToString(Page, { request: post({ page: 'nowhere', wrong: '<b>0.41</b>' }), locals });
        expect(refused).toContain('id="report-problem"');
        expect(refused).toContain('value="nowhere"');
        expect(refused).toContain('&lt;b&gt;0.41&lt;/b&gt;</textarea>');
        const sent = await container.renderToString(Page, { request: post(), locals });
        expect(sent).toContain('id="report-sent"');
        expect(sent).not.toContain('id="report-form"');
    }, 60_000);
});
