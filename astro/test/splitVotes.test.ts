import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ kv: undefined as unknown }));
vi.mock('cloudflare:workers', () => ({ env: { get GOP_ADMIN() { return store.kv; } } }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

import { blank, overlay, wanted } from '../src/admin/splitState';
import { GET, POST } from '../src/pages/admin/api/split-vote';
import { cleanAnswers, GENERAL_MAX, SPLIT_LIMIT, SPLITS, splitKey, splitRateKey } from '../src/utils/splitVotes';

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
    const q = asked[0];
    const mine = { votes: { [q.id]: q.rec }, notes: { general: 'ok', [`f_${items[0].id}`]: 'keep' }, levels: { [items[0].id]: 'p' }, groups: { [SPLITS.groups[0].id]: 'as' } };

    it('saves a named person’s answers and shows everyone’s', async () => {
        const a = await post({ base: 0, ...mine });
        expect(a.status).toBe(200);
        expect(a.headers.get('cache-control')).toContain('no-store');
        await post({ base: 0, ...mine, notes: {} }, { user: { user: 'akshay', name: 'Akshay', role: 'reviewer' } });
        const { body } = await get();
        expect(body.rows.map((r: any) => r.name)).toEqual(['Akshay', 'Jack']);
        expect(body.rows[1]).toMatchObject({ user: 'jack', ts: a.body.ts, ...mine });
    });

    it('is closed without a sign-in, and to sign-ins with no name', async () => {
        expect((await get(false)).status).toBe(401);
        expect((await post(mine, { authed: false })).status).toBe(401);
        expect((await post(mine, { user: null })).status).toBe(403);
        expect((await post(mine, { user: { user: 'bot', name: 'bot', role: 'service' } })).status).toBe(403);
        expect(data.size).toBe(0);
    });

    it('refuses other sites, other types and other shapes', async () => {
        expect((await post(mine, { headers: { origin: 'https://evil.test' } })).status).toBe(403);
        expect((await post(mine, { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
        expect((await post('{', { raw: true })).status).toBe(400);
        for (const b of [[], null, { votes: [] }, { notes: 'x' }]) expect((await post(b)).status).toBe(400);
        expect((await post({ notes: { general: 'x'.repeat(300_000) } })).status).toBe(413);
        expect([...data.keys()].filter((k) => k.startsWith('splitvote:'))).toEqual([]);
    });

    it('answers 409 with the newer record instead of writing over it', async () => {
        const a = await post({ base: 0, ...mine });
        const old = await post({ base: a.body.ts - 1, votes: {} });
        expect(old.status).toBe(409);
        expect(old.body.row).toMatchObject(mine);
        const b = await post({ base: a.body.ts, votes: {} });
        expect(b.status).toBe(200);
        expect(b.body.ts).toBeGreaterThan(a.body.ts);
        expect(JSON.parse(data.get(splitKey('jack'))!).votes).toEqual({});
    });

    it('says try again when the store refuses the write, and stops at the limit', async () => {
        failPut = true;
        expect((await post(mine)).status).toBe(503);
        failPut = false;
        data.set(splitRateKey('jack', Math.floor(Date.now() / 1000)), String(SPLIT_LIMIT.perWindow));
        expect((await post(mine)).status).toBe(429);
        store.kv = undefined;
        expect((await post(mine)).status).toBe(503);
        expect((await get()).status).toBe(503);
    });

    it('keeps only answers to what the page asks, and reads past a broken record', async () => {
        const c = cleanAnswers({
            votes: { [q.id]: 'nope', gone: 'a', constructor: 'a' }, levels: { [items[0].id]: 'toString', [items[1].id]: 'f' }, groups: { nope: 'as' },
            notes: { general: 'y'.repeat(5000), f_nope: 'x', [q.id]: '  ', [asked[1].id]: 3 }, extra: 1,
        })!;
        expect(c).toEqual({ votes: {}, levels: { [items[1].id]: 'f' }, groups: {}, notes: { general: 'y'.repeat(GENERAL_MAX) } });
        await post(mine);
        data.set('splitvote:broken', '{"user":"broken"}');
        expect((await get()).body.rows.map((r: any) => r.user)).toEqual(['jack']);
    });
});

describe('two tabs of one person', () => {
    it('puts this tab’s changes, clearings included, on top of the stored answers', () => {
        const stored = { ...blank(), votes: { a: '1', b: '1' }, notes: { a: 'n' } };
        const here = { ...blank(), votes: { a: '2', b: '9' } };
        expect(overlay(stored, here, ['votes/a', 'notes/a'])).toEqual({ ...blank(), votes: { a: '2', b: '1' } });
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
