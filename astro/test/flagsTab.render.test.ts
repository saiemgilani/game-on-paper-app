import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { FLAGS } from '../src/utils/features';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';

// The Flags tab's two pages render from published JSON nobody here controls: a card or index of the wrong shape must
// still render (round 1's L3 was a 500), and a block cast on older evidence must still be named as standing.
const store = vi.hoisted(() => ({ kv: null as unknown, index: null as unknown, card: null as unknown }));
vi.mock('cloudflare:workers', () => ({ env: { get GOP_ADMIN() { return store.kv; } } }));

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
        expect(html).toMatch(/data-lcp-unmeasured[^>]*><b[^>]*>LCP not measured<\/b>/);
        store.card = { ...(store.card as object), method: 'production-preview' };
        expect(await container.renderToString(Page, { params: { flag: PLAIN }, locals })).not.toContain('LCP not measured');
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
