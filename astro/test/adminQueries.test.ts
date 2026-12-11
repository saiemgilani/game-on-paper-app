import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// The /admin Queries tab: its API (pages/admin/api/queries.ts) with the API host played by a stubbed fetch, and the
// tab's own half (utils/adminQueriesTab.ts): cells, CSV, paging, and loading the list.
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => ({ GOP_INGEST_KEY: 'ingest-key', PYTHON_HTTP_URL: 'https://api.test' } as Record<string, string>)[k] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { POST } from '../src/pages/admin/api/queries';
import { cellText, pageOf, QUERY_PAGE_SIZE, refreshQueries, wireQueries } from '../src/utils/adminQueriesTab';

const OWNER = { adminAuthed: true, adminUser: { user: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' } };
const RESULT = { ok: true, name: 'top_routes', title: 'Top routes', columns: ['route', 'requests'], rows: [['/cfb/game/[id]', 12]], truncated: false };

/** What the API host answers, and every URL it was asked for. */
let host: () => Response;
let asked: string[];
beforeEach(() => {
    host = () => Response.json({ queries: [{ name: 'top_routes', title: 'Top routes' }] });
    asked = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        asked.push(String(input));
        expect(new Headers(init?.headers).get('X-GOP-Key')).toBe('ingest-key');
        return host();
    });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const ask = async (body: unknown, locals: unknown = OWNER, headers: Record<string, string> = {}) => {
    const request = new Request('https://gameonpaper.com/admin/api/queries', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });
    const res: Response = await (POST as any)({ request, locals });
    return { res, body: await res.json().catch(() => null) as any };
};

describe('who may ask, and how', () => {
    test('a named owner account; nobody else reaches the API host', async () => {
        for (const locals of [
            {}, { adminAuthed: true },
            { adminAuthed: true, adminUser: { user: 'jack', name: 'Jack', role: 'reviewer', source: 'ui' } },
            { adminAuthed: true, adminUser: { user: 'svc:admin', name: 'Service account', role: 'service' } },
        ]) {
            expect((await ask({}, locals)).res.status).toBe(403);
            expect((await ask({ name: 'top_routes' }, locals)).res.status).toBe(403);
        }
        expect(asked).toEqual([]);
        expect((await ask({})).res.status).toBe(200);
    });

    test('another site, a body that is not a JSON object, and an oversized one are refused unread', async () => {
        expect((await ask({}, OWNER, { origin: 'https://evil.example' })).res.status).toBe(403);
        expect((await ask({}, OWNER, { origin: 'https://gameonpaper.com' })).res.status).toBe(200);
        for (const body of ['not json', '[]', '"top_routes"']) expect((await ask(body)).res.status).toBe(400);
        expect((await ask({ name: 'x'.repeat(2000) })).res.status).toBe(413);
        expect(asked).toHaveLength(1);
    });
});

describe('what it passes on', () => {
    test('no name: the list. A name from the list: that query, by name alone', async () => {
        const list = await ask({});
        expect(list.body).toEqual({ ok: true, queries: [{ name: 'top_routes', title: 'Top routes' }] });
        host = () => Response.json(RESULT);
        const run = await ask({ name: 'top_routes' });
        expect(run.body).toEqual(RESULT);
        expect(run.res.headers.get('Cache-Control')).toBe('no-store');
        expect(asked).toEqual(['https://api.test/gop/admin/queries', 'https://api.test/gop/admin/query?name=top_routes']);
    });

    test('anything that is not a plain query name never leaves the Worker', async () => {
        for (const name of ['', 'Top_Routes', 'top routes', '../signin', 'top_routes;drop', 'select * from gop.signin_log', 'a'.repeat(61), 5, null, ['top_routes'], { a: 1 }]) {
            const { res, body } = await ask({ name });
            expect(res.status, JSON.stringify(name)).toBe(400);
            expect(body).toEqual({ ok: false, error: 'unknown query' });
        }
        expect(asked).toEqual([]);
    });

    test('the API host down, refusing, or too old to know the endpoint: said, never a blank table', async () => {
        host = () => { throw new Error('down'); };
        expect((await ask({ name: 'top_routes' })).body).toEqual({ ok: false, error: 'The API host did not answer.' });
        host = () => new Response('no', { status: 401 });
        expect((await ask({})).body.error).toMatch(/HTTP 401/);
        host = () => Response.json({ error: 'unknown endpoint' }, { status: 404 });
        const old = await ask({});
        expect(old.res.status).toBe(502);
        expect(old.body.error).toMatch(/not set up on the API host/);
        // the host's own refusal (a timeout, a missing table) comes through as it said it
        host = () => Response.json({ ok: false, error: 'The query did not run: …' });
        expect((await ask({ name: 'top_routes' })).body).toEqual({ ok: false, error: 'The query did not run: …' });
    });
});

describe("the tab's own half", () => {
    test('cells: null is empty, objects are JSON, the rest is its text', () => {
        expect([null, undefined, 0, false, 'a', 1.5, { a: 1 }, ['x']].map(cellText)).toEqual(['', '', '0', 'false', 'a', '1.5', '{"a":1}', '["x"]']);
    });

    test('two answers to the list: the later one never replaces the options in use', async () => {
        vi.resetModules();
        const tab = await import('../src/utils/adminQueriesTab');
        const pick = { options: [] as any[], replaceChildren(...kids: any[]) { this.options = kids; } };
        vi.stubGlobal('document', {
            getElementById: (id: string) => (({ 'q-note': { textContent: '', hidden: true }, 'q-pick': pick }) as Record<string, unknown>)[id] ?? null,
            createElement: () => ({}),
        });
        const waiting: ((r: Response) => void)[] = [];
        vi.stubGlobal('fetch', () => new Promise<Response>((answer) => { waiting.push(answer); }));
        const first = tab.refreshQueries(), second = tab.refreshQueries();
        waiting[0](Response.json({ ok: true, queries: [{ name: 'top_routes', title: 'Top routes' }] }));
        await first;
        const inUse = pick.options;
        waiting[1](Response.json({ ok: true, queries: [{ name: 'top_ips', title: 'Top IPs' }] }));
        await second;
        expect(pick.options).toBe(inUse);
    });

    test('paging holds the page number inside what exists', () => {
        const rows = Array.from({ length: QUERY_PAGE_SIZE * 2 + 1 }, (_, i) => i);
        expect(pageOf(rows, 1)).toMatchObject({ page: 1, pages: 3 });
        expect(pageOf(rows, 1).rows).toHaveLength(QUERY_PAGE_SIZE);
        expect(pageOf(rows, 3).rows).toEqual([QUERY_PAGE_SIZE * 2]);
        expect(pageOf(rows, 99).page).toBe(3);
        expect(pageOf(rows, 0).page).toBe(1);
        expect(pageOf(rows, NaN).page).toBe(1);
        expect(pageOf([], 4)).toEqual({ rows: [], page: 1, pages: 1 });
    });

    test('the download is the site\'s own CSV writer, with the header first', async () => {
        // utils/csv.ts (test/plus.test.ts): a cell a spreadsheet would run as a formula is made text, after any whitespace too
        const { toCsv } = await import('../src/utils/csv');
        expect(toCsv([['path', 'n'], [' =HYPERLINK("https://evil.example","x")', -2]])).toBe('path,n\r\n"\' =HYPERLINK(""https://evil.example"",""x"")",-2\r\n');
    });

    test('the list is asked for until it loads, then never again', async () => {
        const note = { textContent: '', hidden: true };
        const pick = { options: [] as any[], replaceChildren(...kids: any[]) { this.options = kids; } };
        vi.stubGlobal('document', {
            getElementById: (id: string) => (({ 'q-note': note, 'q-pick': pick }) as Record<string, unknown>)[id] ?? null,
            createElement: () => ({}),
        });
        let answers = 0;
        vi.stubGlobal('fetch', async () => (++answers === 1 ? Response.json({ ok: false, error: 'The API host did not answer.' }, { status: 502 })
            : Response.json({ ok: true, queries: [{ name: 'top_routes', title: 'Top routes' }, { name: 'top_ips', title: '' }] })));
        await refreshQueries();
        expect(note).toEqual({ textContent: 'The API host did not answer.', hidden: false });
        await refreshQueries();
        expect(note.hidden).toBe(true);
        expect(pick.options).toEqual([{ textContent: 'Top routes', value: 'top_routes' }, { textContent: 'top_ips', value: 'top_ips' }]);
        await refreshQueries();
        expect(answers).toBe(2);
    });

    test('an answer to an earlier run never replaces a later one', async () => {
        const node = (): any => ({ kids: [] as unknown[], dataset: {}, classList: { add() {} },
            appendChild(k: unknown) { this.kids.push(k); return k; }, replaceChildren(...k: unknown[]) { this.kids = k; } });
        let submit: (e: { preventDefault(): void }) => void = () => {};
        const form = { ...node(), value: '', addEventListener: (_: string, fn: typeof submit) => { submit = fn; } };
        const say = { textContent: '' };
        const els: Record<string, unknown> = { 'q-form': form, 'q-page': say, 't-query': node() };
        vi.stubGlobal('document', { getElementById: (id: string) => els[id] ?? null, createElement: node });
        vi.stubGlobal('FormData', class { constructor(private f: { value: string }) {} get() { return this.f.value; } });
        const answer: Record<string, (r: Response) => void> = {};
        vi.stubGlobal('fetch', (_: unknown, init: RequestInit) => new Promise<Response>((res) => { answer[JSON.parse(String(init.body)).name] = res; }));
        const result = (name: string, n: number) => Response.json({ ok: true, name, title: name, columns: ['a'], rows: Array.from({ length: n }, (_, i) => [i]), truncated: false });
        wireQueries();
        form.value = 'slow';
        submit({ preventDefault() {} });
        form.value = 'fast';
        submit({ preventDefault() {} });
        answer.fast(result('fast', 2));
        await vi.waitFor(() => expect(say.textContent).toBe('2 rows · page 1 of 1'));
        answer.slow(result('slow', 1));
        await new Promise((r) => setTimeout(r, 5));
        expect(say.textContent).toBe('2 rows · page 1 of 1');
        expect(els['t-query']).toMatchObject({ kids: [{}, { kids: [{}, {}] }] });  // the later run's two rows
    });
});
