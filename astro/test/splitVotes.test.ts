import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ kv: undefined as unknown }));
vi.mock('cloudflare:workers', () => ({ env: { get GOP_ADMIN() { return store.kv; } } }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

import { blank, draftOf, merge, wanted } from '../src/admin/splitState';
import { GET, POST } from '../src/pages/admin/api/split-vote';
import { applyChanges, CHANGES_MAX, cleanAnswers, GENERAL_MAX, NOTE_MAX, SPLIT_LIMIT, SPLITS, splitKey, splitRateKey, type SplitChange, type SplitRecord } from '../src/utils/splitVotes';

const items = SPLITS.groups.flatMap((g) => g.items);
const asked = SPLITS.questions.flatMap((s) => s.items);
let data: Map<string, string>;
let failPut = false;
const kv = {
    get: async (k: string, o?: unknown) => { const v = data.get(k) ?? null; return v !== null && o ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { if (failPut && k.startsWith('splitvote:')) throw new Error('429'); data.set(k, v); },
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
        // one key a page, so a reader that ignores the cursor loses voters
        const keys = [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
        const at = Number(cursor ?? 0);
        const done = at + 1 >= keys.length;
        return { keys: keys.slice(at, at + 1).map((name) => ({ name })), list_complete: done, cursor: done ? undefined : String(at + 1) };
    },
};
beforeEach(() => { data = new Map(); failPut = false; store.kv = kv; vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

const jack = { user: 'jack', name: 'Jack', role: 'reviewer', source: 'secret' };
const post = async (body: unknown, { user = jack as unknown, authed = true, headers = {} as Record<string, string>, raw = false } = {}) => {
    const request = new Request('https://gop.test/admin/api/split-vote', {
        method: 'POST', body: raw ? body as string : JSON.stringify(body), headers: { 'content-type': 'application/json', origin: 'https://gop.test', ...headers },
    });
    const r = await POST({ request, locals: { adminAuthed: authed, adminUser: user } } as never);
    return { status: r.status, body: await r.json() as Record<string, any>, headers: r.headers };
};
const get = async (authed = true) => {
    const r = await GET({ locals: { adminAuthed: authed } } as never);
    return { status: r.status, body: await r.json() as Record<string, any> };
};

describe('the list on /admin/splits', () => {
    it('is whole: ids are unique, suggestions exist, questions linked from items exist', () => {
        const ids = [...items.map((i) => i.id), ...SPLITS.groups.map((g) => g.id), ...asked.map((q) => q.id)];
        expect(new Set(ids).size).toBe(ids.length);
        for (const q of asked) expect(q.options.map((o) => o.id), q.id).toContain(q.rec);
        const qs = new Set(asked.map((q) => q.id));
        for (const i of items) {
            if (i.question) expect(qs, i.id).toContain(i.question);
            expect(i.path, i.id).toMatch(/^$|^\/(?!preview)/);
            expect(['f', 's', 'p', 'r', '-'], i.id).toContain(i.level);
        }
    });
});

describe('split votes', () => {
    const [q, q2] = asked;
    const f0 = items[0].id;
    const mine = { votes: { [q.id]: q.rec }, notes: { general: 'ok', [`f_${f0}`]: 'keep' }, levels: { [f0]: 'p' }, groups: { [SPLITS.groups[0].id]: 'as' } };
    const changes: SplitChange[] = Object.entries(mine).flatMap(([part, o]) => Object.entries(o).map(([k, v]) => ({ f: `${part}/${k}`, v })));
    const body = { me: 'jack', changes };
    const saved = () => JSON.parse(data.get(splitKey('jack'))!) as SplitRecord;

    it('saves a named person’s answers and shows everyone’s', async () => {
        const a = await post(body);
        expect(a.status).toBe(200);
        expect(a.headers.get('cache-control')).toContain('no-store');
        expect(a.body.row).toMatchObject({ user: 'jack', ...mine });
        await post({ me: 'akshay', changes }, { user: { user: 'akshay', name: 'Akshay', role: 'reviewer' } });
        const { body: b } = await get();
        expect(b.rows.map((r: any) => r.name)).toEqual(['Akshay', 'Jack']);
        expect(b.rows[1]).toEqual(a.body.row);
    });

    it('is closed without a sign-in, and to sign-ins with no name', async () => {
        expect((await get(false)).status).toBe(401);
        expect((await post(body, { authed: false })).status).toBe(401);
        expect((await post(body, { user: null })).status).toBe(403);
        expect((await post({ me: 'bot', changes }, { user: { user: 'bot', name: 'bot', role: 'service' } })).status).toBe(403);
        expect(data.size).toBe(0);
    });

    it('never saves one person’s page under the account signed in since', async () => {
        const r = await post(body, { user: { user: 'akshay', name: 'Akshay', role: 'reviewer' } });
        expect(r.status).toBe(409);
        expect(data.size).toBe(0);
    });

    it('refuses other sites, other types and other shapes', async () => {
        expect((await post(body, { headers: { origin: 'https://evil.test' } })).status).toBe(403);
        expect((await post(body, { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
        expect((await post('{', { raw: true })).status).toBe(400);
        const list = [{}, null, 'x', [null], [{ f: 1, v: 'a' }], [{ f: 'votes/x' }], [{ f: 'votes/x', v: 'a', at: -1 }], Array(CHANGES_MAX + 1).fill(changes[0])];
        for (const b of [[], null, { changes }, { me: 'jack' }, ...list.map((c) => ({ me: 'jack', changes: c }))]) expect((await post(b)).status).toBe(400);
        expect((await post({ me: 'jack', changes: [{ f: 'notes/general', v: 'x'.repeat(300_000) }] })).status).toBe(413);
        expect([...data.keys()].filter((k) => k.startsWith('splitvote:'))).toEqual([]);
    });

    it('changes only the answers sent, and takes the longest comments the page allows', async () => {
        await post(body);
        await post({ me: 'jack', changes: [{ f: `votes/${q2.id}`, v: q2.rec }, { f: `levels/${f0}`, v: null }] });
        expect(saved()).toMatchObject({ ...mine, votes: { [q.id]: q.rec, [q2.id]: q2.rec }, levels: {} });
        for (let n = 0; n < items.length; n += CHANGES_MAX) {
            const r = await post({ me: 'jack', changes: items.slice(n, n + CHANGES_MAX).map((i) => ({ f: `notes/f_${i.id}`, v: '’'.repeat(NOTE_MAX) })) });
            expect(r.status).toBe(200);
        }
        expect(Object.keys(saved().notes)).toHaveLength(items.length + 1);
    });

    it('says try again when the store refuses the write, and stops at the limit', async () => {
        failPut = true;
        expect((await post(body)).status).toBe(503);
        failPut = false;
        data.set(splitRateKey('jack', Math.floor(Date.now() / 1000)), String(SPLIT_LIMIT.perWindow));
        expect((await post(body)).status).toBe(429);
        store.kv = undefined;
        expect((await post(body)).status).toBe(503);
        expect((await get()).status).toBe(503);
    });

    it('keeps only answers to what the page asks, and reads past a broken record', async () => {
        const c = cleanAnswers({
            votes: { [q.id]: 'nope', gone: 'a', constructor: 'a' }, levels: { [f0]: 'toString', [items[1].id]: 'f' }, groups: { nope: 'as' },
            notes: { general: 'y'.repeat(5000), f_nope: 'x', [q.id]: '  ', [q2.id]: 3 }, extra: 1,
        })!;
        expect(c).toEqual({ votes: {}, levels: { [items[1].id]: 'f' }, groups: {}, notes: { general: 'y'.repeat(GENERAL_MAX) } });
        await post({ me: 'jack', changes: [{ f: 'votes/gone', v: 'a' }, { f: 'constructor', v: 'a' }, { f: '__proto__/x', v: 'a' }, { f: `votes/${q.id}`, v: 'nope' }] });
        expect(saved()).toMatchObject({ ...blank(), at: {} });
        data.set('splitvote:broken', '{"user":"broken"}');
        expect((await get()).body.rows.map((r: any) => r.user)).toEqual(['jack']);
    });

    it('two devices that overwrote each other end with both answers, the newer one where they differ', () => {
        const rec = (a: ReturnType<typeof applyChanges>) => ({ user: 'jack', name: 'Jack', role: 'reviewer', ts: 1, ...a }) as SplitRecord;
        const [A, B] = [`votes/${q.id}`, `votes/${q2.id}`];
        const phone = rec(applyChanges(null, [{ f: A, v: q.rec }, { f: 'notes/general', v: 'phone' }], 100));
        // the laptop's save read the store before the phone's arrived, so the phone's answers are gone from it
        const laptop = rec(applyChanges(null, [{ f: B, v: q2.rec }, { f: 'notes/general', v: 'laptop' }], 200));
        const m = merge({ answers: phone, at: phone.at }, { answers: laptop, at: laptop.at }, new Set());
        expect(m.lost).toEqual([A]);
        expect(m.answers.notes.general).toBe('laptop');
        const healed = applyChanges(laptop, [{ f: A, v: q.rec, at: m.at[A] }], 300);
        expect(healed).toMatchObject({ votes: { [q.id]: q.rec, [q2.id]: q2.rec }, notes: { general: 'laptop' }, at: { [A]: 100 } });
        // sent again late, it never wins over a newer answer, a clearing included
        const cleared = rec(applyChanges(rec(healed), [{ f: A, v: null }], 400));
        expect(applyChanges(cleared, [{ f: A, v: q.rec, at: 100 }], 500).votes[q.id]).toBeUndefined();
        expect(merge({ answers: phone, at: phone.at }, { answers: cleared, at: cleared.at }, new Set()).answers.votes[q.id]).toBeUndefined();
    });
});

describe('two tabs of one person', () => {
    it('takes newer answers but keeps the ones not saved yet', () => {
        const here = { answers: { ...blank(), votes: { a: '2', b: '1' } }, at: { 'votes/a': 1, 'votes/b': 1 } };
        const there = { answers: { ...blank(), votes: { a: '9', b: '3' }, notes: { a: 'n' } }, at: { 'votes/a': 5, 'votes/b': 5, 'notes/a': 5 } };
        const m = merge(here, there, new Set(['votes/a']));
        expect(m).toEqual({ answers: { ...blank(), votes: { a: '2', b: '3' }, notes: { a: 'n' } }, at: there.at, lost: [] });
    });
    it('stores its draft beside the other tab’s, and drops what has been saved', () => {
        const one = draftOf({ answers: { ...blank(), levels: { x: 'p' } }, at: {} }, new Set(['levels/x']), null, new Set());
        const two = draftOf({ answers: { ...blank(), votes: { a: '1' } }, at: {} }, new Set(['votes/a']), one, new Set());
        expect(two).toEqual({ answers: { ...blank(), votes: { a: '1' }, levels: { x: 'p' } }, at: {}, touched: ['votes/a', 'levels/x'] });
        const after = draftOf({ answers: { ...blank(), levels: { x: 'p' } }, at: { 'levels/x': 7 } }, new Set(), two, new Set(['levels/x']));
        expect(after).toEqual({ answers: { ...blank(), votes: { a: '1' }, levels: { x: 'p' } }, at: { 'levels/x': 7 }, touched: ['votes/a'] });
    });
    it('counts an item’s own vote before the group’s', () => {
        const i = { id: 'x', level: 's', group: 'g' };
        expect(wanted(blank(), i)).toBe(null);
        expect(wanted({ ...blank(), groups: { g: 'as' } }, i)).toBe('s');
        expect(wanted({ ...blank(), groups: { g: 'p' } }, i)).toBe('p');
        expect(wanted({ ...blank(), groups: { g: 'p' }, levels: { x: 'f' } }, i)).toBe('f');
    });
});

it('votes stay opinions: only the page and its route read them', () => {
    const src = join(import.meta.dirname, '../src');
    const users = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|astro|svelte|js|mjs)$/.test(f))
        .filter((f) => /splitVotes|splitItems|splitvote:/.test(readFileSync(join(src, f), 'utf8'))).map((f) => f.replaceAll('\\', '/')).sort();
    expect(users).toEqual(['admin/splitState.ts', 'pages/admin/api/split-vote.ts', 'pages/admin/splits.astro', 'utils/splitVotes.ts']);
});
