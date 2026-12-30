import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';

// The Flags tab's promotion button (ACC-2026-0134 P6): the registry edit (scripts/promote-flags.mjs) on the real files,
// the pull request's text, and /admin/api/flag-promote, with GitHub and the published cards played by a stubbed fetch.
const secrets = vi.hoisted(() => ({}) as Record<string, string | undefined>);
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
const kv = vi.hoisted(() => new Map<string, string>());
vi.mock('cloudflare:workers', () => ({ env: { GOP_ADMIN: {
    get: async (k: string, t?: string | { type?: string }) => { const v = kv.get(k) ?? null; return v && (typeof t === 'string' ? t : t?.type) === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { kv.set(k, v); },
    delete: async (k: string) => { kv.delete(k); },
    list: async ({ prefix }: { prefix: string }) => ({ keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }),
} } }));
const audit = vi.hoisted(() => [] as { action: string; detail: string; ok: boolean }[]);
vi.mock('../src/utils/telemetry', () => ({ auditAdmin: (_l: unknown, action: string, detail: string, ok: boolean) => { audit.push({ action, detail, ok }); } }));

import { flagSources, promote } from '../scripts/promote-flags.mjs';
import { POST } from '../src/pages/admin/api/flag-promote';
import { FLAGS } from '../src/utils/features';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { evidenceRoutes, matchesPublication, openPromotions, promotionBody, REQUEST_KEY, type Approval } from '../src/utils/flagPromotion';
import { gateStamps, tabDigest, voteKey, type Card, type Vote } from '../src/utils/flagVotes';

const preview = Object.keys(FLAGS).filter((f) => FLAGS[f] === 'preview');
const files = flagSources();
const joined = (m: Map<string, string>, dir: string) => [...m].filter(([p]) => p.includes(`flags/${dir}/`) || p.includes(`flags\\${dir}\\`)).map(([, t]) => t).join('\n');

describe('the registry edit', () => {
    test('every preview flag can be promoted: one line changes, and its evidence entry alone goes', () => {
        const names = (t: string) => [...t.matchAll(/^    '([\w-]+)': \{/gm)].map((m) => m[1]).sort();
        const before = names(joined(files, 'evidence'));
        expect(before).toEqual([...preview].sort());
        for (const flag of preview) {
            const after = promote(files, [flag]);
            expect(joined(after, 'states'), flag).toBe(joined(files, 'states').replace(`'${flag}': 'preview'`, `'${flag}': 'on'`));
            expect(names(joined(after, 'evidence')), flag).toEqual(before.filter((f) => f !== flag));
        }
    }, 20_000); // about 300 flags, each a parse of its evidence file

    test('a batch: all of them on, the evidence files still parse, and section headings stay', () => {
        const after = promote(files, preview);
        expect(joined(after, 'states')).not.toMatch(/^\s*'[\w-]+': 'preview'/m);
        const evidence = joined(after, 'evidence');
        expect(evidence).not.toMatch(/^    '[\w-]+': \{/m);
        expect(evidence.match(/^ *\/\/ ---- .*$/gm)).toEqual(joined(files, 'evidence').match(/^ *\/\/ ---- .*$/gm));
        expect(evidence.match(/^} satisfies Partial<Record<FlagName, FlagEvidence>>;$/gm)).toHaveLength(4);
    });

    test('an entry goes with the comment right above it; a flag that does not match once changes nothing', () => {
        const small = new Map([['s', "export const x = {\n    'a': 'preview',\n    'b': 'preview',\n    'c': 'on',\n};\n"],
            ['e', "export const e = {\n    // ---- one ----\n    // about a\n    'a': {\n        routes: ['/x, }'],\n    },\n    // about b\n    'b': { routes: ['/y'] },\n} satisfies X;\n"]]);
        expect(promote(small, ['a']).get('e')).toBe("export const e = {\n    // ---- one ----\n    // about b\n    'b': { routes: ['/y'] },\n} satisfies X;\n");
        for (const bad of [['c'], ['a', 'nope'], ["a' "], ['A']]) expect(() => promote(small, bad), bad.join()).toThrow();
        expect(small.get('s')).toContain("'a': 'preview'");
    });
});

const NOW = Date.now();
const card = (flag: string, over: Partial<Card> = {}): Card => ({
    servedVersions: Object.fromEntries(FLAG_EVIDENCE[flag]?.routes.map(r => [r, ['a'.repeat(40) + '-1']]) ?? []),
    flag, method: 'production-preview', commit: 'a'.repeat(40), manifest: FLAG_EVIDENCE[flag], generated_at: new Date(NOW - 3_600_000).toISOString(), automated_state: 'passing', verdict_digest: 'a'.repeat(64), summary: 'A panel.\nSee @someone <b>',
    checks: { E1: { status: 'pass' }, E2: { status: 'pass' }, E3: { status: 'pass', routes: [{ cls: 0.012, lcp_ms: 2210 }, { cls: 0.03, lcp_ms: 1800 }] }, E4: { status: 'warn' },
        E5: { status: 'pass', shots: [{ path: 'shots/a/x.jpg', surface: 'preview', device: 'mobile' }, { path: '../x', surface: 'preview' }, { path: 'shots/a/before.jpg', surface: 'public' }] }, E6: { prs: [568, 'x'] }, E10: { status: 'pass' } }, ...over,
});
const plain = preview.filter((f) => !FLAG_EVIDENCE[f].gates?.length && !FLAG_EVIDENCE[f].viewer && !FLAG_EVIDENCE[f].privateShots);
const [A, B] = plain;
const cards: Record<string, Card | undefined> = {};
const OWNER = { adminAuthed: true, adminUser: { user: 'saiem', name: 'Saiem', role: 'owner', source: 'secret' } };
/** what GitHub was asked to start, and how it answers */
let started: { url: string; auth: string | null; body: any }[];
let answer: () => Response;
let openPrs: unknown;
let index: unknown;
let publication: () => Response;
const generated_at = new Date(NOW - 3_600_000).toISOString();
const published = (flag: string) => {
    const c = card(flag);
    const routes = FLAG_EVIDENCE[flag].routes;
    return {
        statuses: Object.fromEntries(Object.entries(c.checks).map(([key, check]) => [key, check.status ?? null])),
        verdict_digest: c.verdict_digest, generated_at: c.generated_at, automated_state: c.automated_state,
        manifestDigest: createHash('sha256').update(JSON.stringify(c.manifest)).digest('hex'),
        commit: c.commit, method: c.method, routes, servedVersions: Object.fromEntries(routes.map(r => [r, [c.commit + '-1']])),
    };
};

const approve = async (flag: string, over: Partial<Vote> = {}) => {
    cards[flag] = card(flag);
    const digest = await tabDigest('a'.repeat(64), null, gateStamps(FLAG_EVIDENCE[flag].gates ?? [], {}));
    kv.set(voteKey(flag, 'saiem'), JSON.stringify({ flag, user: 'saiem', name: 'Saiem', role: 'owner', decision: 'approve', reason: '', spotcheck: '3 teams vs ESPN', digest,
        card_digest: 'a'.repeat(64), ts: new Date(NOW - 1000).toISOString(), basis: { statuses: {}, prs: [], noteRev: 0, gates: {} }, ...over } satisfies Vote));
};
beforeEach(async () => {
    kv.clear(); audit.length = 0; started = []; openPrs = [];
    secrets.ADMIN_ACCOUNTS = JSON.stringify([{ u: 'saiem', name: 'Saiem', role: 'owner', iter: 100000,
        salt: btoa('s'.repeat(16)), hash: btoa('h'.repeat(32)) }]);
    secrets.ADMIN_SESSION_SECRET = 'x'.repeat(32);
    index = { generated_at, commit: 'a'.repeat(40), flags: { [A]: published(A), [B]: published(B) } };
    publication = () => Response.json(index);
    for (const k of Object.keys(cards)) delete cards[k];
    secrets.GH_DISPATCH_TOKEN = 'gh-secret-token';
    answer = () => new Response(null, { status: 204 });
    vi.stubGlobal('fetch', async (u: string | URL, init?: RequestInit) => {
        const url = String(u);
        if (url === 'https://api.github.com/repos/saiemgilani/game-on-paper-app/contents/flag-evidence/index.json?ref=pr-previews') {
            if (!kv.has(REQUEST_KEY) || init?.cache !== 'no-store' || init.redirect !== 'error'
                || new Headers(init.headers).has('authorization')) throw new Error('expected uncached public check after claim');
            return publication();
        }
        if (url.endsWith('/flag-evidence/index.json')) return Response.json(index);
        if (url.startsWith('https://raw.githubusercontent.com/')) {
            const c = cards[url.split('/').at(-2)!];
            return c ? Response.json(c) : new Response('', { status: 404 });
        }
        if (url.includes('/dispatches')) {
            started.push({ url, auth: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) });
            return answer();
        }
        if (url.includes('/pulls?') && typeof openPrs === 'function') return openPrs(url);
        if (url.includes('/pulls?')) return openPrs === null ? new Response('', { status: 403 }) : Response.json(openPrs);
        throw new Error(`unexpected ${url}`);
    });
    await approve(A);
    await approve(B);
});
const ask = async (flags: unknown, locals: unknown = OWNER, headers: Record<string, string> = {}) => {
    const request = new Request('https://gameonpaper.com/admin/api/flag-promote', { method: 'POST', body: JSON.stringify({ flags }), headers });
    const res: Response = await (POST as any)({ request, locals });
    return { status: res.status, text: await res.clone().text(), ...(await res.json() as { ok: boolean; error?: string; message?: string }) };
};

describe('/admin/api/flag-promote', () => {
    test("the owner's named account only, from this site", async () => {
        for (const locals of [{}, { adminAuthed: true }, { adminUser: OWNER.adminUser },
            { adminAuthed: true, adminUser: { user: 'jack', name: 'Jack', role: 'reviewer', source: 'ui' } },
            { adminAuthed: true, adminUser: { user: 'svc:admin', name: 'Service account', role: 'service' } }]) expect((await ask([A], locals)).status).toBe(403);
        expect((await ask([A], OWNER, { origin: 'https://evil.example' })).status).toBe(403);
        expect(started).toEqual([]);
    });

    test('without the token nothing is sent, and it says what to set', async () => {
        secrets.GH_DISPATCH_TOKEN = undefined;
        expect(await ask([A])).toMatchObject({ status: 503, error: expect.stringContaining('GH_DISPATCH_TOKEN') });
        expect(started).toEqual([]);
    });

    test('approved flags start one workflow run, with the text and the names', async () => {
        const r = await ask([A, B, A]);
        expect(r).toMatchObject({ status: 200, ok: true, message: expect.stringContaining('one pull request with 2 features') });
        expect(started).toHaveLength(1);
        const [{ url, auth, body }] = started;
        expect(url).toBe('https://api.github.com/repos/saiemgilani/game-on-paper-app/actions/workflows/flag-promote.yml/dispatches');
        expect(auth).toBe('Bearer gh-secret-token');
        expect(body).toMatchObject({ ref: 'main', inputs: { flags: `${A} ${B}`, requested_by: 'Saiem' } });
        expect(body.inputs.body).toContain(`<!-- flag-promotion: ${A} ${B} -->`);
        expect(audit).toEqual([{ action: 'flag-promote', detail: `${A} ${B}`, ok: true }]);
        expect([...kv.keys()].filter((k) => k.startsWith(`flagvote-log:${A}:`))).toHaveLength(1);
        // a second press is refused while the first is on its way, whatever it names
        expect(await ask([B])).toMatchObject({ status: 409, error: expect.stringContaining(`${A} ${B}`) });
        expect(started).toHaveLength(1);
    });

    test('one flag that is not approved now refuses the batch, and says why', async () => {
        await approve(B, { digest: 'older' });
        expect(await ask([A, B])).toMatchObject({ status: 409, error: `not approved now: ${B} (the owner has not approved this evidence)` });
        await approve(B);
        cards[B] = card(B, { automated_state: 'failing', checks: { ...card(B).checks, E2: { status: 'fail', reason: 'HTTP 500' } } });
        expect((await ask([A, B])).error).toContain('E2 failing: HTTP 500');
        delete cards[B];
        expect((await ask([A, B])).status).toBe(409);
        expect(started).toEqual([]);
        expect(kv.has(REQUEST_KEY)).toBe(false);
    });

    test("evidence measured for other inputs refuses the batch; evidence from another build goes in the pull request's text", async () => {
        index = { commit: 'b'.repeat(40), flags: { [A]: { verdict_digest: 'x', manifestDigest: 'other' } } };
        expect(await ask([A, B])).toMatchObject({ status: 409, error: expect.stringContaining(`changed since it was measured: ${A}.`) });
        index = { generated_at, commit: 'b'.repeat(40), flags: { [A]: published(A) } };
        expect((await ask([A])).status).toBe(200);
        expect(started[0].body.inputs.body).toContain('not measured on the build that was live when this was asked for (different revision)');
    });

    test.runIf(FLAG_EVIDENCE['bball-latest-strip'])('the daily NBA strip sample supplements the declared control without replacing it', () => {
        const flag = 'bball-latest-strip';
        const manifest = FLAG_EVIDENCE[flag];
        const routes = ['/nba/game/401909099', ...manifest.routes];
        const servedVersions = Object.fromEntries(routes.map(r => [r, ['a'.repeat(40) + '-1']]));
        const a = { flag, revision: '', card: card(flag, { manifest: { ...manifest, routes }, servedVersions }) } as Approval;
        const entry = { ...published(flag), routes, servedVersions };
        expect(matchesPublication(a, entry, manifest)).toBe(true);
        for (const route of ['/nba/game/1', '/nba/game/012345678', '/nba/game/4019090990', manifest.routes[0]]) {
            const invalid = [route, ...manifest.routes];
            const versions = { ...servedVersions, [route]: servedVersions[routes[0]] };
            const bad = { ...a, card: card(flag, { manifest: { ...manifest, routes: invalid }, servedVersions: versions }) };
            expect(matchesPublication(bad, { ...entry, routes: invalid, servedVersions: versions }, manifest)).toBe(false);
        }
        expect(matchesPublication(a, { ...entry, routes: routes.slice(0, 1) }, manifest)).toBe(false);
    });

    test('a former owner or an unconfigured owner cannot dispatch', async () => {
        expect((await ask([A], { ...OWNER, adminUser: { ...OWNER.adminUser, user: 'prior' } })).status).toBe(403);
        secrets.ADMIN_ACCOUNTS = undefined;
        expect((await ask([A])).status).toBe(403);
        expect(started).toEqual([]);
        expect(kv.has(REQUEST_KEY)).toBe(false);
    });

    test('a missing, mixed or separately cached publication refuses every flag before claiming the request', async () => {
        const b = published(B);
        for (const entry of [undefined, { ...b, manifestDigest: undefined }, { ...b, generated_at: new Date(NOW).toISOString() },
            { ...b, verdict_digest: 'b'.repeat(64) }, { ...b, commit: 'b'.repeat(40) }, { ...b, servedVersions: {} },
            { ...b, servedVersions: { ...b.servedVersions, [b.routes[0]]: [b.commit + '-1', b.commit + '-2'] } },
            { ...b, servedVersions: Object.fromEntries(b.routes.map(r => [r, ['b'.repeat(40) + '-2']])) }]) {
            index = { commit: b.commit, flags: { [A]: published(A), [B]: entry } };
            expect(await ask([A, B])).toMatchObject({ status: 409, error: expect.stringContaining('cannot verify published evidence') });
        }
        index = null;
        expect((await ask([A])).status).toBe(409);
        expect(started).toEqual([]);
        expect(kv.has(REQUEST_KEY)).toBe(false);
    });

    test('the published grades and route observations must agree before claiming the request', async () => {
        const entry = published(B);
        for (const change of [
            { statuses: undefined },
            { statuses: { ...entry.statuses, E3: 'warn' } },
            { statuses: { ...entry.statuses, E2: 'fail' } },
            { servedVersions: { ...entry.servedVersions, '/other': [entry.commit + '-2'] } },
        ]) {
            index = { generated_at, commit: entry.commit, flags: { [A]: published(A), [B]: { ...entry, ...change } } };
            expect((await ask([A, B])).status).toBe(409);
        }
        index = { generated_at, commit: entry.commit, flags: { [A]: published(A), [B]: entry } };
        cards[B] = card(B, { servedVersions: { ...entry.servedVersions, '/other': [entry.commit + '-1'] } });
        expect((await ask([A, B])).status).toBe(409);
        expect(started).toEqual([]);
        expect(kv.has(REQUEST_KEY)).toBe(false);
    });

    test('a newer publication or unreadable branch after the claim prevents dispatch and releases the claim', async () => {
        const original = { generated_at, commit: 'a'.repeat(40), flags: { [A]: published(A), [B]: published(B) } };
        for (const read of [
            () => Response.json({ ...original, commit: 'b'.repeat(40) }),
            () => Response.json({ ...original, generated_at: new Date(NOW).toISOString() }),
            () => Response.json({ ...original, flags: { [A]: published(A) } }),
            () => Response.json({ ...original, flags: { ...original.flags, [B]: { ...published(B), verdict_digest: 'b'.repeat(64) } } }),
            () => new Response('', { status: 503 }), () => new Response('invalid'), () => { throw new Error('offline'); },
        ]) {
            publication = read;
            expect(await ask([A, B])).toMatchObject({ status: 409, error: expect.stringContaining('publication changed') });
            expect(kv.has(REQUEST_KEY)).toBe(false);
            expect(started).toEqual([]);
        }
        publication = () => Response.json(original);
        expect((await ask([A, B])).status).toBe(200);
        expect(started).toHaveLength(1);
    });

    test('a production card must show the indexed build alone on every route', async () => {
        const route = FLAG_EVIDENCE[B].routes[0];
        for (const builds of [[], ['a'.repeat(40) + '-2'], ['a'.repeat(40) + '-1', 'b'.repeat(40) + '-2']]) {
            cards[B] = card(B, { servedVersions: { ...published(B).servedVersions, [route]: builds } });
            expect((await ask([A, B])).status).toBe(409);
        }
        cards[B] = card(B, { servedVersions: undefined });
        expect((await ask([A, B])).status).toBe(409);
        expect(started).toEqual([]);
        expect(kv.has(REQUEST_KEY)).toBe(false);
    });

    test('wrong flag, inputs and timestamps on the card cannot dispatch', async () => {
        for (const over of [{ flag: B }, { manifest: {} }, { generated_at: new Date(NOW - 49 * 3600000).toISOString() },
            { generated_at: new Date(NOW + 3600000).toISOString() }]) {
            cards[A] = card(A, over);
            const result = await ask([A]);
            expect(result.status).toBe(409);
            if (over.generated_at) expect(result.error).toContain('E10');
        }
        expect(started).toEqual([]);
        expect(kv.has(REQUEST_KEY)).toBe(false);
    });

    test('a public flag, an unknown name, no flags and too many are refused', async () => {
        const on = Object.keys(FLAGS).find((f) => FLAGS[f] === 'on')!;
        for (const flags of [[on], ['nope'], [], 'x', undefined, preview.slice(0, 21)]) expect((await ask(flags)).status, String(flags)).toBe(400);
        expect(started).toEqual([]);
    });

    test('a promotion on a later page blocks dispatch, with bounded reads on broken pagination', async () => {
        const next = () => Response.json([], { headers: { Link: '<https://example.org/>; rel="next"' } });
        const promotion = { head: { repo: { full_name: 'saiemgilani/game-on-paper-app' }, ref: 'chore/promote-test' },
            number: 77, body: '<!-- flag-promotion: ' + A + ' -->' };
        openPrs = (url: string) => url.endsWith('&page=2') ? Response.json([promotion]) : next();
        expect(await ask([A])).toMatchObject({ status: 409, error: expect.stringContaining('/pull/77') });
        expect(started).toEqual([]);
        openPrs = next;
        expect(await openPromotions()).toBeNull();
    });

    test('a flag in an open promotion pull request is refused; a fork can not fake one; an unreadable list does not stop it', async () => {
        const pr = (repo: string, ref: string) => ({ number: 77, body: `<!-- flag-promotion: ${A} -->`, head: { ref, repo: { full_name: repo } } });
        openPrs = [pr('saiemgilani/game-on-paper-app', 'chore/promote-x-1')];
        expect(await openPromotions()).toEqual({ [A]: 77 });
        expect(await ask([A, B])).toMatchObject({ status: 409, error: expect.stringContaining('/pull/77') });
        openPrs = [pr('someone/game-on-paper-app', 'chore/promote-x-1'), pr('saiemgilani/game-on-paper-app', 'feat/x')];
        expect(await openPromotions()).toEqual({});
        openPrs = null;
        expect(await openPromotions()).toBeNull();
        expect((await ask([A])).status).toBe(200);
    });

    test('GitHub refusing says what to fix and frees the flags; no answer keeps them; the token is never in an answer or a log', async () => {
        for (const [status, says] of [[401, 'expired'], [403, 'Actions: read and write'], [404, 'Actions: read and write'], [422, 'nothing was started']] as const) {
            answer = () => new Response('{"message":"gh-secret-token"}', { status });
            const r = await ask([A]);
            expect(r).toMatchObject({ status: 502, error: expect.stringContaining(says) });
            expect(r.text + JSON.stringify(audit)).not.toContain('gh-secret-token');
            expect(kv.has(REQUEST_KEY), String(status)).toBe(false);
        }
        answer = () => new Response('', { status: 502 });
        expect(await ask([A])).toMatchObject({ status: 502, error: expect.stringContaining('may still be on its way') });
        expect(kv.has(REQUEST_KEY)).toBe(true);
        kv.delete(REQUEST_KEY);
        answer = () => { throw new Error('timeout gh-secret-token'); };
        const r = await ask([A]);
        expect(r).toMatchObject({ status: 502, error: expect.stringContaining('may still be on its way') });
        expect(r.text).not.toContain('gh-secret-token');
        expect(kv.has(REQUEST_KEY)).toBe(true);
    });
});

describe("the pull request's text", () => {
    const approval = (flag: string, over: Partial<Approval> = {}): Approval => ({ flag, card: card(flag), store: { votes: [], overrides: [], gates: {}, note: null },
        t: { state: 'approved', blockers: [], waiting: [], votes: [], ownerApproved: true, openBlocks: [] }, ...over });
    const vote = (over: object) => ({ name: 'Jack', decision: 'block', status: 'stale', reason: 'totals\n## wrong @team', spotcheck: '', ...over }) as unknown as Approval['t']['votes'][number];

    test('carries the evidence, every vote and override, gates, notes and what is left to do', async () => {
        const a = approval(A, {
            store: { votes: [], overrides: [], gates: { 'live-game-check': { cleared: true, note: 'watched one', link: '', by: 'Jack', ts: '' }, open: null },
                note: { rev: 2, text: 'one caveat', lag: { producer: 'nightly', expected: '2026-12-30' }, by: 'S', ts: '', backfill: [{ item: 'purge pages', when: 'after', done: false }, { item: 'old', when: 'after', done: true }, { item: 'first', when: 'before', done: true }] } },
            t: { ...approval(A).t, votes: [vote({ override: { by: 'Saiem', reason: 'fixed in #660' } }), vote({ name: 'Saiem', decision: 'approve', status: 'current', reason: '', spotcheck: '3 teams' }), vote({ name: 'Gone', decision: 'withdraw' })] },
        });
        const body = await promotionBody([a], 'Saiem', FLAG_EVIDENCE, FLAGS);
        expect(body).toContain('E1 pass, E2 pass, E3 pass, E4 warn. CLS 0.030, LCP 2.2 s.');
        expect(body).not.toContain('pr-previews/flag-evidence/shots/a/x.jpg)'); // incomplete and off-route
        expect(body).not.toContain('before.jpg');
        expect(body).toContain('- Built in #568');
        expect(body).toContain('- Jack: block (stale). totals #\u200b#\u200b wrong @\u200bteam **Overridden by Saiem:** fixed in #\u200b660');
        expect(body).toContain('- Saiem: approve. 3 teams');
        expect(body).not.toContain('Gone');
        expect(body).toContain('- Gate `live-game-check` cleared by Jack: watched one');
        expect(body).toContain('- Known lag: nightly, expected 2026-12-30');
        expect(body).toContain('- [ ] After it is live: purge pages');
        expect(body).not.toContain('After it is live: old');
        // typed text can't open a tag, a comment or a heading, or mention an account
        expect(body).toContain('A panel. See @\u200bsomeone &lt;b>');
        expect(body).not.toMatch(/undefined|NaN|\[object|generated (by|with)|co-authored/i);
    });

    test('links only verified pairs from the review capture and respects private surfaces', async () => {
        const capture = (await import('./fixtures/flag-evidence/nba-2026-12-04.json')).default;
        const a = approval(A);
        const pair = capture.checks.E5.shots.slice(0, 2);
        const render = async (shots: unknown[], policy = {}) => {
            const manifest = { ...FLAG_EVIDENCE[A], routes: ['/nba'], ...policy };
            const c = card(A, { method: capture.method as Card['method'], manifest,
                checks: { ...card(A).checks, E5: { complete: true, shots } } });
            return promotionBody([{ ...a, card: c }], 'S', { [A]: manifest }, FLAGS);
        };
        const body = await render([...pair].reverse());
        expect(body).toContain('[phone]');
        expect(body).toContain('[desktop]');
        expect(body.indexOf('[phone]')).toBeLessThan(body.indexOf('[desktop]'));
        for (const shots of [pair.slice(1), [...pair, pair[0]], [pair[0], { ...pair[1], route: '/wbb' }],
            [pair[0], { ...pair[1], path: pair[0].path }]]) {
            expect(await render(shots)).not.toContain('flag-evidence/shots/');
        }
        for (const policy of [{ privateShots: true }, { viewer: 'plus' }]) {
            expect(await render(pair, policy)).not.toContain('flag-evidence/shots/');
        }
    });

    test('names the preview flags it still needs, except those in the same batch', async () => {
        const needy = preview.find((f) => FLAG_EVIDENCE[f].requires?.some((r) => FLAGS[r] === 'preview'))!;
        const needed = FLAG_EVIDENCE[needy].requires!.filter((r) => FLAGS[r] === 'preview');
        expect(await promotionBody([approval(needy)], 'S', FLAG_EVIDENCE, FLAGS)).toContain(`until these are on too:** ${needed.map((f) => `\`${f}\``).join(', ')}`);
        expect(await promotionBody([needy, ...needed].map((f) => approval(f)), 'S', { ...FLAG_EVIDENCE, ...Object.fromEntries(needed.map((f) => [f, { ...FLAG_EVIDENCE[f], requires: [] }])) }, FLAGS)).not.toContain('until these are on too');
    });

    test('the evidence line takes four routes at most, a flag at a time, and never a withheld page', async () => {
        const m = (routes: string[], over = {}) => ({ leagues: ['cfb'], routes, reads: [], prs: [1], ...over }) as never;
        expect(evidenceRoutes([m(['/a', '/b', '/c']), m(['/x?ids=1,2', '/bad path', '/y'])])).toEqual(['/a', '/x?ids=1,2', '/b', '/y']);
        expect(evidenceRoutes([m(['/a'], { viewer: 'plus' }), m(['/b'], { privateShots: true })])).toEqual([]);
        expect(await promotionBody([approval(A)], 'S', FLAG_EVIDENCE, FLAGS)).toMatch(/^Evidence routes: \["\//m);
    });

    test('a batch of the largest size with long votes is refused before GitHub is asked, not cut', async () => {
        const many = plain.slice(0, 20);
        index = { generated_at, commit: 'a'.repeat(40), flags: Object.fromEntries(many.map(f => [f, published(f)])) };
        for (const f of many) {
            await approve(f);
            for (const u of ['u1', 'u2', 'u3', 'u4', 'u5', 'u6']) kv.set(voteKey(f, u), JSON.stringify({ flag: f, user: u, name: u, role: 'reviewer', decision: 'abstain', reason: 'x'.repeat(500), spotcheck: '', digest: '', card_digest: '', ts: '', basis: {} }));
        }
        expect(await ask(many)).toMatchObject({ status: 502, error: expect.stringContaining('choose fewer') });
        expect(started).toEqual([]);
        expect(kv.has(REQUEST_KEY)).toBe(false);
    });
});

describe('the workflow', () => {
    const yml = readFileSync(new URL('../../.github/workflows/flag-promote.yml', import.meta.url), 'utf8');
    test('takes the inputs the Worker sends, and never writes one into a script', () => {
        for (const input of ['flags', 'requested_by', 'body']) expect(yml).toMatch(new RegExp(`^      ${input}:$`, 'm'));
        const scripts = yml.split(/^        run: \|$/m).slice(1).map((s) => s.split(/^      - /m)[0]);
        expect(scripts.length).toBe(3);
        for (const s of scripts) expect(s).not.toContain('${{');
        expect(yml).toContain("github.ref == 'refs/heads/main'");
    });
    test('its branch and marker are the ones the tab looks for', () => {
        expect(yml).toContain('branch="chore/promote-');
        expect(yml).toContain('<!-- flag-promotion: %s -->');
    });
});
