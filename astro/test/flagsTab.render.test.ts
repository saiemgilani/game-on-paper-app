import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { FLAGS } from '../src/utils/features';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';

// The Flags tab's two pages render from published JSON nobody here controls: a card or index of the wrong shape must
// still render (round 1's L3 was a 500), and a block cast on older evidence must still be named as standing.
const store = vi.hoisted(() => ({ kv: null as unknown, index: null as unknown, card: null as unknown, token: undefined as string | undefined }));
vi.mock('cloudflare:workers', () => ({ env: { get GOP_ADMIN() { return store.kv; } } }));

vi.mock('astro:env/server', () => ({ getSecret: (name: string) =>
    name === 'APP_VERSION' ? '3046a2c2807793b910748cf9ccacf4aaafa965d3-51711166811' : name === 'GH_DISPATCH_TOKEN' ? store.token : undefined }));

const PLAIN = Object.keys(FLAG_EVIDENCE).find((f) => FLAGS[f] === 'preview' && !(FLAG_EVIDENCE[f].gates ?? []).length)!;
const locals = { adminAuthed: true, adminUser: { user: 'saiem', name: 'Saiem', role: 'owner' }, league: 'cfb' } as unknown as App.Locals;
const staleBlock = {
    flag: PLAIN, user: 'jack', name: 'Jack', role: 'reviewer', decision: 'block', reason: 'totals wrong', spotcheck: '',
    digest: 'old', card_digest: 'old', ts: new Date().toISOString(), id: 'b1', basis: { statuses: {}, prs: [], noteRev: 0, gates: {} },
};

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(async () => {
    // the published evidence, read through the real loadIndex/loadCard (this replaces the network guard's fetch)
    vi.stubGlobal('fetch', async (u: string | URL) => Response.json(String(u).endsWith('/index.json') ? store.index : store.card));
    // readFlag reads with {type: 'json', cacheTtl}, which the shared memKV helper does not take
    const m = new Map<string, string>([
        [`flagvote:${PLAIN}:jack`, JSON.stringify(staleBlock)],
        [`flagvote:${PLAIN}:kim`, JSON.stringify({ ...staleBlock, user: 'kim', name: 'Kim', decision: 'abstain', reason: 'n/a', ts: 'garbage', id: 'k1' })],
    ]);
    store.kv = {
        get: async (k: string, t?: string | { type?: string }) => { const v = m.get(k) ?? null; return v && (typeof t === 'string' ? t : t?.type) === 'json' ? JSON.parse(v) : v; },
        put: async (k: string, v: string) => { m.set(k, v); },
        list: async ({ prefix }: { prefix: string }) => ({ keys: [...m.keys()].filter((k) => k.startsWith(prefix)).sort().map((name) => ({ name })), list_complete: true }),
    };
});

describe('the Flags tab renders data of the wrong shape', () => {
    test('detail page: a malformed card renders, and a block on older evidence still stands', async () => {
        store.card = {
            flag: PLAIN, verdict_digest: 'a'.repeat(64), automated_state: 'passing', generated_at: 'not a date', method: 'local-build',
            checks: { E3: { status: 'pass', vitals: 'oops' }, E5: { status: 'pass', shots: [null, 5, { path: 1 }] }, E6: { prs: ['x', -1, 3] } },
        };
        const { default: Page } = await import('../src/pages/admin/flags/[flag].astro');
        const html = await container.renderToString(Page, { params: { flag: PLAIN }, locals });
        expect(html).toContain('stale, still blocks');
        expect(html).toContain('totals wrong');
        expect(html).toContain('unknown time');
        expect(html).not.toContain('>approved<');
        // a local build grades CLS only, so the approver is told to check LCP on a phone (owner, 2026-12-05)
        expect(html).toMatch(/data-lcp-unmeasured[^>]*><b[^>]*>LCP not graded<\/b>/);
        store.card = { ...(store.card as object), method: 'production-preview' };
        expect(await container.renderToString(Page, { params: { flag: PLAIN }, locals })).not.toContain('LCP not graded');
    });
    test('list page: index entries of the wrong shape render as no card, and the stale block is named', async () => {
        store.index = { flags: { [PLAIN]: { verdict_digest: 'b'.repeat(64), automated_state: 'passing', statuses: 'junk' } } };
        const { default: Page } = await import('../src/pages/admin/flags/index.astro');
        const html = await container.renderToString(Page, { locals });
        expect(html).toContain('Jack block (stale, still blocks)');
        store.index = { flags: 'junk' };
        expect(await container.renderToString(Page, { locals })).toContain(PLAIN);
    });
});

test('the full measurement stays visible when a partial write advances the index', async () => {
    const { default: Page } = await import('../src/pages/admin/flags/index.astro');
    const generated_at = new Date(Date.now() - 2 * 3600_000).toISOString();
    const build = 'be2051c81eb30909aa73a478210cc46d4532f7fc-51684439790';
    store.index = { generated_at: new Date().toISOString(), lastFullProduction: { build, generated_at }, flags: {} };
    const html = await container.renderToString(Page, { locals });
    expect(html).toContain('Awaiting verified evidence');
    expect(html).toContain('be2051c81e-51684439790');
    expect(html).toContain('about 2 h ago');
    expect(html).toContain('3046a2c280-51711166811');
    store.index = { method: 'production-preview', flags: { [PLAIN]: { method: 'production-preview', generated_at } } };
    const legacy = await container.renderToString(Page, { locals });
    expect(legacy).toContain('Evidence baseline, build');
    expect(legacy).toContain('about 2 h ago');
    store.index = { lastFullProduction: { build, generated_at: 'bad' } };
    expect(await container.renderToString(Page, { locals })).toContain('stale or undated');
});

test('a partial refresh retains the prior card revision and reports missing cards and queue activity', async () => {
    const { evidenceQueue, evidenceRevision } = await import('../src/utils/flagVotes');
    const manifest = FLAG_EVIDENCE[PLAIN];
    const { createHash } = await import('node:crypto');
    const manifestDigest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const entry = { manifestDigest, commit: '28c7314d', verdict_digest: 'b'.repeat(64) };
    expect(await evidenceRevision(undefined, manifest)).toBe('Missing');
    expect(await evidenceRevision(entry, manifest, entry.commit)).toBe('');
    expect(await evidenceRevision(entry, manifest, '76203819')).toBe('Different revision');
    expect(await evidenceRevision(entry, { ...manifest, routes: [] })).toBe('Inputs changed');
    const feed = vi.fn(async (_url: string) => Response.json({ workflow_runs: [
        { status: 'pending', head_branch: 'main' }, { status: 'in_progress', head_branch: 'manual' },
    ] }));
    vi.stubGlobal('fetch', feed);
    expect(await evidenceQueue()).toBe('Running and queued');
    expect(new URL(feed.mock.calls[0][0]).searchParams.has('branch')).toBe(false);
    vi.stubGlobal('fetch', async () => new Response(null, { status: 403 }));
    expect(await evidenceQueue()).toBe('Queue unknown (GitHub HTTP 403)');
});

test('the measured deployment and current Worker are distinct from the index revision', async () => {
    const { evidenceRevision } = await import('../src/utils/flagVotes');
    const { deploymentTracker, currentDeployment } = await import('../scripts/lib/evidence-deployment.mjs');
    const { createHash } = await import('node:crypto');
    const manifest = FLAG_EVIDENCE[PLAIN];
    const commit = 'a66ab97c94a69ac18678a4e93a2d6e88c02b77d6';
    const build = commit + '-50992480069';
    const route = '/nba/game/401909088';
    const conflict = vi.fn();
    const base = 'https://gameonpaper.com';
    const track = deploymentTracker(commit, base, conflict);
    const res = (version: string, url = base + '/preview' + route) => ({
        status: () => 200, request: () => ({ isNavigationRequest: () => true }),
        url: () => url, headers: () => ({ 'x-gop-preview-version': version }),
    });
    const ignored = vi.fn();
    const rejected = deploymentTracker(commit, base, ignored);
    rejected.observe('/admin/login', res('bad', base + '/admin/login'));
    const access = '/admin/access?admin_view=preview';
    rejected.observe(access, { ...res(build, base + '/preview' + access), status: () => 302 });
    rejected.observe(access, res('bad', base + '/admin/login'));
    expect(rejected.forRoutes([access])).toEqual({ [access]: [build] });
    expect(ignored).not.toHaveBeenCalled();
    for (const destination of [base + '/pricing', base + '/admin/access', 'https://example.org/admin/login']) {
        const tracker = deploymentTracker(commit, base, vi.fn());
        tracker.observe(access, res('bad', destination));
        expect(tracker.conflicted).toBe(true);
    }
    rejected.observe(route, res('bad', base + route));
    expect(ignored).toHaveBeenCalledOnce();
    track.observe(route, res(build));
    const entry = {
        method: 'production-preview', routes: [route], commit, verdict_digest: 'b'.repeat(64),
        manifestDigest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
    };
    const label = (deployed = build) => evidenceRevision({ ...entry, servedVersions: track.forRoutes([route]) }, manifest, commit, deployed);
    expect(await label()).toBe('');
    expect(await label(commit + '-50992480070')).toBe('Earlier deployment');
    expect(conflict).not.toHaveBeenCalled();
    track.observe(route, res(commit + '-50992480070'));
    expect(await label()).toBe('Mixed deployment');
    expect(conflict).toHaveBeenCalledOnce();
    expect(await evidenceRevision(entry, manifest, commit, build)).toBe('Unverified');
    const stale = deploymentTracker(commit, base, conflict);
    stale.observe(route, res('762038197a987bd271afe620e9584ca35c37399f-50966662098'));
    expect(conflict).toHaveBeenCalledTimes(2);
    deploymentTracker(commit, base, conflict).observe(route, res(''));
    expect(conflict).toHaveBeenCalledTimes(3);
    deploymentTracker(commit, base, conflict).forRoutes([route]);
    expect(conflict).toHaveBeenCalledTimes(4);
    const card = { ...entry, servedVersions: { [route]: [build] } };
    const variations: Partial<import('../src/utils/flagVotes').IndexEntry>[] = [
        { servedVersions: { [route]: [build, build] } },
        { servedVersions: { [route]: [build], '/extra': [build] } },
        { routes: [route, route] },
    ];
    for (const extra of variations) {
        expect(await evidenceRevision({ ...card, ...extra }, manifest, commit, build)).toBe('Unverified');
    }
    const index = { method: entry.method, flags: { example: card } };
    expect(currentDeployment(index, build)).toBe(true);
    expect(currentDeployment(index, commit + '-50992480070')).toBe(false);
    expect(currentDeployment({ ...index, method: 'local-build' }, 'other')).toBe(true);
    expect(await evidenceRevision({ ...card, servedVersions: { [route]: [null as any] } }, manifest, commit, build)).toBe('Unverified');
    expect(await evidenceRevision({ ...card, commit: 'other' }, manifest, commit, build)).toBe('Different revision');
});

test('the promotion button: the owner with the token gets a form of the approved flags, others the names alone', async () => {
    const { default: Page } = await import('../src/pages/admin/flags/index.astro');
    const { tabDigest } = await import('../src/utils/flagVotes');
    const verdict = 'c'.repeat(64);
    const [A, B] = Object.keys(FLAG_EVIDENCE).filter((f) => FLAGS[f] === 'preview' && !(FLAG_EVIDENCE[f].gates ?? []).length && f !== PLAIN);
    const statuses = { E1: 'pass', E2: 'pass', E3: 'pass', E4: 'pass' };
    const entry = { verdict_digest: verdict, automated_state: 'passing', generated_at: new Date().toISOString(), statuses };
    store.index = { flags: { [A]: entry, [B]: entry } };
    const digest = await tabDigest(verdict, null, {});
    for (const flag of [A, B]) await (store.kv as { put: (k: string, v: string) => Promise<void> }).put(`flagvote:${flag}:saiem`, JSON.stringify({ ...staleBlock, flag, user: 'saiem', name: 'Saiem', role: 'owner', decision: 'approve', spotcheck: 'x', digest, card_digest: verdict }));
    vi.stubGlobal('fetch', async (u: string | URL) => Response.json(String(u).includes('/pulls?')
        ? [{ number: 77, body: `<!-- flag-promotion: ${B} -->`, head: { ref: 'chore/promote-x', repo: { full_name: 'saiemgilani/game-on-paper-app' } } }] : store.index));
    const render = async (l: App.Locals) => new JSDOM(await container.renderToString(Page, { locals: l })).window.document;

    const off = await render(locals);
    expect(off.querySelector('#fl-promote')).toBeNull();
    expect(off.querySelector('#fl-approved')!.textContent).toContain(`${[A, B].sort().join(' ')}`);
    expect(off.querySelector('#fl-promote-off')!.textContent).toContain('GH_DISPATCH_TOKEN');

    store.token = 'gh-secret-token';
    const on = await render(locals);
    expect([...on.querySelectorAll('#fl-promote input')].map((i) => [i.getAttribute('value'), i.hasAttribute('checked'), i.hasAttribute('disabled')]).sort()).toEqual([[A, true, false], [B, false, true]].sort());
    expect(on.querySelector('#fl-promote a')!.getAttribute('href')).toBe('https://github.com/saiemgilani/game-on-paper-app/pull/77');
    expect(on.documentElement.outerHTML).not.toContain('gh-secret-token');

    const reviewer = await render({ ...locals, adminUser: { user: 'jack', name: 'Jack', role: 'reviewer' } } as unknown as App.Locals);
    expect(reviewer.querySelector('#fl-promote, #fl-promote-off')).toBeNull();
    store.token = undefined;
});
