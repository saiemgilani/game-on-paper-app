import { beforeEach, describe, expect, test, vi } from 'vitest';

// The site-feedback tracker (/admin?tab=feedback): the merge rules (replays, stale edits, a sync that must
// not undo the panel), the admin API (auth, edit, the sync's idempotent upsert, resync), the Data API
// copy and its retry, the submit route's write, and the tab's HTML.

const secrets: Record<string, string | undefined> = {};
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));

const kv = new Map<string, string>();
const fakeKv = {
    get: async (k: string, t?: string | { type?: string }) => { const v = kv.get(k) ?? null; return v && (typeof t === 'string' ? t : t?.type) === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { kv.set(k, v); },
    delete: async (k: string) => { kv.delete(k); },
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
};
const bindings = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock('cloudflare:workers', () => ({ env: bindings }));
const audit: { action: string; detail: string; ok: boolean }[] = [];
vi.mock('../src/utils/telemetry', () => ({
    auditAdmin: (_l: unknown, action: string, detail: string, ok: boolean) => { audit.push({ action, detail, ok }); },
}));

import { GET, POST } from '../src/pages/admin/api/feedback-tracker';
import { POST as SUBMIT } from '../src/pages/admin/api/feedback';
import { applyEdit, cleanEntry, mergeUpsert, MIRROR_URL, parsePrs, prUrl, type FeedbackEntry } from '../src/utils/feedbackTracker';
import { permalink, renderEntries, summary, targetOf, threadUrl } from '../src/utils/adminFeedback';

const ADMIN = { adminAuthed: true, adminActor: 'admin-cookie' };
const ID = '1577317696507355168';
const ID2 = '1577315760563429449';
const RAW = {
    id: ID, created_at: '2026-12-01T13:37:00Z', page: 'https://gameonpaper.com/year/2026/teams/defensive',
    kind: 'idea', title: 'Question marks', text: 'Put every ? above its title.', sender: 'Jack',
};
const T0 = '2026-12-03T10:00:00.000Z';
const T1 = '2026-12-03T11:00:00.000Z';
const T2 = '2026-12-03T12:00:00.000Z';

function clean(over: Record<string, unknown> = {}) {
    const c = cleanEntry({ ...RAW, ...over });
    if (typeof c === 'string') throw new Error(c);
    return c;
}
const fresh = (over: Record<string, unknown> = {}) => mergeUpsert(null, clean(over), 'sweep', T0).entry;

async function call(handler: any, locals: Record<string, unknown>, body?: unknown, opts: { headers?: Record<string, string> } = {}) {
    const url = 'https://gameonpaper.com/admin/api/feedback-tracker';
    const request = new Request(url, body === undefined ? {} : {
        method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...opts.headers },
    });
    const res = await handler({ locals, request, url: new URL(url) });
    return { res, json: res.headers.get('content-type')?.includes('json') ? await res.json() : null };
}
const stored = (id = ID): FeedbackEntry => JSON.parse(kv.get(`feedback:${id}`)!);

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
    kv.clear();
    audit.length = 0;
    for (const k of Object.keys(bindings)) delete bindings[k];
    bindings.GOP_ADMIN = fakeKv;
    bindings.ESPN_API_CACHE = { get: async () => null, put: async () => {} };
    secrets.SDV_ADMIN_TOKEN = undefined;
    secrets.DISCORD_INBOX_WEBHOOK_URL = undefined;
    fetchMock = vi.fn(async () => new Response('{"upserted":1}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
});

describe('merge rules', () => {
    test('cleanEntry refuses a bad id, kind, date, page, status, status_at or PR', () => {
        expect(cleanEntry({ ...RAW, id: 'abc' })).toMatch(/thread id/);
        expect(cleanEntry({ ...RAW, kind: 'rant' })).toMatch(/kind/);
        expect(cleanEntry({ ...RAW, created_at: 'soon' })).toMatch(/created_at/);
        expect(cleanEntry({ ...RAW, page: 'javascript:alert(1)' })).toMatch(/page/);
        expect(cleanEntry({ ...RAW, status: 'done' })).toMatch(/status/);
        expect(cleanEntry({ ...RAW, status: 'shipped', status_at: 'later' })).toMatch(/status_at/);
        expect(cleanEntry({ ...RAW, prs: 'not-a-pr' })).toMatch(/PR reference/);
        expect(cleanEntry({ ...RAW, acc: 'ACC-1' })).toMatch(/acc/);
    });

    test('cleanEntry keeps only text and times Postgres can store (no NUL, no half emoji, years 1970-9999)', () => {
        const c = cleanEntry({ ...RAW, title: 'a'.repeat(199) + '😀', text: 'x\u0000y \uD83D z' });
        if (typeof c === 'string') throw new Error(c);
        expect(c.title).toBe('a'.repeat(199) + '�'); // cut at 200 inside the emoji
        expect(c.text).toBe('xy � z');
        expect(JSON.stringify(c)).not.toMatch(/\\u(d[89ab]|0000)/i);
        expect(cleanEntry({ ...RAW, created_at: '+010000-01-01T00:00:00Z' })).toMatch(/created_at/);
    });

    test('parsePrs takes a list or a string, dedupes, and keeps URLs', () => {
        expect(parsePrs('GOP#554, GOP#554 sdv-db#281')).toEqual(['GOP#554', 'sdv-db#281']);
        expect(parsePrs(['https://github.com/saiemgilani/game-on-paper-app/pull/579'])).toHaveLength(1);
        expect(prUrl('GOP#554')).toBe('https://github.com/saiemgilani/game-on-paper-app/pull/554');
        expect(prUrl('sdv-db#281')).toBe('https://github.com/sportsdataverse/sdv-db/pull/281');
    });

    test('a new entry starts as new at rev 1, with one log line', () => {
        const e = fresh();
        expect(e).toMatchObject({ status: 'new', status_at: T0, rev: 1, updated_by: 'sweep', prs: [], acc: null });
        expect(e.log).toEqual([{ at: T0, by: 'sweep', status: 'new' }]);
    });

    test('a replayed upsert changes nothing', () => {
        const e = fresh({ status: 'triaged', status_at: T0, prs: ['GOP#1'], acc: 'ACC-2026-0123', note: 'logged' });
        const again = mergeUpsert(e, clean({ status: 'triaged', status_at: T0, prs: ['GOP#1'], acc: 'ACC-2026-0123', note: 'logged' }), 'sweep', T1);
        expect(again).toEqual({ entry: e, changed: false });
    });

    test('a later time for the same status advances status_at quietly, so an older copy of another status cannot move it', () => {
        const e = fresh({ status: 'triaged', status_at: T0 });
        const a = mergeUpsert(e, clean({ status: 'triaged', status_at: T2 }), 'sweep', T2);
        expect(a.entry).toMatchObject({ status: 'triaged', status_at: T2, rev: e.rev + 1 });
        expect(a.entry.log).toEqual(e.log); // no history line: the status didn't change
        expect(mergeUpsert(a.entry, clean({ status: 'shipped', status_at: T1 }), 'sweep', T2)).toEqual({ entry: a.entry, changed: false });
        expect(mergeUpsert(a.entry, clean({ status: 'triaged', status_at: T2 }), 'sweep', T2).changed).toBe(false); // replay
    });

    test('a same-status time ahead of now waits, so it cannot hold back a real change dated before it', () => {
        const e = fresh({ status: 'triaged', status_at: T0 });
        expect(mergeUpsert(e, clean({ status: 'triaged', status_at: T2 }), 'sweep', T1).changed).toBe(false);
        expect(mergeUpsert(e, clean({ status: 'shipped', status_at: T1 }), 'sweep', T1).entry.status).toBe('shipped');
    });

    test('after a panel edit the sync never moves the status or links back, even with a later status_at', () => {
        const base = fresh({ status: 'triaged', status_at: T0, prs: ['GOP#1', 'GOP#2'] });
        // the panel ships it and drops a wrong PR
        const edited = applyEdit(base, { rev: base.rev, status: 'shipped', prs: 'GOP#9', acc: 'ACC-2026-0200' }, 'Saiem', T1) as FeedbackEntry;
        expect(edited.panel_at).toBe(T1);
        // the hourly sync still says triaged (its own processing time is later) and still lists the old PRs
        const r = mergeUpsert(edited, clean({ status: 'triaged', status_at: T2, prs: ['GOP#1', 'GOP#2'], acc: 'ACC-2026-0123', title: 'renamed', kind: 'bug', text: 'other' }), 'sweep', T2);
        expect(r.changed).toBe(false);
        expect(r.entry).toMatchObject({ status: 'shipped', status_at: T1, prs: ['GOP#9'], acc: 'ACC-2026-0200', title: RAW.title, kind: RAW.kind, text: RAW.text });
    });

    test('before any panel edit the sync keeps links current, and a note-only edit leaves it in charge', () => {
        const base = fresh({ status: 'triaged', status_at: T0, text: '' });
        const noted = applyEdit(base, { rev: base.rev, note: 'looked at it' }, 'Jack', T1) as FeedbackEntry;
        expect(noted.panel_at).toBeNull();
        const r = mergeUpsert(noted, clean({ status: 'shipped', status_at: T2, prs: ['GOP#2'], acc: 'ACC-2026-0123', text: 'filled' }), 'sweep', T2);
        expect(r.entry).toMatchObject({ status: 'shipped', prs: ['GOP#2'], acc: 'ACC-2026-0123', text: 'filled' });
        // an older status_at still never moves it
        expect(mergeUpsert(r.entry, clean({ status: 'triaged', status_at: T1 }), 'sweep', T2).changed).toBe(false);
    });

    test('a far-future status_at is refused (one typo would win every later sync)', () => {
        expect(cleanEntry({ ...RAW, status: 'shipped', status_at: '2099-01-01T00:00:00Z' })).toMatch(/future/);
    });

    test('a sync with a later status_at moves the status, logged once with from/to', () => {
        const base = fresh();
        const r = mergeUpsert(base, clean({ status: 'shipped', status_at: T1 }), 'sweep', T2);
        expect(r.entry).toMatchObject({ status: 'shipped', status_at: T1, rev: 2 });
        expect(r.entry.log.at(-1)).toEqual({ at: T2, by: 'sweep', from: 'new', status: 'shipped' });
        // a status without a time never moves an existing entry
        expect(mergeUpsert(base, clean({ status: 'shipped' }), 'sweep', T2).changed).toBe(false);
    });

    test('applyEdit refuses a stale rev, records who, and a no-op edit is the same object', () => {
        const prev = fresh();
        expect(applyEdit(prev, { rev: 0, status: 'triaged' }, 'Jack', T1)).toBe('conflict');
        expect(applyEdit(prev, { status: 'triaged' }, 'Jack', T1)).toBe('conflict');
        const next = applyEdit(prev, { rev: 1, status: 'triaged', note: 'looking', prs: 'GOP#1', roadmap: 'G21' }, 'Jack', T1) as FeedbackEntry;
        expect(next).toMatchObject({ status: 'triaged', status_at: T1, prs: ['GOP#1'], roadmap: 'G21', rev: 2, updated_by: 'Jack' });
        expect(next.log.at(-1)).toEqual({ at: T1, by: 'Jack', from: 'new', status: 'triaged', note: 'looking' });
        expect(applyEdit(next, { rev: 2, status: 'triaged', prs: 'GOP#1' }, 'Jack', T2)).toBe(next);
        expect(applyEdit(next, { rev: 2, prs: '' }, 'Jack', T2)).toMatchObject({ prs: [], rev: 3 });
        expect(applyEdit(next, { rev: 2, status: 'closed' }, 'x', T2)).toMatch(/status/);
    });
});

describe('the admin API', () => {
    test('no admin session: 401 on GET and POST', async () => {
        expect((await call(GET, {})).res.status).toBe(401);
        expect((await call(POST, {}, { op: 'resync' })).res.status).toBe(401);
    });

    test('before the owner binds GOP_ADMIN: 503, nothing written', async () => {
        delete bindings.GOP_ADMIN;
        expect((await call(GET, ADMIN)).res.status).toBe(503);
        expect((await call(POST, ADMIN, { op: 'upsert', entries: [RAW] })).res.status).toBe(503);
    });

    test('a cross-origin POST or a non-JSON body is refused and audited', async () => {
        expect((await call(POST, ADMIN, { op: 'resync' }, { headers: { origin: 'https://evil.example' } })).res.status).toBe(403);
        expect((await call(POST, ADMIN, { op: 'resync' }, { headers: { 'content-type': 'text/plain' } })).res.status).toBe(415);
        expect(audit.every((a) => a.ok === false)).toBe(true);
        expect(kv.size).toBe(0);
    });

    test('upsert creates, a replay changes nothing and is not audited again', async () => {
        const first = await call(POST, ADMIN, { op: 'upsert', entries: [RAW, { ...RAW, id: ID2, title: 'How they won it' }] });
        expect(first.json).toMatchObject({ ok: true, created: 2, updated: 0, mirrored: 'off' });
        const again = await call(POST, ADMIN, { op: 'upsert', entries: [RAW, { ...RAW, id: ID2, title: 'How they won it' }] });
        expect(again.json).toMatchObject({ ok: true, created: 0, updated: 0, unchanged: 2 });
        expect(audit).toHaveLength(1);
        const list = await call(GET, ADMIN);
        expect(list.json.entries.map((e: FeedbackEntry) => e.id)).toEqual([ID, ID2]);
    });

    test('one bad or duplicated entry fails the whole batch and writes nothing', async () => {
        expect((await call(POST, ADMIN, { op: 'upsert', entries: [RAW, { ...RAW, id: ID2, kind: 'rant' }] })).res.status).toBe(400);
        expect((await call(POST, ADMIN, { op: 'upsert', entries: [RAW, RAW] })).res.status).toBe(400);
        expect(kv.size).toBe(0);
    });

    test('edit: the picked name lands in the entry and the audit log; a stale rev is a 409', async () => {
        await call(POST, ADMIN, { op: 'upsert', entries: [RAW] });
        const ok = await call(POST, ADMIN, { op: 'edit', id: ID, rev: 1, as: 'Akshay', status: 'in-progress', note: 'on it' });
        expect(ok.json).toMatchObject({ ok: true, entry: { status: 'in-progress', updated_by: 'Akshay', rev: 2 } });
        expect(audit.at(-1)!.detail).toMatch(/^Akshay: .*new -> in-progress/);
        // a second tab still showing rev 1
        const stale = await call(POST, ADMIN, { op: 'edit', id: ID, rev: 1, as: 'Jack', status: 'wont-do' });
        expect(stale.res.status).toBe(409);
        expect(stale.json.entry).toMatchObject({ rev: 2, status: 'in-progress' }); // so the panel can show it
        expect(stored().status).toBe('in-progress');
        // a name not on the list falls back to the vetted identity
        await call(POST, ADMIN, { op: 'edit', id: ID, rev: 2, as: 'Mallory', note: 'x' });
        expect(stored().updated_by).toBe('admin-cookie');
    });

    test('a named account signs its edits with its own name, whatever name the form sends', async () => {
        await call(POST, ADMIN, { op: 'upsert', entries: [RAW] });
        const named = { adminAuthed: true, adminActor: 'saiem', adminUser: { user: 'saiem', name: 'Saiem', role: 'reviewer' } };
        await call(POST, named, { op: 'edit', id: ID, rev: 1, as: 'Akshay', status: 'triaged' });
        expect(stored().updated_by).toBe('Saiem');
        // the service account (basic auth) can't say who is at the keyboard: the picked name stands
        const svc = { adminAuthed: true, adminActor: 'svc:x', adminUser: { user: 'x', name: 'x', role: 'service' } };
        await call(POST, svc, { op: 'edit', id: ID, rev: 2, as: 'Jack', note: 'n' });
        expect(stored().updated_by).toBe('Jack');
    });

    test('a saved, copied edit stays a success when unmarking an earlier entry fails', async () => {
        secrets.SDV_ADMIN_TOKEN = 'tok';
        await call(POST, ADMIN, { op: 'upsert', entries: [RAW, { ...RAW, id: ID2, title: 'How they won it' }] });
        const del = vi.fn(async () => { throw new Error('429'); });
        bindings.GOP_ADMIN = { ...fakeKv, delete: del };
        const r = await call(POST, ADMIN, { op: 'edit', id: ID, rev: 1, as: 'Akshay', status: 'triaged' });
        expect(r.res.status).toBe(200);
        expect(r.json).toMatchObject({ ok: true, mirrored: true });
        expect(stored().status).toBe('triaged');
        expect(del).toHaveBeenCalledWith(`feedback:pending:${ID2}`); // it tried, and a refusal didn't fail the save
        expect(kv.has(`feedback:pending:${ID2}`)).toBe(true); // left for one idempotent re-send
    });

    test('a failed marker write leaves the entry unsaved, so replaying the batch still copies it', async () => {
        secrets.SDV_ADMIN_TOKEN = 'tok';
        bindings.GOP_ADMIN = { ...fakeKv, put: async (k: string, v: string) => { if (k.startsWith('feedback:pending:')) throw new Error('429'); kv.set(k, v); } };
        expect((await call(POST, ADMIN, { op: 'upsert', entries: [RAW] })).res.status).toBe(500);
        expect(kv.has(`feedback:${ID}`)).toBe(false);
        bindings.GOP_ADMIN = fakeKv;
        fetchMock.mockClear();
        const again = await call(POST, ADMIN, { op: 'upsert', entries: [RAW] });
        expect(again.json).toMatchObject({ ok: true, created: 1, mirrored: true });
        expect(fetchMock).toHaveBeenCalledWith(MIRROR_URL, expect.anything());
    });

    test('resync clears the markers it copied, and a refused unmark is not an error', async () => {
        secrets.SDV_ADMIN_TOKEN = 'tok';
        await call(POST, ADMIN, { op: 'upsert', entries: [RAW] });
        expect(kv.has(`feedback:pending:${ID}`)).toBe(true);
        expect((await call(POST, ADMIN, { op: 'resync' })).json).toMatchObject({ ok: true, mirrored: true });
        expect(kv.has(`feedback:pending:${ID}`)).toBe(false);
        kv.set(`feedback:pending:${ID}`, '1');
        bindings.GOP_ADMIN = { ...fakeKv, delete: async () => { throw new Error('429'); } };
        expect((await call(POST, ADMIN, { op: 'resync' })).res.status).toBe(200);
    });

    test('edit of an unknown id: 404', async () => {
        expect((await call(POST, ADMIN, { op: 'edit', id: ID, rev: 1, status: 'triaged' })).res.status).toBe(404);
    });

    test('a failed Data API copy stays pending and is re-sent by the next write', async () => {
        secrets.SDV_ADMIN_TOKEN = 'tok';
        fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
        const first = await call(POST, ADMIN, { op: 'upsert', entries: [RAW] });
        expect(first.json.mirrored).toBe(false);
        expect(kv.has(`feedback:pending:${ID}`)).toBe(true);
        expect(stored().status).toBe('new'); // KV still took it
        const second = await call(POST, ADMIN, { op: 'upsert', entries: [{ ...RAW, id: ID2, title: 'How they won it' }] });
        expect(second.json.mirrored).toBe(true);
        const [url, init] = fetchMock.mock.calls.at(-1)!;
        expect(url).toBe(MIRROR_URL);
        expect(init.headers.Authorization).toBe('Bearer tok');
        expect(JSON.parse(init.body).entries.map((e: FeedbackEntry) => e.id).sort()).toEqual([ID2, ID].sort());
        // the earlier marker is cleared; this write's own stays (KV takes one write a second per key) for the next
        expect([...kv.keys()].filter((k) => k.startsWith('feedback:pending:'))).toEqual([`feedback:pending:${ID2}`]);
        // pending markers never show up as entries
        expect((await call(GET, ADMIN)).json.entries).toHaveLength(2);
    });

    test('a change is copied even while KV list still trails the put (no marker listed yet)', async () => {
        secrets.SDV_ADMIN_TOKEN = 'tok';
        bindings.GOP_ADMIN = { ...fakeKv, list: async () => ({ keys: [], list_complete: true }) };
        const r = await call(POST, ADMIN, { op: 'upsert', entries: [RAW] });
        expect(r.json.mirrored).toBe(true);
        expect(JSON.parse(fetchMock.mock.calls.at(-1)![1].body).entries.map((e: FeedbackEntry) => e.id)).toEqual([ID]);
    });

    test('a copy only clears the pending marker up to the rev it sent', async () => {
        secrets.SDV_ADMIN_TOKEN = 'tok';
        await call(POST, ADMIN, { op: 'upsert', entries: [RAW] });
        // a later write's copy failed and left its marker at a higher rev than the stored entry a stale read gives
        kv.set(`feedback:pending:${ID}`, '99');
        await call(POST, ADMIN, { op: 'upsert', entries: [{ ...RAW, id: ID2, title: 'How they won it' }] });
        expect(kv.get(`feedback:pending:${ID}`)).toBe('99');
        // and a later write clears a marker that holds the rev it sent
        kv.set(`feedback:pending:${ID}`, '1');
        await call(POST, ADMIN, { op: 'upsert', entries: [{ ...RAW, id: '1578000000000000009', title: 'Third' }] });
        expect(kv.has(`feedback:pending:${ID}`)).toBe(false);
    });

    test('sync writes are signed inbox sync, not the basic-auth username', async () => {
        await call(POST, { adminAuthed: true, adminActor: 'someuser' }, { op: 'upsert', entries: [RAW] });
        expect(stored()).toMatchObject({ updated_by: 'inbox sync' });
        expect(stored().log[0].by).toBe('inbox sync');
    });

    test('resync sends every entry; with no token it says off', async () => {
        await call(POST, ADMIN, { op: 'upsert', entries: [RAW, { ...RAW, id: ID2, title: 'How they won it' }] });
        expect((await call(POST, ADMIN, { op: 'resync' })).json).toMatchObject({ ok: true, count: 2, mirrored: 'off' });
        secrets.SDV_ADMIN_TOKEN = 'tok';
        expect((await call(POST, ADMIN, { op: 'resync' })).json).toMatchObject({ ok: true, count: 2, mirrored: true });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).entries).toHaveLength(2);
    });

    test('an unknown op or a non-object body is refused', async () => {
        expect((await call(POST, ADMIN, { op: 'drop' })).res.status).toBe(400);
        expect((await call(POST, ADMIN, [1, 2])).res.status).toBe(400);
    });
});

describe('a report sent with the Feedback button', () => {
    const send = async () => {
        secrets.DISCORD_INBOX_WEBHOOK_URL = 'https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_0123456789-ABCDEFG';
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ id: '1578000000000000001', channel_id: '1578000000000000001' }), { status: 200 }));
        const fd = new FormData();
        for (const [k, v] of Object.entries({ type: 'bug', from: 'Jack', title: 'Table overlaps', message: 'runs off the edge', page: 'https://gameonpaper.com/nfl/game/1', viewport: '390x844' })) fd.append(k, v);
        const request = new Request('https://gameonpaper.com/admin/api/feedback', { method: 'POST', body: fd });
        return (SUBMIT as any)({ locals: { adminAuthed: true, adminActor: 'admin-cookie' }, request });
    };

    test('is written to the tracker under its Discord thread id', async () => {
        expect((await send()).status).toBe(200);
        expect(stored('1578000000000000001')).toMatchObject({ kind: 'bug', title: 'Table overlaps', text: 'runs off the edge', sender: 'Jack',
            status: 'new', page: 'https://gameonpaper.com/nfl/game/1', updated_by: 'Jack' });
    });

    test('still succeeds when the tracker is not bound yet', async () => {
        delete bindings.GOP_ADMIN;
        expect((await send()).status).toBe(200);
        expect(kv.size).toBe(0);
    });
});

describe('the Feedback tab', () => {
    const e = (over: Partial<FeedbackEntry> = {}): FeedbackEntry => ({ ...fresh(), ...over });

    test('an entry carries its anchor, thread link, page, PR links, refs, last change and a rev-stamped form', () => {
        const html = renderEntries([e({ prs: ['GOP#554'], acc: 'ACC-2026-0123', roadmap: 'G21' })], { status: '', kind: '' });
        expect(html).toContain(`id="${ID}"`);
        expect(html).toContain(threadUrl(ID));
        expect(threadUrl(ID)).toContain('/channels/1575285163464728751/');
        expect(html).toContain('/year/2026/teams/defensive');
        expect(html).toContain('https://github.com/saiemgilani/game-on-paper-app/pull/554');
        expect(html).toContain('ACC-2026-0123');
        expect(html).toContain('last change 2026-12-03 10:00 by sweep');
        expect(html).toContain('data-rev="1"');
        expect(html).toContain(permalink(ID));
    });

    test('report text is escaped', () => {
        const html = renderEntries([e({ title: '<img src=x onerror=alert(1)>', text: '<script>x</script>' })], { status: '', kind: '' });
        expect(html).not.toContain('<img src=x');
        expect(html).not.toContain('<script>x');
    });

    test('filters: open = new/triaged/in progress; the summary counts every status', () => {
        const list = [e(), e({ id: ID2, status: 'shipped' }), e({ id: '15773176965073551', status: 'in-progress', kind: 'bug' })];
        expect((renderEntries(list, { status: 'open', kind: '' }).match(/<article/g) ?? []).length).toBe(2);
        expect((renderEntries(list, { status: 'shipped', kind: '' }).match(/<article/g) ?? []).length).toBe(1);
        expect((renderEntries(list, { status: 'open', kind: 'bug' }).match(/<article/g) ?? []).length).toBe(1);
        expect(summary(list)).toBe('3 reports · 1 new · 0 triaged · 1 in progress · 1 shipped · 0 won\'t do');
    });

    test('a changelog permalink finds its entry by thread id or by ACC id', () => {
        const list = [e(), e({ id: ID2, acc: 'ACC-2026-0124' })];
        expect(targetOf(list, ID)?.id).toBe(ID);
        expect(targetOf(list, 'ACC-2026-0124')?.id).toBe(ID2);
        expect(targetOf(list, 'feedback')).toBeUndefined();
    });
});
