import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { askClaude, isClaudeModel, type ClaudeModel } from '../../resources/claude';
import { ASK_MAX, ASK_PARAM } from '../../features/seasonFinder/ask';
import { READ_SCHEMA, READ_SYSTEM, readFilter, readInput } from '../../features/seasonFinder/read';
import { AI_READ_FLAG, ASK_FLAG, BY_PARAM, FINDER_FLAG, FINDER_PATH, finderLimited, finderSetup, UNUSED_PARAM } from '../../features/seasonFinder/route';
import { isFeatureEnabled } from '../../utils/features';
import { leaguePath } from '../../utils/league';
import { jsonResponse, safeCachePut } from '../../utils/misc';

export const prerender = false;
const NO_STORE = { 'Cache-Control': 'no-store' };
/** The cheapest model that held up in the test (results at the top of eval/seasonRead.eval.ts). An admin can name another in the request. */
const DEFAULT_MODEL: ClaudeModel = 'claude-sonnet-5-6';
const KEPT_S = 7 * 24 * 60 * 60, FAILED_S = 10 * 60;

// A digest-only guard for concurrent misses and negative KV caching on one
// isolate. No request promises, questions or provider responses cross requests.
// KV is eventually consistent. Global idempotency still needs a coordinator.
const guards = new WeakMap<KVNamespace, { active: Set<string>; recent: Map<string, number> }>();
function reserve(cache: KVNamespace, key: string) {
    const state = guards.get(cache) ?? { active: new Set<string>(), recent: new Map<string, number>() };
    const { active, recent } = state;
    const now = Date.now();
    for (const [id, expiry] of recent) if (expiry <= now) recent.delete(id);
    if (active.has(key) || recent.has(key) || active.size >= 256) return null;
    guards.set(cache, state);
    active.add(key);
    return (possiblyBilled: boolean) => {
        active.delete(key);
        if (!possiblyBilled) return;
        // A stale miss or failed KV write can outlive the request. Retain a
        // bounded retry window without consuming any in-flight capacity.
        recent.set(key, Date.now() + FAILED_S * 1000);
        if (recent.size > 256) recent.delete(recent.keys().next().value!);
    };
}

async function cachedRead(cache: KVNamespace, key: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            cache.get<{ failed?: string; json?: unknown }>(key, 'json'),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('season read cache deadline')), 2000);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/**
 * POST /api/season-read {kind, league, ask, model?}: a question the fixed rules fell short on, read by a Claude model into a link to
 * the finder that answers it ('season-finder-ai-read'). Admins only while it is tested: each call that is not kept costs money, so
 * it runs on a press of the button, never on a page load. Answers {href} or {href: null, reason}.
 */
export const POST: APIRoute = async ({ request, locals: viewer, url }) => {
    // an admin on /preview/<path> has no preview cookie of their own here; a flag turned off, or off for them, still counts
    const locals = { ...viewer, preview: true };
    const none = (reason: string, status = 200) => jsonResponse({ href: null, reason }, NO_STORE, status);
    const on = (flag: string) => isFeatureEnabled(flag, locals);
    if (viewer.adminAuthed !== true || !on(AI_READ_FLAG) || !on(ASK_FLAG)) return none('not found', 404);
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== url.origin) return none('cross-origin', 403);
    const body = await request.json().catch(() => null) as { kind?: unknown; league?: unknown; ask?: unknown; model?: unknown } | null;
    const kind = body?.kind, league = body?.league;
    if ((kind !== 'player' && kind !== 'team') || (league !== 'cfb' && league !== 'nfl') || typeof body?.ask !== 'string') return none('bad request', 400);
    const model = body.model === undefined ? DEFAULT_MODEL : body.model;
    if (!isClaudeModel(model)) return none('unknown model', 400);
    const question = body.ask.trim().slice(0, ASK_MAX);
    if (!question) return none('bad request', 400);
    if (await finderLimited(request.headers, viewer.plus?.email)) return none('limited', 429);
    const user = readInput(question, { kind, league }, finderSetup(kind, league).current);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${model}\n${READ_SYSTEM}\n${user}`));
    const key = `season-read:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
    // A failed cache read is not a miss. The previous request may already have been billed.
    let kept: { failed?: string; json?: unknown } | null;
    try {
        kept = await cachedRead(env.SDV_API_CACHE, key);
    } catch {
        return none('unavailable', 503);
    }
    if (kept?.failed) return none(kept.failed);
    let json = kept?.json, usd = 0;
    if (!kept) {
        const release = reserve(env.SDV_API_CACHE, key);
        if (!release) return none('unavailable', 503);
        let possiblyBilled = true;
        try {
            const said = await askClaude({ model, system: READ_SYSTEM, user, schema: READ_SCHEMA });
            if (!said.ok) {
                possiblyBilled = said.reason === 'failed';
                if (said.reason !== 'unset') console.error(`season read ${model}: ${said.reason}${said.detail ? `, ${said.detail}` : ''}`);
                // a call that failed may have been billed: pressing again right away would only buy it again
                if (said.reason === 'failed') await safeCachePut(env.SDV_API_CACHE, key, JSON.stringify({ failed: 'failed' }), FAILED_S);
                return none(said.reason);
            }
            json = said.json;
            usd = said.usd;
            await safeCachePut(env.SDV_API_CACHE, key, JSON.stringify({ json }), KEPT_S);
        } finally {
            release(possiblyBilled);
        }
    }
    const read = readFilter(json, question, finderSetup);
    if (!read) return jsonResponse({ href: null, reason: 'nothing to search for', model, usd }, NO_STORE);
    if (!on(FINDER_FLAG[read.kind]) || (read.kind === 'player' && !on('stat-search')) || (read.league === 'nfl' && !on('nfl'))) return none('that finder is off');
    const q = new URLSearchParams(read.link);
    q.set(ASK_PARAM, question);
    q.set(BY_PARAM, 'ai');
    if (read.unused.length) q.set(UNUSED_PARAM, read.unused.join('|'));
    return jsonResponse({ href: `${leaguePath(read.league, FINDER_PATH[read.kind])}?${q}`, model, usd }, NO_STORE);
};
